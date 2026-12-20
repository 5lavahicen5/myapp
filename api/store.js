// Бессерверная версия Vercel: все операции с волчатами, подарками и подписками (покупки за волчата,
// продажа подарков, подписка, одобрение покупок за реальные деньги, выдача волчат админом).
// Клиент больше не меняет монеты напрямую: правила Firebase запрещают.
// Секреты (Vercel): FIREBASE_SERVICE_ACCOUNT, FIREBASE_WEB_API_KEY (публичный, можно не задавать).

const crypto = require('crypto');
const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const WEB_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBASq241IVGHuYn8WsU3pynOY2PKGk0JAE';
const ID_RE = /^[-A-Za-z0-9_]{1,128}$/;
const DAY = 86400000;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
асинхронная функция accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.database',
    аудит: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: сейчас, exp: сейчас + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    метод: 'POST', заголовки: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token ' + r.status);
  return (await r.json()).access_token;
}
асинхронная функция verify(idToken) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + WEB_KEY, {
    метод: 'POST', заголовки: { 'Content-Type': 'application/json' }, тело запроса: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()).users || [])[0];
  return u && u.localId ? u.localId : null;
}

// Длительность подписки: "30 дней", "1 месяц", "1 год" и т.п.
function durationMs(str) {
  const d = String(str || '').toLowerCase();
  пусть m;
  if ((m = d.match(/(\d+)\s*(год|года|лет|год)/))) return parseInt(m[1], 10) * 365 * DAY;
  if ((m = d.match(/(\d+)\s*(мес|месяц)/))) return parseInt(m[1], 10) * 30 * DAY;
  if ((m = d.match(/(\d+)\s*(дн|day)/))) return parseInt(m[1], 10) * DAY;
  возврат 30 * ДНЕЙ;
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(500).json({ error: 'FIREBASE_SERVICE_ACCOUNT не назначен' });

  const idToken = (req.headers.authorization || '').replace(/^Bearer /, '');
  const uid = idToken ? await verify(idToken) : null;
  if (!uid) return res.status(401).json({ error: 'auth' });

  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  const q = '?access_token=' + encodeURIComponent(await accessToken(sa));
  const get = async (p) => (await (await fetch(DB + p + '.json' + q)).json());
  const put = (p, v) => fetch(DB + p + '.json' + q, { method: 'PUT', body: JSON.stringify(v) });
  const del = (p) => fetch(DB + p + '.json' + q, { method: 'DELETE' });
  const push = async (p, v) => (await (await fetch(DB + p + '.json' + q, { method: 'POST', body: JSON.stringify(v) })).json());
  const coinsOf = async (u) => { const c = await get('/users/' + u + '/coins'); return typeof c === 'number' ? c : 0; };
  const isAdmin = async (u) => !!(await get('/admins/' + u));

  const body = req.body || {};
  const action = body.action;

  // Выдать подарок/подписку/бонусы — общая логика покупок за волчата и одобрения
  async function grantSubscription(buyerUid, sub, subscriptionKeyNote) {
    const ms = durationMs(sub.duration);
    const pushed = await push('/users/' + buyerUid + '/subscriptions', {
      subscriptionId: sub.id || null, subscriptionName: sub.name || '', image: sub.image || '',
      преимущества: sub.benefits || [], длительность: sub.duration || '30 дней',
      expiresAt: Date.now() + ms, active: true, purchasedAt: Date.now(),
      валюта: subscriptionKeyNote || 'coins',
    });
    const benefits = Array.isArray(sub.benefits) ? sub.benefits : [];
    пусть бонус = 0;
    для (константа b преимуществ) {
      const low = String(b).toLowerCase();
      const m = low.match(/(\d+)\s*волчат/);
      if (m) bonus += parseInt(m[1], 10);
      if (low.indexOf('галочк') !== -1 || low.indexOf('badge') !== -1) {
        await put('/users/' + buyerUid + '/badge', { type: 'premium', subtype: 'premium', subscriptionId: pushed.name, assignedAt: Date.now() });
      }
      if (low.indexOf('обводк') !== -1 || low.indexOf('border') !== -1) {
        await put('/users/' + buyerUid + '/border', { type: 'premium', subscriptionId: pushed.name, assignedAt: Date.now() });
      }
    }
    if (bonus > 0) await put('/users/' + buyerUid + '/coins', (await coinsOf(buyerUid)) + bonus);
    возврат бонуса;
  }

  async function deliverGift(toUid, fromUid, fromName, gift, message, currency, price) {
    await push('/users/' + toUid + '/collection', {
      GiftId: Gift.giftId || Gift.id || null, GiftName: Gift.giftName || подарок.имя || 'Подарок',
      giftImage: gift.giftImage || gift.image || '', from: fromUid, fromName: fromName || '',
      to: toUid, message: message || '', time: Date.now(), price: price || 0,
      валюта: валюта, статус: 'доставлено',
    });
  }

  try {
    // ---- купить подарок за волчата ----
    if (action === 'buyGift') {
      const { giftId, recipientUid, message } = body;
      if (!ID_RE.test(giftId || '') || !ID_RE.test(recipientUid || '')) return res.status(400).json({ error: 'bad request' });
      const gift = await get('/store/gifts/' + giftId);
      if (!gift || !gift.coinPrice) return res.status(404).json({ error: 'подарок не найден' });
      const bal = await coinsOf(uid);
      if (bal < Gift.coinPrice) return res.status(402).json({ error: 'Недостаточно волчат' });
      const name = (await get('/users/' + uid + '/username')) || 'Пользователь';
      await put('/users/' + uid + '/coins', bal - gift.coinPrice);
      await deliverGift(recipientUid, uid, name, { giftId, giftName: gift.name, giftImage: gift.image }, String(message || '').slice(0, 200), 'coins', gift.coinPrice);
      return res.status(200).json({ ok: true, balance: bal - gift.coinPrice, giftName: gift.name });
    }

    // ---- продать подарок из коллекции ----
    if (action === 'sellGift') {
      const { itemId } = body;
      if (!ID_RE.test(itemId || '')) return res.status(400).json({ error: 'bad request' });
      const item = await get('/users/' + uid + '/collection/' + itemId);
      if (!item) return res.status(404).json({ error: 'подарок не найден' });
      const price = parseInt(item.price, 10) || 0;
      const bal = await coinsOf(uid);
      await put('/users/' + uid + '/coins', bal + price);
      await del('/users/' + uid + '/collection/' + itemId);
      return res.status(200).json({ ok: true, balance: bal + price });
    }

    // ---- подписка на волчата ----
    if (action === 'buySub') {
      const { subId } = body;
      if (!ID_RE.test(subId || '')) return res.status(400).json({ error: 'bad request' });
      const sub = await get('/store/subscriptions/' + subId);
      if (!sub || !sub.coinPrice) return res.status(404).json({ error: 'подписка не найдена' });
      const bal = await coinsOf(uid);
      if (bal < sub.coinPrice) return res.status(402).json({ error: 'Недостаточно волчат' });
      await put('/users/' + uid + '/coins', bal - sub.coinPrice);
      const bonus = await grantSubscription(uid, Object.assign({ id: subId }, sub), 'coins');
      return res.status(200).json({ ok: true, bonus, balance: (await coinsOf(uid)) });
    }

    // ---- АДМИН: одобрение или отклонение покупки за реальные деньги ----
    if (action === 'approve' || action === 'reject') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { pendingId } = body;
      if (!ID_RE.test(pendingId || '')) return res.status(400).json({ error: 'bad request' });
      const p = await get('/pendingPurchases/' + pendingId);
      if (!p) return res.status(404).json({ error: 'не найдено' });
      if (p.status !== 'pending') return res.status(409).json({ error: 'уже обработано: ' + p.status });
      if (action === 'reject') {
        await put('/pendingPurchases/' + pendingId + '/status', 'rejected');
        return res.status(200).json({ ok: true, status: 'rejected' });
      }
      if (p.type === 'gift' && p.giftData) {
        const g = p.giftData;
        await deliverGift(g.to || p.recipientUid, p.senderUid, p.senderName, { giftId: g.giftId, giftName: g.giftName, giftImage: g.giftImage }, g.message, 'real', g.price);
      } else if (p.type === 'subscription' && p.subscriptionData) {
        await grantSubscription(p.senderUid, p.subscriptionData, 'real');
      } else if (p.type === 'coins' && p.coinsData) {
        await put('/users/' + p.recipientUid + '/coins', (await coinsOf(p.recipientUid)) + (parseInt(p.coinsData.coins, 10) || 0));
      } else {
        return res.status(400).json({ error: 'неизвестный тип покупки' });
      }
      await put('/pendingPurchases/' + pendingId + '/status', 'approved');
      await put('/pendingPurchases/' + pendingId + '/approvedAt', Date.now());
      await put('/pendingPurchases/' + pendingId + '/approvedBy', uid);
      return res.status(200).json({ ok: true, status: 'approved' });
    }

    // ---- АДМИН: публикация «на стороне» (видны друзья автора до решений) ----
    if (action === 'approvePending' || action === 'markAiPending' || action === 'removePending') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const {postId, причина} = тело;
      if (!ID_RE.test(postId || '')) return res.status(400).json({ error: 'bad request' });
      const p = await get('/shortsPending/' + postId);
      if (!p) return res.status(404).json({ error: 'не найдено' });
      if (action === 'removePending') {
        await put('/shortsPending/' + postId + '/removed', { reason: String(reason || '18+').slice(0, 80), by: uid, time: Date.now() });
        await put('/shortsPending/' + postId + '/url', null);
        await put('/shortsPending/' + postId + '/media', null);
        return res.status(200).json({ ok: true, status: 'removed' });
      }
      if (p.removed) return res.status(409).json({ error: 'публикация уже удалена' });
      const media = Array.isArray(p.media)? p.media.slice(0, 10) : [];
      const pub = {
        authorUid: p.authorUid, authorName: p.authorName || '', title: String(p.title || '').slice(0, 100), url: p.url || (media[0] && media[0].url) || '',
        publicId: p.publicId || null, kind: p.kind || 'image', media,
        описание: String(p.description || '').slice(0, 300),
        хэштеги: Array.isArray(p.hashtags) ? p.hashtags.slice(0, 10) : [],
        visibility: ['all', 'followers', 'me'].includes(p.visibility) ? p.visibility : 'all',
        aiMark: action === 'markAiPending' ? true : !!p.aiMark,
        commentsOff: !!p.commentsOff, likesHidden: !!p.likesHidden,
        теги: Array.isArray(p.tags) ? p.tags : [], время: p.time || Date.now(),
        skippedCheck: !!p.skippedCheck, reviewed: true, reviewedBy: uid
      };
      const path = pub.visibility === 'followers' ? '/shortsFollowers/' + pub.authorUid + '/' + postId
                 : (pub.visibility === 'me' ? '/shortsPrivate/' + pub.authorUid + '/' + postId : '/shorts/' + postId);
      await put(path, pub);
      await put('/shortsPending/' + postId, null);
      const viewers = Object.keys(p.friends || {}).concat([p.authorUid]);
      for (const v of viewers) { await put('/pendingFor/' + v + '/' + postId, null); }
      return res.status(200).json({ ok: true, status: 'published', path });
    }

    // ---- АДМИН: в свою очередь вручную проверяю шорты ----
    if (action === 'approveReview' || action === 'rejectReview') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { reviewId } = body;
      if (!ID_RE.test(reviewId || '')) return res.status(400).json({ error: 'bad request' });
      const r = await get('/reviewQueue/' + reviewId);
      if (!r) return res.status(404).json({ error: 'не найдено' });
      if (r.status !== 'pending') return res.status(409).json({ error: 'уже обработано: ' + r.status });
      if (action === 'rejectReview') {
        await put('/reviewQueue/' + reviewId + '/status', 'rejected');
        return res.status(200).json({ ok: true, status: 'rejected' });
      }
      const media = Array.isArray(r.media)? r.media.slice(0, 10) : [];
      if (!media.length || !media[0].url) return res.status(400).json({ error: 'в заявке нет файлов' });
      const post = {
        authorUid: r.authorUid, authorName: r.authorName || '', title: String(r.title || '').slice(0, 100),
        url: media[0].url, publicId: media[0].publicId || null, kind: media[0].kind || 'image',
        медиа, описание: String(r.description || '').slice(0, 300),
        хэштеги: Array.isArray(r.hashtags) ? r.hashtags.slice(0, 10) : [],
        visibility: ['all', 'followers', 'me'].includes(r.visibility) ? r.visibility : 'all',
        aiMark: !!r.aiMark, commentsOff: !!r.commentsOff, likesHidden: !!r.likesHidden,
        время: Date.now(), reviewed: true, reviewedBy: uid
      };
      const path = post.visibility === 'followers' ? '/shortsFollowers/' + post.authorUid
                 : (post.visibility === 'me' ? '/shortsPrivate/' + post.authorUid : '/shorts');
      await push(path, post);
      await put('/reviewQueue/' + reviewId + '/status', 'approved');
      await put('/reviewQueue/' + reviewId + '/approvedBy', uid);
      return res.status(200).json({ ok: true, status: 'approved' });
    }

    // ---- АДМИН: мут аккаунта (нельзя публиковать в Шортс) ----
    if (action === 'setMute') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { targetUid, muted } = body;
      if (!ID_RE.test(targetUid || '') || typeof muted !== 'boolean') return res.status(400).json({ error: 'bad request' });
      await put('/users/' + targetUid + '/muted', muted);
      await push('/adminLogs/mute', { target: targetUid, muted, by: uid, time: Date.now() });
      return res.status(200).json({ ok: true, muted });
    }

    // ---- АДМИН: выдать волчата ----
    if (action === 'adminGive') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { targetUid, amount, reason } = body;
      const n = parseInt(amount, 10);
      if (!ID_RE.test(targetUid || '') || !(n > 0 && n <= 1000000)) return res.status(400).json({ error: 'bad request' });
      await put('/users/' + targetUid + '/coins', (await coinsOf(targetUid)) + n);
      await push('/adminLogs/coins', { to: targetUid, amount: n, reason: String(reason || '').slice(0, 200), by: uid, time: Date.now() });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    return res.status(500).json({ error: 'server', details: e.message });
  }
};
