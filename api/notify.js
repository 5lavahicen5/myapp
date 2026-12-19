// Бессерверная функция Vercel: push-уведомления через OneSignal.
// Секрет первый: ONESIGNAL_REST_KEY (в контексте окружения Vercel).
// Вызывает клиента с Firebase ID-токеном; все чтения идут ОТ ИМЕНИ пользователя,
// поэтому правила Firebase действуют как обычно.

const DB = process.env.FIREBASE_DB_URL || 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const WEB_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBASq241IVGHuYn8WsU3pynOY2PKGk0JAE';
const OS_APP = process.env.ONESIGNAL_APP_ID || 'bea65e50-4d90-454a-a332-1f4af65970b4';
const OS_KEY = process.env.ONESIGNAL_REST_KEY;
const ICON = process.env.APP_ICON_URL || 'https://i.ibb.co/0R0vY6MB/IMG-20260819-130738-761.jpg';

const ID_RE = /^[-A-Za-z0-9_]{1,128}$/;
const DEFAULT_PREFS = { messages: true, groups: true, channels: true, calls: true, preview: true, shorts: true };

асинхронная функция fbGet(path, idToken) {
  const r = await fetch(DB + '/' + path + '.json?auth=' + encodeURIComponent(idToken));
  if (!r.ok) return null;
  return r.json();
}
асинхронная функция fbPut(path, idToken, value) {
  try {
    await fetch(DB + '/' + path + '.json?auth=' + encodeURIComponent(idToken), {
      метод: 'PUT', тело запроса: JSON.stringify(value),
    });
  } catch (e) { /* не критично */ }
}

асинхронная функция verify(idToken) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + WEB_KEY, {
    метод: 'POST', заголовки: { 'Content-Type': 'application/json' }, тело запроса: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()).users || [])[0];
  return u && u.localId ? u.localId : null;
}

// Настройки получателя (users/<uid>/notifPrefs); по умолчанию всё включено
асинхронная функция prefsOf(uid, idToken) {
  const p = await fbGet('users/' + uid + '/notifPrefs', idToken);
  return Object.assign({}, DEFAULT_PREFS, p || {});
}

// Аватарка пушу нужна как ссылка; base64 из базы не подходит, берём только https
асинхронная функция httpsAvatar(uid, idToken) {
  const a = await fbGet('users/' + uid + '/avatar', idToken);
  return typeof a === 'string' && /^https:\/\//.test(a) ? a : null;
}

// Текст-иконка типа сообщения
function labelOf(m) {
  if (m.isDocument) return '📎 бер';
  if (m.poll) return '📊 Опрос';
  if (m.stickerUrl || m.sticker) return '🎨 Наклейка';
  if (m.imageUrl) return '📷 Фото';
  if (m.audioUrl || m.voiceUrl) return '🎤 Голосовое';
  if (m.circleUrl) return '⭕ Кружок';
  if (m.videoUrl) вернет «📹 Видео»;
  if (m.text) return String(m.text);
  return '📎 Медиа';
}

function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// Общая отправка в OneSignal
асинхронная функция sendPush(p) {
  const payload = Object.assign({
    app_id: OS_APP,
    target_channel: 'push',
    chrome_web_icon: ICON,
    chrome_web_badge: ICON,
  }, p);
  const os = await fetch('https://api.onesignal.com/notifications', {
    метод: 'POST',
    заголовки: { 'Content-Type': 'application/json', Authorization: 'Key ' + OS_KEY },
    body: JSON.stringify(payload),
  });
  const data = await os.json().catch(() => ({}));
  return { ok: os.ok, status: os.status, recipients: data.recipients || 0, errors: data.errors, osId: data.id || null, osData: data };
}

