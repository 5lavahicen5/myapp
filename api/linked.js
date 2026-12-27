// Vercel Serverless Function: связанные аккаунты.
// Любое действие от имени связанного аккаунта выполняется ТОЛЬКО здесь, после проверок:
// связь активна, обе стороны подтвердили, разрешение выдано владельцем, есть журнал и уведомление.
// Пароль проверяется через Firebase Auth и нигде не сохраняется.
// Секреты (Vercel): FIREBASE_SERVICE_ACCOUNT, ONESIGNAL_REST_KEY (уведомления), необязательно FIREBASE_WEB_API_KEY.
const crypto = require('crypto');

const DB = process.env.FIREBASE_DB_URL || 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const WEB_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBASq241IVGHuYn8WsU3pynOY2PKGk0JAE';
const OS_APP = process.env.ONESIGNAL_APP_ID || 'bea65e50-4d90-454a-a332-1f4af65970b4';
const OS_KEY = process.env.ONESIGNAL_REST_KEY;
const MAX_LINKS = 5;
const MAX_TEXT = 1000;

// Что можно выдать другому аккаунту. Новые действия добавляются только сюда и в обработчик act.
const ACTIONS = {
  sendMessage: 'Писать сообщения в чатах',
  readChats: 'Видеть список чатов',
  readMessages: 'Читать сообщения в чатах',
  fullLogin: 'Полный вход в мой аккаунт (30 мин)'
};
const SESSION_MIN = 30;
// Действия «от имени» (act) — только эти. fullLogin сюда не входит: это отдельный сценарий.
const ACT_KINDS = ['sendMessage', 'readChats', 'readMessages'];

const ID_RE = /^[-A-Za-z0-9_]{1,128}$/;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token');
  return (await r.json()).access_token;
}

// Кто вошёл: проверка Firebase ID-токена
async function verifyId(idToken) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + WEB_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()).users || [])[0];
  return u && u.localId ? { uid: u.localId, email: u.email || '' } : null;
}

// Проверка пароля через Firebase Auth. Email берётся из самого аккаунта (как при регистрации),
// а не строится из логина, потому что регистрация приводит логин к виду «буквы и цифры».
async function verifyPassword(email, password) {
  if (typeof password !== 'string' || !password || !email) return false;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + WEB_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email, password: password, returnSecureToken: false }),
  });
  if (!r.ok) return false;
  const d = await r.json();
  return !!d.localId;
}

// ---------- база (через сервисный аккаунт) ----------
function q(tok) { return 'access_token=' + encodeURIComponent(tok); }
async function dbGet(path, tok) {
  const r = await fetch(DB + path + '.json?' + q(tok));
  if (!r.ok) { console.log('dbGet: ошибка базы', r.status, path, (await r.text()).slice(0, 200)); return null; }
  return r.json();
}
async function dbGetQuery(path, tok, query) {
  const r = await fetch(DB + path + '.json?' + q(tok) + '&' + query);
  if (!r.ok) { console.log('dbGetQuery: ошибка базы', r.status, path); return null; }
  return r.json();
}
async function dbSet(path, tok, val) {
  return fetch(DB + path + '.json?' + q(tok), { method: 'PUT', body: JSON.stringify(val) });
}
async function dbDel(path, tok) {
  return fetch(DB + path + '.json?' + q(tok), { method: 'DELETE' });
}
async function dbPush(path, tok, val) {
  const r = await fetch(DB + path + '.json?' + q(tok), { method: 'POST', body: JSON.stringify(val) });
  return (await r.json()).name;
}

// ---------- уведомления (OneSignal, по внешнему ID = uid) ----------
async function notify(uid, title, text, url) {
  if (!OS_KEY) return;
  try {
    await fetch('https://api.onesignal.com/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + OS_KEY },
      body: JSON.stringify({
        app_id: OS_APP, target_channel: 'push',
        include_aliases: { external_id: [uid] },
        headings: { ru: title, en: title }, contents: { ru: text, en: text },
        url: url || (process.env.APP_URL || '') + '/',
        collapse_id: 'link_' + uid,
      }),
    });
  } catch (e) { /* уведомление не критично */ }
}

