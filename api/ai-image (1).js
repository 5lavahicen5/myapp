// Vercel function: источник картинок для ИИ-стикеров.
// AI_IMAGE_PROVIDER = "wikimedia" (по умолчанию) — поиск в Wikimedia Commons;
//                   = "pollinations" — генерация картинки по запросу (нейросеть Pollinations).
// Картинки отдаются через наш домен, чтобы браузер мог проверить их на 18+ без ограничений CORS.
const ALLOW_IMG = /^https:\/\/upload\.wikimedia\.org\//;
const crypto = require('crypto');
const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const ENV_PROVIDER = (process.env.AI_IMAGE_PROVIDER || 'wikimedia').toLowerCase();

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
// Выбор источника: переключатель администратора в базе (settings/aiImageProvider), иначе переменная окружения
async function currentProvider() {
  try {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) return ENV_PROVIDER;
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const now = Math.floor(Date.now() / 1000);
    const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
      iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.database',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
    const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }) })).json();
    const v = await (await fetch(DB + '/settings/aiImageProvider.json?access_token=' + encodeURIComponent(t.access_token))).json();
    return v === 'wikimedia' || v === 'pollinations' ? v : ENV_PROVIDER;
  } catch (e) { return ENV_PROVIDER; }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method' });
  const qs = req.query || {};

  async function sendImage(url) {
    const r = await fetch(url);
    if (!r.ok) return res.status(502).json({ error: 'image ' + r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) return res.status(413).json({ error: 'too big' });
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).send(buf);
  }

  // Картинка, сгенерированная нейросетью по запросу
  if (qs.gen) {
    const prompt = String(qs.gen).slice(0, 100);
    const seed = parseInt(qs.seed, 10) || 0;
    try {
      return await sendImage('https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt) +
        '?width=512&height=512&nologo=true&seed=' + seed);
    } catch (e) { return res.status(502).json({ error: 'generation failed' }); }
  }

  // Картинка из Wikimedia
  if (qs.img) {
    const img = String(qs.img);
    if (!ALLOW_IMG.test(img)) return res.status(400).json({ error: 'bad source' });
    try { return await sendImage(img); } catch (e) { return res.status(502).json({ error: 'fetch failed' }); }
  }

  const q = String(qs.q || '').trim().slice(0, 100);
  if (!q) return res.status(400).json({ error: 'no query' });

  const PROVIDER = await currentProvider();
  if (PROVIDER === 'pollinations') {
    // Три варианта генерации; клиент проверит каждый на 18+ и отправит первый безопасный
    const results = [0, 1, 2].map(function(seed) {
      return { thumb: '/api/ai-image?gen=' + encodeURIComponent(q) + '&seed=' + seed, title: 'Генерация ИИ' };
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ results: results });
  }

  try {
    const api = 'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
      encodeURIComponent(q) + '&gsrnamespace=6&gsrlimit=5&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=512&format=json&origin=*';
    const r = await fetch(api);
    if (!r.ok) return res.status(502).json({ error: 'search ' + r.status });
    const data = await r.json();
    const pages = (data.query && data.query.pages) || {};
    const results = Object.values(pages).map(function(p) {
      const ii = p.imageinfo && p.imageinfo[0];
      return ii ? { thumb: ii.thumburl, page: ii.descriptionurl, title: p.title } : null;
    }).filter(function(x) { return x && x.thumb && ALLOW_IMG.test(x.thumb); });
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(200).json({ results: results });
  } catch (e) {
    return res.status(502).json({ error: 'search failed' });
  }
};