// Настройка «показывать текст» — у ПОЛУЧАТЕЛЯ. Текст один на группу, поэтому разделим на две детали.
// Адресат: сначала ID подписок устройства (users/<uid>/pushSubs), иначе external_id
async function audience(uids, idToken) {
  const subIds = [];
  for (const u of uids) {
    const subs = await fbGet('users/' + u + '/pushSubs', idToken);
    if (subs && typeof subs === 'object') subIds.push(...Object.keys(subs));
  }
  if (subIds.length) return { include_subscription_ids: [...new Set(subIds)] };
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

  // ---------- ТЕСТ: толкни себя ----------
  if (kind === 'test') {
    const aud = await audience([uid], idToken);
    const r = await sendPush({
      ...aud,
      заголовки: { ru: '🧪 Проверка push', en: '🧪 Push test' },
      содержание: { ru: 'Если вы это видите., push работает ✅', en: 'Push работает ✅' },
      url: APP + '/',
      collapse_id: 'test',
    });
    const info = { osStatus: r.status, recipients: r.recipients, osId: r.osId, errors: r.errors || null, appId: OS_APP.slice(0, 8) + '…', via: aud.include_subscription_ids ? 'подписка' : 'external_id', targets: aud.include_subscription_ids ? aud.include_subscription_ids.length : 1 };
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors, info });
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

    const caller = (ожидайте fbGet('users/' + uid + '/username', idToken)) || 'Пользователь';
    const r = await sendPush({
      ...(await audience([call.target], idToken)),
      заголовки: { ru: '📞 Входящий звонок', en: '📞 Входящий звонок' },
      содержание: { ru: caller + (call.hasVideo ? ' • видеозвонок' : ' • аудиозвонок'), en: caller },
      URL: APP + '/?call=' + callId,
      свернуть_ид: 'вызов_' + идентификатор вызова,
      Приоритет: 10,
      ttl: 60,
    });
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

    const url = APP + '/?channel=' + ChannelId;
    const { withText, noText } = await splitByPreview(recipients, idToken);
    const title = clip(ch.name || 'Канал', 60);
    const base = { headings: { ru: title, en: title }, url, web_buttons: withButtons(url), collapse_id: 'channel_' + channelId };
    let r = { ok: true, recipients: 0 };
    если (withText.length) {
      const t = clip(labelOf(msg), 140);
      r = await sendPush(Object.assign({}, base, { ...(await audience(withText, idToken)), contents: { ru: t, en: t } }));
    }
    если (noText.length) {
      const t = 'Новый пост';
      const r2 = await sendPush(Object.assign({}, base, { ...(await audience(noText, idToken)), contents: { ru: t, en: t } }));
      r = { ok: r.ok && r2.ok, status: r2.status || r.status, recipients: r.recipients + r2.recipients, errors: r2.errors || r.errors };
    }
    await fbPut('channel_messages/' + channelId + '/' + msgId + '/notified', idToken, true);
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
    return res.status(200).json({ sent: recipients.length });
  }

  // ---------- КОРОТКИ: новая публичная публикация -> подписчикам ----------
  if (kind === 'short') {
    const postId = body.postId;
    if (!ID_RE.test(postId || '')) return res.status(400).json({ error: 'bad request' });
    const post = await fbGet('shorts/' + postId, idToken);
    if (!post || post.authorUid !== uid || post.visibility !== 'all') return res.status(403).json({ error: 'forbidden' });
    if (post.notified) return res.status(200).json({ sent: 0, duplicate: true });

    const fol = (await fbGet('followers/' + uid, idToken)) || {};
    const recipes = [];
    for (const f of Object.keys(fol)) {
      if (f !== uid && fol[f] && (await prefsOf(f, idToken)).shorts !== false) recips.push(f);
    }
    await fbPut('shorts/' + postId + '/notified', idToken, true);
    if (!recips.length) return res.status(200).json({ sent: 0 });

    константное имя = post.authorName || 'Пользователь';
    const text = clip(post.description || 'Новая публикация', 120) || «Новая публикация»;
    const r = await sendPush(Object.assign({
      заголовки: { ru: '🎬 ' + clip(name, 50), en: '🎬 ' + clip(name, 50) },
      содержимое: { ru: текст, en: текст },
      URL: APP + '/?short=' + postId,
      collapse_id: 'short_' + uid,
    }, await audience(recips, idToken)));
    if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
    return res.status(200).json({ sent: recips.length });
  }

  // ---------- СООБЩЕНИЕ (чат/группа) ----------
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
  для (состоящих из получателей) {
    const p = await prefsOf(u, idToken);
    if (isGroup ? p.groups : p.messages) allowed.push(u);
  }
  if (!allowed.length) { await fbPut('messages/' + chatId + '/' + msgId + '/notified', idToken, true); return res.status(200).json({ sent: 0 }); }

  const отправитель = msg.senderName || 'Пользователь';
  const hidden = !!msg.visibleTo;
  const title = isGroup ? clip(chat.groupName || 'Группа', 60) : clip(sender, 60);
  const url = APP + '/?chat=' + chatId;
  const avatar = isGroup || hidden ? null : await httpsAvatar(uid, idToken);
  const base = { headings: { ru: title, en: title }, url, web_buttons: withButtons(url), collapse_id: 'chat_' + chatId };
  if (avatar) base.chrome_web_image = avatar;

  // Скрытые сообщения: текст не показываем никому
  const split = hidden ? { withText: [], noText: allowed } : await splitByPreview(allowed, idToken);
  let r = { ok: true, recipients: 0 };
  если (split.withText.length) {
    let t = labelOf(msg);
    if (isGroup) t = sender + ': ' + t;
    t = clip(t, 140);
    r = await sendPush(Object.assign({}, base, await audience(split.withText, idToken), { contents: { ru: t, en: t } }));
  }
  если (split.noText.length) {
    константа т = скрыто? 'Новое сообщение' : (isGroup ? 'Новое сообщение от ' + отправитель : 'Новое сообщение');
    const r2 = await sendPush(Object.assign({}, base, await audience(split.noText, idToken), { contents: { ru: t, en: t } }));
    r = { ok: r.ok && r2.ok, status: r2.status || r.status, recipients: r.recipients + r2.recipients, errors: r2.errors || r.errors };
  }
  await fbPut('messages/' + chatId + '/' + msgId + '/notified', idToken, true);
  if (!r.ok) return res.status(502).json({ error: 'onesignal', status: r.status, details: r.errors });
  return res.status(200).json({ sent: allowed.length });
};