function linkIdFor(a, b) {
  return crypto.createHash('sha256').update([a, b].sort().join('|')).digest('hex').slice(0, 32);
}
function otherOf(link, uid) { return link.p1 === uid ? link.p2 : link.p1; }
function isParty(link, uid) { return link && (link.p1 === uid || link.p2 === uid); }
function fail(res, code, msg) { return res.status(code).json({ error: msg }); }

async function removeLink(id, link, tok) {
  await dbDel('/links/' + id, tok);
  await dbDel('/userLinks/' + link.p1 + '/' + id, tok);
  await dbDel('/userLinks/' + link.p2 + '/' + id, tok);
}

function sha256(x) { return crypto.createHash('sha256').update(String(x)).digest('hex'); }

// Пользовательский токен входа (как в admin-login.js): подписывается сервисным аккаунтом
function customToken(sa, uid) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email, sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now, exp: now + 3600, uid: uid,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  return unsigned + '.' + b64url(sig);
}

// Проверка и возврат по билету (без пароля и без входа в аккаунт)
async function sessionAction(res, body) {
  const sid = String(body.sessionId || ''), ticket = String(body.ticket || '');
  if (!ID_RE.test(sid) || !ticket) return fail(res, 400, 'Неверная сессия');
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const tok = await accessToken(sa);
  const s = await dbGet('/linkSessions/' + sid, tok);
  if (!s || sha256(ticket) !== s.ticketHash) return fail(res, 403, 'Неверный билет');
  if (body.action === 'checkSession') {
    return res.status(200).json({ active: !s.ended && s.expiresAt > Date.now(), expiresAt: s.expiresAt });
  }
  // endSession: закрываем сессию и возвращаем вход в свой аккаунт
  if (!s.ended) {
    await dbSet('/linkSessions/' + sid + '/ended', tok, true);
    const cur = await dbGet('/viewerSessions/' + s.viewer, tok);
    if (cur && cur.sessionId === sid) await dbDel('/viewerSessions/' + s.viewer, tok);
    await notify(s.target, '🔐 Вход через связь завершён', 'Сессия в вашем аккаунте закрыта.');
    await dbPush('/linkLogs/' + s.target, tok, { by: s.viewer, kind: 'endSession', time: Date.now() });
  }
  return res.status(200).json({ token: customToken(sa, s.viewer) });
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(500).json({ error: 'server' });

  const early = req.body || {};
  if (early.action === 'endSession' || early.action === 'checkSession') {
    try { return await sessionAction(res, early); }
    catch (e) { console.log('session error', e && e.message); return res.status(500).json({ error: 'server' }); }
  }
  const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!idToken) return res.status(401).json({ error: 'auth' });
  const acc = await verifyId(idToken);
  if (!acc) return res.status(401).json({ error: 'auth' });
  const uid = acc.uid;
  const email = acc.email;

  const body = req.body || {};
  const action = body.action;
  let tok;
  try {
    tok = await accessToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  } catch (e) { return res.status(500).json({ error: 'server' }); }

  try {
    // ---- проверка пароля (вход в окно связывания) ----
    if (action === 'checkPassword') {
      if (!(await verifyPassword(email, body.password))) return fail(res, 403, 'Неверный пароль');
      return res.status(200).json({ ok: true });
    }

    // ---- список связей (без пароля: только свои связи) ----
    if (action === 'listLinks') {
      const ids = Object.keys((await dbGet('/userLinks/' + uid, tok)) || {});
      const out = [];
      for (const id of ids) {
        const link = await dbGet('/links/' + id, tok);
        if (!link || !isParty(link, uid)) continue;
        const other = otherOf(link, uid);
        const name = (await dbGet('/users/' + other + '/username', tok)) || 'Пользователь';
        out.push({
          id: id, status: link.status, other: other, otherName: name,
          iRequested: link.requestedBy === uid,
          grantsMine: (link.grants && link.grants[uid]) || {},
          grantsTheirs: (link.grants && link.grants[other]) || {},
        });
      }
      return res.status(200).json({ links: out, max: MAX_LINKS, actions: ACTIONS });
    }

    // ---- запрос на связывание (нужен пароль) ----
    if (action === 'request') {
      const target = String(body.target || '');
      if (!ID_RE.test(target) || target === uid) return fail(res, 400, 'Неверный аккаунт');
      if (!(await verifyPassword(email, body.password))) return fail(res, 403, 'Неверный пароль');
      // Проверяем, что профиль пользователя существует (а не только поле username)
      const targetNode = await dbGet('/users/' + target, tok);
      if (!targetNode || typeof targetNode !== 'object') {
        console.log('linked request: профиль не найден', target);
        return fail(res, 404, 'Этот аккаунт не найден в базе. Попросите друга войти в приложение.');
      }
      const mine = Object.keys((await dbGet('/userLinks/' + uid, tok)) || {});
      const theirs = Object.keys((await dbGet('/userLinks/' + target, tok)) || {});
      if (mine.length >= MAX_LINKS) return fail(res, 400, 'Лимит: не больше ' + MAX_LINKS + ' связей');
      if (theirs.length >= MAX_LINKS) return fail(res, 400, 'У этого аккаунта уже ' + MAX_LINKS + ' связей');
      const id = linkIdFor(uid, target);
      if (await dbGet('/links/' + id, tok)) return fail(res, 400, 'Связь с этим аккаунтом уже есть или ожидает ответа');
      const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';
      const [p1, p2] = [uid, target].sort();
      await dbSet('/links/' + id, tok, { p1: p1, p2: p2, status: 'pending', requestedBy: uid, createdAt: Date.now(), grants: {} });
      await dbSet('/userLinks/' + uid + '/' + id, tok, true);
      await dbSet('/userLinks/' + target + '/' + id, tok, true);
      await notify(target, '🔗 Запрос на связывание', me + ' хочет связать аккаунты. Откройте окно связывания.');
      return res.status(200).json({ ok: true, linkId: id });
    }

    // ---- ответ на запрос (нужен пароль) ----
    if (action === 'accept' || action === 'reject' || action === 'cancel' || action === 'unlink') {
      const id = String(body.linkId || '');
      if (!ID_RE.test(id)) return fail(res, 400, 'Неверная связь');
      const link = await dbGet('/links/' + id, tok);
      if (!link || !isParty(link, uid)) return fail(res, 404, 'Связь не найдена');
      const other = otherOf(link, uid);

      if (action === 'reject' || action === 'cancel') {
        if (link.status !== 'pending') return fail(res, 400, 'Связь уже подтверждена');
        if (action === 'cancel' && link.requestedBy !== uid) return fail(res, 403, 'Отменить может только отправитель');
        if (action === 'reject' && link.requestedBy === uid) return fail(res, 403, 'Это ваш запрос');
        await removeLink(id, link, tok);
        return res.status(200).json({ ok: true });
      }

      if (!(await verifyPassword(email, body.password))) return fail(res, 403, 'Неверный пароль');

      if (action === 'accept') {
        if (link.status !== 'pending' || link.requestedBy === uid) return fail(res, 400, 'Нельзя подтвердить');
        const count = Object.keys((await dbGet('/userLinks/' + uid, tok)) || {}).length;
        if (count > MAX_LINKS) return fail(res, 400, 'Лимит связей');
        await dbSet('/links/' + id + '/status', tok, 'active');
        const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';
        await notify(link.requestedBy, '🔗 Аккаунты связаны', me + ' подтвердил связь. Настройте, что разрешить.');
        return res.status(200).json({ ok: true });
      }

      // unlink — отвязать может любая сторона
      await removeLink(id, link, tok);
      const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';
      await notify(other, '🔗 Связь разорвана', me + ' отвязал аккаунт.');
      return res.status(200).json({ ok: true });
    }

    // ---- выдать или забрать разрешения своего аккаунта (нужен пароль) ----
    if (action === 'setGrants') {
      const id = String(body.linkId || '');
      if (!ID_RE.test(id)) return fail(res, 400, 'Неверная связь');
      const link = await dbGet('/links/' + id, tok);
      if (!link || !isParty(link, uid) || link.status !== 'active') return fail(res, 400, 'Связь не активна');
      if (!(await verifyPassword(email, body.password))) return fail(res, 403, 'Неверный пароль');
      const changes = body.grants || {};
      const other = otherOf(link, uid);
      const changed = [];
      for (const key of Object.keys(ACTIONS)) {
        if (!(key in changes)) continue;
        const on = !!changes[key];
        await dbSet('/links/' + id + '/grants/' + uid + '/' + key, tok, on);
        changed.push(ACTIONS[key] + (on ? ' — разрешено' : ' — запрещено'));
      }
      if (changed.length) {
        const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';
        await notify(other, '🔐 Разрешения изменены', me + ': ' + changed.join('; '));
      }
      return res.status(200).json({ ok: true, changed: changed.length });
    }

    // ---- полный вход в аккаунт друга (только по его разрешению fullLogin) ----
    if (action === 'startFullLogin') {
      const id = String(body.linkId || '');
      if (!ID_RE.test(id)) return fail(res, 400, 'Неверная связь');
      const link = await dbGet('/links/' + id, tok);
      if (!link || !isParty(link, uid) || link.status !== 'active') return fail(res, 403, 'Связь не активна');
      const target = otherOf(link, uid);
      if (!(link.grants && link.grants[target] && link.grants[target].fullLogin === true)) return fail(res, 403, 'Полный вход не разрешён');
      // Администраторов нельзя открыть через связь (и администраторы не входят через связь)
      if (await dbGet('/admins/' + target, tok)) return fail(res, 403, 'Аккаунт администратора нельзя открыть через связь');
      if (await dbGet('/admins/' + uid, tok)) return fail(res, 403, 'Администраторы не входят через связь');
      const cur = await dbGet('/viewerSessions/' + uid, tok);
      if (cur && cur.expiresAt > Date.now()) return fail(res, 400, 'Вы уже в аккаунте друга');
      const sessionId = crypto.randomBytes(16).toString('hex');
      const ticket = crypto.randomBytes(32).toString('hex');
      const expiresAt = Date.now() + SESSION_MIN * 60 * 1000;
      await dbSet('/linkSessions/' + sessionId, tok, { viewer: uid, target: target, linkId: id, ticketHash: sha256(ticket), createdAt: Date.now(), expiresAt: expiresAt, ended: false });
      await dbSet('/viewerSessions/' + uid, tok, { sessionId: sessionId, expiresAt: expiresAt });
      const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';
      const targetName = (await dbGet('/users/' + target + '/username', tok)) || 'Пользователь';
      await notify(target, '🔐 Вход в ваш аккаунт', me + ' вошёл в ваш аккаунт через связь на ' + SESSION_MIN + ' мин.');
      await dbPush('/linkLogs/' + target, tok, { by: uid, kind: 'fullLogin', time: Date.now() });
      const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      return res.status(200).json({ token: customToken(sa, target), sessionId: sessionId, ticket: ticket, expiresAt: expiresAt, targetName: targetName });
    }

    // ---- друг завершает все сессии в свой аккаунт (нужен пароль) ----
    if (action === 'revokeSessions') {
      if (!(await verifyPassword(email, body.password))) return fail(res, 403, 'Неверный пароль');
      const list = (await dbGetQuery('/linkSessions', tok, 'orderBy=%22target%22&equalTo=%22' + encodeURIComponent(uid) + '%22')) || {};
      let n = 0;
      for (const sid of Object.keys(list)) {
        const x = list[sid];
        if (!x || x.ended) continue;
        await dbSet('/linkSessions/' + sid + '/ended', tok, true);
        await dbDel('/viewerSessions/' + x.viewer, tok);
        n++;
      }
      await notify(uid, '🔐 Сессии завершены', 'Все входы через связь закрыты.');
      return res.status(200).json({ ok: true, revoked: n });
    }

    // ---- действие от имени связанного аккаунта ----
    if (action === 'act') {
      const id = String(body.linkId || '');
      const kind = String(body.kind || '');
      if (!ID_RE.test(id) || !ACT_KINDS.includes(kind)) return fail(res, 400, 'Неверное действие');
      const link = await dbGet('/links/' + id, tok);
      if (!link || !isParty(link, uid) || link.status !== 'active') return fail(res, 403, 'Связь не активна');
      const actingAs = otherOf(link, uid);
      // Главная проверка: владелец аккаунта должен был разрешить это действие
      if (!(link.grants && link.grants[actingAs] && link.grants[actingAs][kind] === true)) {
        return fail(res, 403, 'Это действие не разрешено');
      }
      const me = (await dbGet('/users/' + uid + '/username', tok)) || 'Пользователь';

      if (kind === 'readChats') {
        const all = (await dbGet('/chats', tok)) || {};
        const mine = [];
        for (const cid of Object.keys(all)) {
          const c = all[cid];
          if (!c || !c.participants || !c.participants[actingAs]) continue;
          let name = c.groupName || '';
          if (c.type !== 'group') {
            const other = Object.keys(c.participants).find((p) => p !== actingAs);
            name = other ? ((await dbGet('/users/' + other + '/username', tok)) || 'Чат') : 'Чат';
          }
          mine.push({ id: cid, name: name, type: c.type || 'direct' });
        }
        await dbPush('/linkLogs/' + actingAs, tok, { by: uid, kind: kind, time: Date.now() });
        await notify(actingAs, '👁 Ваш список чатов', me + ' открыл список чатов от вашего имени.');
        return res.status(200).json({ chats: mine });
      }

      // readMessages: последние 50 сообщений чата, где состоит владелец аккаунта
      if (kind === 'readMessages') {
        const chatId = String(body.chatId || '');
        if (!ID_RE.test(chatId)) return fail(res, 400, 'Неверный чат');
        const chat = await dbGet('/chats/' + chatId, tok);
        if (!chat || !chat.participants || !chat.participants[actingAs]) return fail(res, 403, 'Чат недоступен от этого аккаунта');
        const raw = (await dbGetQuery('/messages/' + chatId, tok, 'orderBy=%22%24key%22&limitToLast=50')) || {};
        const list = Object.keys(raw).map(function (k) {
          const m = raw[k] || {};
          if (m.visibleTo && typeof m.visibleTo === 'object' && !m.visibleTo[actingAs]) return null;
          const kindOf = m.imageUrl ? 'image' : m.videoUrl ? 'video' : m.voiceUrl ? 'voice' : m.circleUrl ? 'circle' : (m.stickerUrl || m.sticker) ? 'sticker' : '';
          return { id: k, text: String(m.text || ''), senderId: String(m.senderId || ''), senderName: String(m.senderName || ''), time: m.time || 0, kind: kindOf };
        }).filter(Boolean).sort(function (a, b) { return a.time - b.time; });
        await dbPush('/linkLogs/' + actingAs, tok, { by: uid, kind: kind, chatId: chatId, time: Date.now() });
        return res.status(200).json({ messages: list });
      }

      // sendMessage: чат должен быть, и в нём должен состоять владелец аккаунта
      const chatId = String(body.chatId || '');
      if (!ID_RE.test(chatId)) return fail(res, 400, 'Неверный чат');
      const chat = await dbGet('/chats/' + chatId, tok);
      if (!chat || !chat.participants || !chat.participants[actingAs]) return fail(res, 403, 'Чат недоступен от этого аккаунта');
      const text = String(body.text || '').trim();
      if (!text || text.length > MAX_TEXT) return fail(res, 400, 'Текст от 1 до ' + MAX_TEXT + ' символов');
      await dbPush('/messages/' + chatId, tok, {
        text: text, senderId: actingAs, senderName: (await dbGet('/users/' + actingAs + '/username', tok)) || 'Пользователь',
        time: Date.now(), status: 'sent', readCount: 0, viaLinkedBy: uid,
      });
      await dbPush('/linkLogs/' + actingAs, tok, { by: uid, kind: kind, chatId: chatId, time: Date.now() });
      await notify(actingAs, '✉️ Сообщение от вашего имени', me + ' отправил сообщение от вашего имени.');
      return res.status(200).json({ ok: true });
    }

    return fail(res, 400, 'Неизвестное действие');
  } catch (e) {
    return res.status(500).json({ error: 'server' });
  }
};
