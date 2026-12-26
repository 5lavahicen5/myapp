// Вход в админ-панель: проверка логина и пароля на сервере, затем выдача защищённого входа Firebase.
// Пароли админов хранятся только в виде хеша (PBKDF2 + соль) в admins/<uid>/passHash и passSalt.
// Секреты (Vercel): FIREBASE_SERVICE_ACCOUNT.
const crypto = require('crypto');
const util = require('util');
const pbkdf2 = util.promisify(crypto.pbkdf2);
const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const ITER = 210000;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.database',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token');
  return (await r.json()).access_token;
}
// Пользовательский токен входа для Firebase Auth (подписывается сервисным аккаунтом)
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
async function hashPass(pass, salt) {
  return (await pbkdf2(pass, salt, ITER, 32, 'sha256')).toString('hex');
}
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(500).json({ error: 'server' });
  const login = String((req.body && req.body.login) || '').trim().slice(0, 40);
  const pass = String((req.body && req.body.password) || '');
  if (!login || !pass) return res.status(400).json({ error: 'Введите логин и пароль' });

  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const q = '?access_token=' + encodeURIComponent(await accessToken(sa));

  // Защита от перебора: 5 неверных попыток подряд — блокировка на 15 минут
  const attemptKey = Buffer.from(login.toLowerCase()).toString('base64url');
  const attempt = (await (await fetch(DB + '/loginAttempts/' + attemptKey + '.json' + q)).json()) || {};
  if (attempt.lockUntil && Date.now() < attempt.lockUntil) {
    const mins = Math.ceil((attempt.lockUntil - Date.now()) / 60000);
    return res.status(429).json({ error: 'Слишком много попыток. Подождите ' + mins + ' мин.' });
  }
  const failed = async () => {
    const count = (attempt.count || 0) + 1;
    const body = count >= 5 ? { count: 0, lockUntil: Date.now() + 15 * 60 * 1000 } : { count: count };
    await fetch(DB + '/loginAttempts/' + attemptKey + '.json' + q, { method: 'PATCH', body: JSON.stringify(body) });
  };
  const found = await (await fetch(DB + '/admins.json' + q + '&orderBy=%22username%22&equalTo=' + encodeURIComponent('"' + login + '"'))).json();
  const entries = Object.entries(found || {});
  // Одинаковый ответ, чтобы не подсказывать, существует ли логин
  const fail = () => res.status(401).json({ error: 'Неверный логин или пароль' });
  if (!entries.length) { await failed(); return fail(); }

  for (const [uid, adm] of entries) {
    let ok = false;
    if (adm.passHash && adm.passSalt) {
      ok = safeEq(await hashPass(pass, adm.passSalt), adm.passHash);
    } else if (adm.password) {
      // старый вариант (пароль открытым текстом): проверяем и сразу переводим на хеш
      ok = safeEq(adm.password, pass);
      if (ok) {
        const salt = crypto.randomBytes(16).toString('hex');
        await fetch(DB + '/admins/' + uid + '.json' + q, { method: 'PATCH', body: JSON.stringify({ passHash: await hashPass(pass, salt), passSalt: salt, password: null }) });
      }
    }
    if (!ok) continue;
    await fetch(DB + '/loginAttempts/' + attemptKey + '.json' + q, { method: 'DELETE' });
    if (adm.role !== 'superadmin') return res.status(403).json({ error: 'Доступ только для суперадминов' });
    return res.status(200).json({ token: customToken(sa, uid), uid: uid });
  }
  await failed();
  return fail();
};
module.exports.hashPass = hashPass;
