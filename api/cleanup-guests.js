// Vercel Cron: удаляет гостей, которые не заходили 24 часа.
// Секреты (в переменных окружения Vercel):
//   FIREBASE_SERVICE_ACCOUNT — JSON ключа сервисного аккаунта Firebase (целиком)
//   CRON_SECRET              — Vercel сам передаёт его в cron-вызов
// Гость = users/<uid>.isGuest === true. Последняя активность = users/<uid>.lastActive
// (если нет — createdAt).

const crypto = require('crypto');

const DAY = 24 * 60 * 60 * 1000;
const GUEST_TTL = DAY;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// JWT для сервисного аккаунта -> OAuth access token (без внешних библиотек)
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/userinfo.email',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  }));
  const unsigned = header + '.' + claims;
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token ' + r.status);
  return (await r.json()).access_token;
}

module.exports = async function handler(req, res) {
  if (req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
    return res.status(500).json({ error: 'FIREBASE_SERVICE_ACCOUNT не задан' });
  }
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const projectId = sa.project_id;
  const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';

  let token;
  try { token = await accessToken(sa); } catch (e) { return res.status(500).json({ error: 'auth', details: e.message }); }
  const auth = { Authorization: 'Bearer ' + token };

  // Все пользователи (только нужные поля не выбрать — RTDB отдаёт узел целиком)
  const usersRes = await fetch(DB + '/users.json?access_token=' + encodeURIComponent(token) + '&orderBy=%22isGuest%22&equalTo=true');
  if (!usersRes.ok) return res.status(502).json({ error: 'db', status: usersRes.status });
  const users = (await usersRes.json()) || {};

  const now = Date.now();
  const removed = [], failed = [];
  for (const uid of Object.keys(users)) {
    const u = users[uid];
    if (!u || u.isGuest !== true) continue;
    const last = u.lastActive || u.createdAt || 0;
    if (!last) {
      // старый гость без даты: ставим дату сейчас, удалим через сутки, если не вернётся
      await fetch(DB + '/users/' + uid + '/createdAt.json?access_token=' + encodeURIComponent(token), { method: 'PUT', body: String(now) });
      continue;
    }
    if (now - last < GUEST_TTL) continue;

    // 1. Аккаунт входа (Auth)
    const del = await fetch('https://identitytoolkit.googleapis.com/v1/projects/' + projectId + '/accounts/' + uid, {
      method: 'DELETE', headers: auth,
    });
    // 404 = уже удалён, это тоже нормально
    if (!del.ok && del.status !== 404) { failed.push({ uid, step: 'auth', status: del.status }); continue; }

    // 2. Данные профиля в базе
    await fetch(DB + '/users/' + uid + '.json?access_token=' + encodeURIComponent(token), { method: 'DELETE' });
    removed.push(uid);
  }
  return res.status(200).json({ removed: removed.length, failed });
};
