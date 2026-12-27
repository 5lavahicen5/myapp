// Vercel Serverless Function: push-уведомления через OneSignal.
// Секрет один: ONESIGNAL_REST_KEY (в переменных окружения Vercel).
// Вызывает клиент с Firebase ID-токеном; все чтения идут ОТ ИМЕНИ пользователя,
// поэтому правила Firebase действуют как обычно.
//
// Адресат: внешний ID аккаунта (external_id = uid). Клиент делает OneSignal.login(uid) при входе,
// поэтому уведомление доходит до всех активных подписок пользователя.
// Подписки устройств (users/<uid>/pushSubs) используются только как запасной вариант в тесте,
// потому что сохранённые ID могут устареть (OneSignal в этом случае отвечает 200 и 0 получателей).

const DB = process.env.FIREBASE_DB_URL || 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const WEB_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBASq241IVGHuYn8WsU3pynOY2PKGk0JAE';
const OS_APP = process.env.ONESIGNAL_APP_ID || 'bea65e50-4d90-454a-a332-1f4af65970b4';
const OS_KEY = process.env.ONESIGNAL_REST_KEY;
const ICON = process.env.APP_ICON_URL || 'https://i.ibb.co/0R0vY6MB/IMG-20260819-130738-761.jpg';

const ID_RE = /^[-A-Za-z0-9_]{1,128}$/;
const DEFAULT_PREFS = { messages: true, groups: true, channels: true, calls: true, preview: true, shorts: true };

async function fbGet(path, idToken) {
  const r = await fetch(DB + '/' + path + '.json?auth=' + encodeURIComponent(idToken));
  if (!r.ok) return null;
  return r.json();
}
async function fbPut(path, idToken, value) {
  try {
    await fetch(DB + '/' + path + '.json?auth=' + encodeURIComponent(idToken), {
      method: 'PUT', body: JSON.stringify(value),
    });
  } catch (e) { /* не критично */ }
}

async function verify(idToken) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + WEB_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()).users || [])[0];
  return u && u.localId ? u.localId : null;
}

// Настройки получателя (users/<uid>/notifPrefs); по умолчанию всё включено
async function prefsOf(uid, idToken) {
  const p = await fbGet('users/' + uid + '/notifPrefs', idToken);
  return Object.assign({}, DEFAULT_PREFS, p || {});
}

// Аватарка пушу нужна как ссылка; base64 из базы не подходит, берём только https
async function httpsAvatar(uid, idToken) {
  const a = await fbGet('users/' + uid + '/avatar', idToken);
  return typeof a === 'string' && /^https:\/\//.test(a) ? a : null;
}

// Текст-иконка типа сообщения
function labelOf(m) {
  if (m.isDocument) return '📎 Файл';
  if (m.poll) return '📊 Опрос';
  if (m.stickerUrl || m.sticker) return '🎨 Стикер';
  if (m.imageUrl) return '📷 Фото';
  if (m.audioUrl || m.voiceUrl) return '🎤 Голосовое';
  if (m.circleUrl) return '⭕ Кружок';
  if (m.videoUrl) return '📹 Видео';
  if (m.text) return String(m.text);
  return '📎 Медиа';
}

function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// Общая отправка в OneSignal
async function sendPush(p) {
  const payload = Object.assign({
    app_id: OS_APP,
    target_channel: 'push',
    chrome_web_icon: ICON,
    chrome_web_badge: ICON,
  }, p);
  const os = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + OS_KEY },
    body: JSON.stringify(payload),
  });
  const data = await os.json().catch(() => ({}));
  return { ok: os.ok, status: os.status, recipients: data.recipients || 0, errors: data.errors, osId: data.id || null, osData: data };
}

// Адресат: внешний ID аккаунта (см. комментарий в начале файла)
async function audience(uids) {
  return { include_aliases: { external_id: uids } };
}

async function splitByPreview(uids, idToken) {
  const withText = [], noText = [];
  for (const u of uids) {
    ((await prefsOf(u, idToken)).preview !== false ? withText : noText).push(u);
  }
  return { withText, noText };
}

