// Версель Крон (раз в сутки): переносит старые приватные публикации из общего раздела
// и начисления волчат авторам за просмотры.
// 100 уникальных просмотров = 1 волчонок. С отметкой ИИ: 300 просмотров = 1 волчонок.
// Сам автор и повторные просмотры не засчитываются.
// Секреты (Vercel): FIREBASE_SERVICE_ACCOUNT, CRON_SECRET.

const crypto = require('crypto');
const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const RATE = 100;
const AI_RATE = 300;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
асинхронная функция accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.database',
    аудит: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: сейчас, exp: сейчас + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    метод: 'POST', заголовки: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token ' + r.status);
  return (await r.json()).access_token;
}

module.exports = async function handler(req, res) {
  if (req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) return res.status(401).json({ error: 'unauthorized' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(500).json({ error: 'FIREBASE_SERVICE_ACCOUNT не назначен' });

  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const q = '?access_token=' + encodeURIComponent(await accessToken(sa));
  const get = async (path) => (await (await fetch(DB + path + '.json' + q)).json()) || {};
  const put = (path, body) => fetch(DB + path + '.json' + q, { method: 'PUT', body: JSON.stringify(body) });
  const errors = [];

  // 1. Миграция: публикация не для всех — из общего раздела в приватный
  const pub = await get('/shorts');
  пусть moved = 0;
  for (const id of Object.keys(pub)) {
    const p = pub[id];
    if (!p || !p.authorUid || p.visibility === 'all' || !p.visibility) continue;
    const dest = p.visibility === 'followers' ? '/shortsFollowers/' : '/shortsPrivate/';
    try {
      const a = await put(dest + p.authorUid + '/' + id, p);
      if (!a.ok) throw new Error('move ' + a.status);
      await put('/shorts/' + id, null);
      moved++;
    } catch (e) { errors.push({ postId: id, step: 'migrate', error: e.message }); }
  }

  // 2. Собираем все публикации из трёх разделов
  const all = [];
  for (const id of Object.keys(await get('/shorts'))) {
    const p = (await get('/shorts/' + id));
    if (p && p.authorUid) all.push({ id, p });
  }
  for (const root of ['/shortsFollowers/', '/shortsPrivate/']) {
    const byAuthor = await get(root.slice(0, -1));
    for (const author of Object.keys(byAuthor)) {
      for (const id of Object.keys(byAuthor[author] || {})) {
        const p = byAuthor[author][id];
        if (p && p.authorUid) all.push({ id, p });
      }
    }
  }

  // 3. Скрытым модератором публикация не оплачивается
  const hidden = await get('/shortHidden');
  // 4. Начисление за просмотры
  const payouts = await get('/shortPayouts');
  пусть posts = 0, coins = 0;
  for (const { id, p } of all) {
    если (hidden[id]) продолжить;
    const views = await get('/shortViews/' + id);
    const counted = Object.keys(views).filter((u) => u !== p.authorUid && views[u] === true).length;
    const batches = Math.floor(counted / (p.aiMark ? AI_RATE : RATE));
    const prev = (payouts[id] && payouts[id].batches) || 0;
    const add = batches - prev;
    если (add <= 0) продолжить;
    try {
      const current = await get('/users/' + p.authorUid + '/coins');
      const c = await put('/users/' + p.authorUid + '/coins', (typeof current === 'number' ? current : 0) + add);
      if (!c.ok) throw new Error('coins ' + c.status);
      await put('/shortPayouts/' + id, { batches: batches, updatedAt: Date.now() });
      posts++; coins += add;
    } catch (e) { errors.push({ postId: id, step: 'pay', error: e.message }); }
  }
  return res.status(200).json({ moved, posts, coins, errors });
};