function withButtons(url) {
  return [
    { id: 'reply', text: 'Ответить', url: url + '&act=reply' },
    { id: 'read', text: 'Прочитано', url: url + '&act=read' },
  ];
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!OS_KEY) return res.status(500).json({ error: 'ONESIGNAL_REST_KEY не задан в Vercel' });

  const APP = (process.env.APP_URL || req.headers.origin || '').replace(/\/$/, '');
  if (!/^https:\/\//.test(APP)) return res.status(500).json({ error: 'APP_URL не задан в Vercel' });

  const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
  const body = req.body || {};
  const kind = body.kind || 'message';
  if (!idToken) return res.status(401).json({ error: 'auth' });

  const uid = await verify(idToken);
  if (!uid) return res.status(401).json({ error: 'auth' });

  // ---------- ТЕСТ: пуш самому себе ----------
  if (kind === 'test') {
    const content = {
      headings: { ru: '🧪 Проверка push', en: '🧪 Push test' },
      contents: { ru: 'Если вы видите это уведомление, push работает ✅', en: 'Push works ✅' },
      url: APP + '/',
      collapse_id: 'test',
    };
    let aud = await audience([uid]);
    let r = await sendPush(Object.assign({}, aud, content));
    // Запасной путь: сохранённые ID подписок устройства (если по внешнему ID никого не нашли)
    if (r.ok && r.recipients === 0) {
      const subs = await fbGet('users/' + uid + '/pushSubs', idToken);
      const ids = subs && typeof subs === 'object' ? Object.keys(subs) : [];
      if (ids.length) {
        aud = { include_subscription_ids: ids };
        r = await sendPush(Object.assign({}, aud, content));
        // OneSignal сообщил об устаревших подписках: удаляем их из базы, чтобы не слать на них впустую
        const bad = (r.errors && r.errors.invalid_player_ids) || [];
        for (const bid of bad) {
          if (ID_RE.test(bid)) await fbPut('users/' + uid + '/pushSubs/' + bid, idToken, null);
        }
      }
    }
    const info = {
      osStatus: r.status, recipients: r.recipients, osId: r.osId, errors: r.errors || null,
      appId: OS_APP.slice(0, 8) + '…',
      via: aud.include_subscription_ids ? 'подписка' : 'external_id',
      targets: aud.include_subscription_ids ? aud.include_subscription_ids.length : 1,
    };
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors, info });
    if (r.recipients === 0) {
      return res.status(200).json({
        sent: 0, info,
        hint: 'Устройство не подписано на уведомления. Разрешите уведомления для сайта в браузере и нажмите «Запросить разрешение».',
      });
    }
    return res.status(200).json({ sent: r.recipients, info });
  }

  // ---------- ЗВОНОК ----------
  if (kind === 'call') {
    const callId = body.callId;
    if (!ID_RE.test(callId || '')) return res.status(400).json({ error: 'bad request' });
    const call = await fbGet('calls/' + callId, idToken);
    if (!call || call.from !== uid || call.status !== 'waiting' || !call.target) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (Date.now() - (call.startTime || 0) > 60000) return res.status(200).json({ sent: 0, stale: true });
    if (call.notified) return res.status(200).json({ sent: 0, duplicate: true });

    const tp = await prefsOf(call.target, idToken);
    if (!tp.calls) return res.status(200).json({ sent: 0, disabled: true });

    const caller = (await fbGet('users/' + uid + '/username', idToken)) || 'Пользователь';
    const r = await sendPush(Object.assign({}, await audience([call.target]), {
      headings: { ru: '📞 Входящий звонок', en: '📞 Incoming call' },
      contents: { ru: caller + (call.hasVideo ? ' • видеозвонок' : ' • аудиозвонок'), en: caller },
      url: APP + '/?call=' + callId,
      collapse_id: 'call_' + callId,
      priority: 10,
      ttl: 60,
    }));
    await fbPut('calls/' + callId + '/notified', idToken, true);
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
    return res.status(200).json({ sent: r.recipients });
  }

  // ---------- КАНАЛ (новый пост) ----------
  if (kind === 'channel') {
    const channelId = body.channelId, msgId = body.msgId;
    if (!ID_RE.test(channelId || '') || !ID_RE.test(msgId || '')) return res.status(400).json({ error: 'bad request' });
    const ch = await fbGet('channels/' + channelId, idToken);
    if (!ch) return res.status(403).json({ error: 'forbidden' });
    const isAdmin = ch.createdBy === uid || !!(ch.channelAdmins && ch.channelAdmins[uid]);
    if (!isAdmin) return res.status(403).json({ error: 'forbidden' });

    const msg = await fbGet('channel_messages/' + channelId + '/' + msgId, idToken);
    if (!msg || msg.senderId !== uid) return res.status(403).json({ error: 'forbidden' });
    if (msg.notified) return res.status(200).json({ sent: 0, duplicate: true });

    const subs = Object.keys(ch.subscribers || {}).filter((u) => u !== uid);
    const recipients = [];
    for (const u of subs) {
      if ((await prefsOf(u, idToken)).channels) recipients.push(u);
    }
    if (!recipients.length) { await fbPut('channel_messages/' + channelId + '/' + msgId + '/notified', idToken, true); return res.status(200).json({ sent: 0 }); }

    const url = APP + '/?channel=' + channelId;
    const { withText, noText } = await splitByPreview(recipients, idToken);
    const title = clip(ch.name || 'Канал', 60);
    const base = { headings: { ru: title, en: title }, url, web_buttons: withButtons(url), collapse_id: 'channel_' + channelId };
    let r = { ok: true, recipients: 0 };
    if (withText.length) {
      const t = clip(labelOf(msg), 140);
      r = await sendPush(Object.assign({}, base, await audience(withText), { contents: { ru: t, en: t } }));
    }
    if (noText.length) {
      const t = 'Новый пост';
      const r2 = await sendPush(Object.assign({}, base, await audience(noText), { contents: { ru: t, en: t } }));
      r = { ok: r.ok && r2.ok, status: r2.status || r.status, recipients: r.recipients + r2.recipients, errors: r2.errors || r.errors };
    }
    await fbPut('channel_messages/' + channelId + '/' + msgId + '/notified', idToken, true);
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
    return res.status(200).json({ sent: recipients.length });
  }

  // ---------- ШОРТС: новая публичная публикация -> подписчикам ----------
  if (kind === 'short') {
    const postId = body.postId;
    if (!ID_RE.test(postId || '')) return res.status(400).json({ error: 'bad request' });
    const post = await fbGet('shorts/' + postId, idToken);
    if (!post || post.authorUid !== uid || post.visibility !== 'all') return res.status(403).json({ error: 'forbidden' });
    if (post.notified) return res.status(200).json({ sent: 0, duplicate: true });

    const fol = (await fbGet('followers/' + uid, idToken)) || {};
    const recips = [];
    for (const f of Object.keys(fol)) {
      if (f !== uid && fol[f] && (await prefsOf(f, idToken)).shorts !== false) recips.push(f);
    }
    await fbPut('shorts/' + postId + '/notified', idToken, true);
    if (!recips.length) return res.status(200).json({ sent: 0 });

    const name = post.authorName || 'Пользователь';
    const text = clip(post.description || 'Новая публикация', 120) || 'Новая публикация';
    const r = await sendPush(Object.assign({
      headings: { ru: '🎬 ' + clip(name, 50), en: '🎬 ' + clip(name, 50) },
      contents: { ru: text, en: text },
      url: APP + '/?short=' + postId,
      collapse_id: 'short_' + uid,
    }, await audience(recips)));
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
    return res.status(200).json({ sent: recips.length });
  }

  // ---------- СООБЩЕНИЕ (чат / группа) ----------
  const chatId = body.chatId, msgId = body.msgId;
  if (!ID_RE.test(chatId || '') || !ID_RE.test(msgId || '')) return res.status(400).json({ error: 'bad request' });

  const msg = await fbGet('messages/' + chatId + '/' + msgId, idToken);
  if (!msg || msg.senderId !== uid) return res.status(403).json({ error: 'forbidden' });
  if (msg.notified) return res.status(200).json({ sent: 0, duplicate: true });

  const chat = await fbGet('chats/' + chatId, idToken);
  if (!chat || !chat.participants || !chat.participants[uid]) return res.status(403).json({ error: 'forbidden' });

  const isGroup = chat.type === 'group';
  let recipients = Object.keys(chat.participants).filter((u) => u !== uid && u !== 'ai_assistant');
  if (msg.visibleTo && typeof msg.visibleTo === 'object') {
    recipients = recipients.filter((u) => msg.visibleTo[u]);
  }
  const allowed = [];
  for (const u of recipients) {
    const p = await prefsOf(u, idToken);
    if (isGroup ? p.groups : p.messages) allowed.push(u);
  }
  if (!allowed.length) { await fbPut('messages/' + chatId + '/' + msgId + '/notified', idToken, true); return res.status(200).json({ sent: 0 }); }

  const sender = msg.senderName || 'Пользователь';
  const hidden = !!msg.visibleTo;
  const title = isGroup ? clip(chat.groupName || 'Группа', 60) : clip(sender, 60);
  const url = APP + '/?chat=' + chatId;
  // Аватарка: у группы — аватарка группы (если есть), иначе аватарка отправителя; в скрытых сообщениях не показываем
  const groupPic = isGroup ? [chat.groupAvatar, chat.avatar, chat.groupImage].find(function (x) { return typeof x === 'string' && /^https:\/\//.test(x); }) : null;
  const avatar = hidden ? null : (groupPic || await httpsAvatar(uid, idToken));
  const base = { headings: { ru: title, en: title }, url, web_buttons: withButtons(url), collapse_id: 'chat_' + chatId };
  if (avatar) { base.chrome_web_image = avatar; base.chrome_web_icon = avatar; }

  // Скрытые сообщения: текст не показываем никому
  const split = hidden ? { withText: [], noText: allowed } : await splitByPreview(allowed, idToken);
  let r = { ok: true, recipients: 0 };
  if (split.withText.length) {
    let t = labelOf(msg);
    if (isGroup) t = sender + ': ' + t;
    t = clip(t, 140);
    r = await sendPush(Object.assign({}, base, await audience(split.withText), { contents: { ru: t, en: t } }));
  }
  if (split.noText.length) {
    const t = hidden ? 'Новое сообщение' : (isGroup ? 'Новое сообщение от ' + sender : 'Новое сообщение');
    const r2 = await sendPush(Object.assign({}, base, await audience(split.noText), { contents: { ru: t, en: t } }));
    r = { ok: r.ok && r2.ok, status: r2.status || r.status, recipients: r.recipients + r2.recipients, errors: r2.errors || r.errors };
  }
  await fbPut('messages/' + chatId + '/' + msgId + '/notified', idToken, true);
  if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
  return res.status(200).json({ sent: allowed.length });
};
