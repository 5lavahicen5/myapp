// Vercel serverless: все операции с волчатами, подарками и подписками (покупки за волчата,
// продажа подарков, подписки, одобрение покупок за реальные деньги, выдача волчат админом).
// Клиент больше не меняет монеты напрямую: правила Firebase это запрещают.
// Секреты (Vercel): FIREBASE_SERVICE_ACCOUNT, FIREBASE_WEB_API_KEY (публичный, можно не задавать).

const crypto = require('crypto');
const DB = 'https://wolf-messenger-63b95-default-rtdb.firebaseio.com';
const WEB_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyBASq241IVGHuYn8WsU3pynOY2PKGk0JAE';
const ID_RE = /^[-A-Za-z0-9_]{1,128}$/;
const DAY = 86400000;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/identitytoolkit',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key);
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }),
  });
  if (!r.ok) throw new Error('token ' + r.status);
  return (await r.json()).access_token;
}
async function verify(idToken) {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + WEB_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const u = ((await r.json()).users || [])[0];
  return u && u.localId ? u.localId : null;
}

// Итоговая цена: скидка товара (0–100%) до даты окончания; 100% — бесплатно
function effectivePrice(base, pct, until) {
  const b = parseInt(base, 10) || 0;
  let p = Math.min(100, Math.max(0, parseInt(pct, 10) || 0));
  if (until && Date.now() > Number(until)) p = 0;
  return Math.round(b * (1 - p / 100));
}

// Длительность подписки: "30 дней", "1 месяц", "1 год" и т.п.
function durationMs(str) {
  const d = String(str || '').toLowerCase();
  let m;
  if ((m = d.match(/(\d+)\s*(год|года|лет|year)/))) return parseInt(m[1], 10) * 365 * DAY;
  if ((m = d.match(/(\d+)\s*(мес|month)/))) return parseInt(m[1], 10) * 30 * DAY;
  if ((m = d.match(/(\d+)\s*(дн|day)/))) return parseInt(m[1], 10) * DAY;
  return 30 * DAY;
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return res.status(500).json({ error: 'FIREBASE_SERVICE_ACCOUNT не задан' });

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

  // Выдать подарок/подписку/бонусы — общая логика для покупок за волчата и одобрения
  async function grantSubscription(buyerUid, sub, subscriptionKeyNote) {
    const ms = durationMs(sub.duration);
    const pushed = await push('/users/' + buyerUid + '/subscriptions', {
      subscriptionId: sub.id || null, subscriptionName: sub.name || '', image: sub.image || '',
      benefits: sub.benefits || [], duration: sub.duration || '30 дней',
      expiresAt: Date.now() + ms, active: true, purchasedAt: Date.now(),
      currency: subscriptionKeyNote || 'coins',
    });
    const benefits = Array.isArray(sub.benefits) ? sub.benefits : [];
    let bonus = 0;
    for (const b of benefits) {
      const low = String(b).toLowerCase();
      const m = low.match(/(\d+)\s*волчат/);
      if (m) bonus += parseInt(m[1], 10);
      if (low.indexOf('безлимит сторис') !== -1 || low.indexOf('unlimited stories') !== -1) {
        await put('/users/' + buyerUid + '/storyLimit', -1);
        await put('/users/' + buyerUid + '/storyLimitUntil', Date.now() + ms);
      } else if (low.indexOf('больше сторис') !== -1 || low.indexOf('more stories') !== -1) {
        await put('/users/' + buyerUid + '/storyLimit', 10);
        await put('/users/' + buyerUid + '/storyLimitUntil', Date.now() + ms);
      }
      if (low.indexOf('галочк') !== -1 || low.indexOf('badge') !== -1) {
        await put('/users/' + buyerUid + '/badge', { type: 'premium', subtype: 'premium', subscriptionId: pushed.name, assignedAt: Date.now() });
      }
      if (low.indexOf('обводк') !== -1 || low.indexOf('border') !== -1) {
        await put('/users/' + buyerUid + '/border', { type: 'premium', subscriptionId: pushed.name, assignedAt: Date.now() });
      }
    }
    if (bonus > 0) await put('/users/' + buyerUid + '/coins', (await coinsOf(buyerUid)) + bonus);
    return bonus;
  }

  async function deliverGift(toUid, fromUid, fromName, gift, message, currency, price) {
    await push('/users/' + toUid + '/collection', {
      giftId: gift.giftId || gift.id || null, giftName: gift.giftName || gift.name || 'Подарок',
      giftImage: gift.giftImage || gift.image || '', from: fromUid, fromName: fromName || '',
      to: toUid, message: message || '', time: Date.now(), price: price || 0,
      currency: currency, status: 'delivered',
    });
  }

  try {
    // ---- купить подарок за волчата ----
    if (action === 'buyGift') {
      const { giftId, recipientUid, message } = body;
      if (!ID_RE.test(giftId || '') || !ID_RE.test(recipientUid || '')) return res.status(400).json({ error: 'bad request' });
      const gift = await get('/store/gifts/' + giftId);
      if (!gift || !gift.coinPrice) return res.status(404).json({ error: 'подарок не найден' });
      // Как в магазине: если действует акция на этот подарок, она важнее личной скидки
      const sales = (await get('/store/sales')) || {};
      const nowMs = Date.now();
      const sale = Object.values(sales).find(function(x) {
        return x && x.active && Number(x.startTime) <= nowMs && Number(x.endTime) > nowMs &&
          (!Array.isArray(x.giftIds) || x.giftIds.length === 0 || x.giftIds.includes(giftId));
      });
      const price = sale
        ? effectivePrice(gift.coinPrice, sale.discount, null)
        : effectivePrice(gift.coinPrice, gift.discountPercent, gift.discountUntil);
      const bal = await coinsOf(uid);
      if (price > 0 && bal < price) return res.status(402).json({ error: 'Недостаточно волчат' });
      const name = (await get('/users/' + uid + '/username')) || 'Пользователь';
      const newBal = price > 0 ? bal - price : bal;
      if (price > 0) await put('/users/' + uid + '/coins', newBal);
      await deliverGift(recipientUid, uid, name, { giftId, giftName: gift.name, giftImage: gift.image }, String(message || '').slice(0, 200), 'coins', price);
      return res.status(200).json({ ok: true, balance: newBal, giftName: gift.name, price: price });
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

    // ---- подписка за волчата ----
    if (action === 'buySub') {
      const { subId } = body;
      if (!ID_RE.test(subId || '')) return res.status(400).json({ error: 'bad request' });
      const sub = await get('/store/subscriptions/' + subId);
      if (!sub || !sub.coinPrice) return res.status(404).json({ error: 'подписка не найдена' });
      const price = effectivePrice(sub.coinPrice, sub.discountPercent, sub.discountUntil);
      const bal = await coinsOf(uid);
      if (price > 0 && bal < price) return res.status(402).json({ error: 'Недостаточно волчат' });
      if (price > 0) await put('/users/' + uid + '/coins', bal - price);
      const bonus = await grantSubscription(uid, Object.assign({ id: subId }, sub), 'coins');
      return res.status(200).json({ ok: true, bonus, price: price, balance: (await coinsOf(uid)) });
    }

    // ---- ADMIN: одобрение или отклонение покупки за реальные деньги ----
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

    // ---- ADMIN: публикации «на проверке» (видны друзьям автора до решения) ----
    if (action === 'approvePending' || action === 'markAiPending' || action === 'removePending') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { postId, reason } = body;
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
      const media = Array.isArray(p.media) ? p.media.slice(0, 10) : [];
      const pub = {
        authorUid: p.authorUid, authorName: p.authorName || '', title: String(p.title || '').slice(0, 100), url: p.url || (media[0] && media[0].url) || '',
        publicId: p.publicId || null, kind: p.kind || 'image', media,
        description: String(p.description || '').slice(0, 300),
        hashtags: Array.isArray(p.hashtags) ? p.hashtags.slice(0, 10) : [],
        visibility: ['all', 'followers', 'me'].includes(p.visibility) ? p.visibility : 'all',
        aiMark: action === 'markAiPending' ? true : !!p.aiMark,
        commentsOff: !!p.commentsOff, likesHidden: !!p.likesHidden,
        tags: Array.isArray(p.tags) ? p.tags : [], time: p.time || Date.now(),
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

    // ---- ADMIN: очередь ручной проверки публикаций Шортс ----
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
      const media = Array.isArray(r.media) ? r.media.slice(0, 10) : [];
      if (!media.length || !media[0].url) return res.status(400).json({ error: 'в заявке нет файлов' });
      const post = {
        authorUid: r.authorUid, authorName: r.authorName || '', title: String(r.title || '').slice(0, 100),
        url: media[0].url, publicId: media[0].publicId || null, kind: media[0].kind || 'image',
        media, description: String(r.description || '').slice(0, 300),
        hashtags: Array.isArray(r.hashtags) ? r.hashtags.slice(0, 10) : [],
        visibility: ['all', 'followers', 'me'].includes(r.visibility) ? r.visibility : 'all',
        aiMark: !!r.aiMark, commentsOff: !!r.commentsOff, likesHidden: !!r.likesHidden,
        time: Date.now(), reviewed: true, reviewedBy: uid
      };
      const path = post.visibility === 'followers' ? '/shortsFollowers/' + post.authorUid
                 : (post.visibility === 'me' ? '/shortsPrivate/' + post.authorUid : '/shorts');
      await push(path, post);
      await put('/reviewQueue/' + reviewId + '/status', 'approved');
      await put('/reviewQueue/' + reviewId + '/approvedBy', uid);
      return res.status(200).json({ ok: true, status: 'approved' });
    }

    // ---- ADMIN: сброс пароля пользователя (новый пароль показывается только админу) ----
    if (action === 'resetPassword') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { targetUid } = body;
      if (!ID_RE.test(targetUid || '')) return res.status(400).json({ error: 'bad request' });
      const exists = await get('/users/' + targetUid + '/username');
      if (!exists) return res.status(404).json({ error: 'пользователь не найден' });
      const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const bytes = crypto.randomBytes(12);
      let password = '';
      for (let i = 0; i < 12; i++) password += alphabet[bytes[i] % alphabet.length];
      const tok = await accessToken(sa);
      const r = await fetch('https://identitytoolkit.googleapis.com/v1/projects/' + sa.project_id + '/accounts:update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ localId: targetUid, password: password })
      });
      if (!r.ok) return res.status(502).json({ error: 'не удалось сменить пароль (' + r.status + ')' });
      await push('/adminLogs/passwordResets', { target: targetUid, by: uid, time: Date.now() });
      return res.status(200).json({ ok: true, password: password });
    }

    // ---- ADMIN: скидка на подарок или подписку (0–100%, 100% = бесплатно) ----
    if (action === 'setDiscount') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { kind, id, percent, until } = body;
      if (!['gifts', 'subscriptions'].includes(kind) || !ID_RE.test(id || '')) return res.status(400).json({ error: 'bad request' });
      const pct = parseInt(percent, 10);
      if (!(pct >= 0 && pct <= 100)) return res.status(400).json({ error: 'Скидка: от 0 до 100%' });
      const item = await get('/store/' + kind + '/' + id);
      if (!item) return res.status(404).json({ error: 'товар не найден' });
      const untilMs = until ? Number(until) : null;
      if (untilMs && !(untilMs > Date.now())) return res.status(400).json({ error: 'Дата окончания должна быть в будущем' });
      await put('/store/' + kind + '/' + id + '/discountPercent', pct);
      await put('/store/' + kind + '/' + id + '/discountUntil', untilMs);
      await push('/adminLogs/discounts', { kind, id, percent: pct, until: untilMs, by: uid, time: Date.now() });
      return res.status(200).json({ ok: true, percent: pct, price: effectivePrice(item.coinPrice, pct, untilMs) });
    }

    // ---- ADMIN: смена своего пароля входа в админ-панель (хранится в виде хеша) ----
    if (action === 'setAdminPassword') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { newPassword } = body;
      if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 100) return res.status(400).json({ error: 'Пароль: от 8 до 100 символов' });
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await new Promise(function(resolve, reject) {
        crypto.pbkdf2(newPassword, salt, 210000, 32, 'sha256', function(e, k) { e ? reject(e) : resolve(k.toString('hex')); });
      });
      await put('/admins/' + uid + '/passHash', hash);
      await put('/admins/' + uid + '/passSalt', salt);
      await put('/admins/' + uid + '/password', null);
      await push('/adminLogs/passwordChanges', { by: uid, time: Date.now() });
      return res.status(200).json({ ok: true });
    }

    // ---- ADMIN: источник картинок для ИИ-стикеров (переключатель в ИИ-чате) ----
    if (action === 'setAiImageProvider') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { provider } = body;
      if (!['wikimedia', 'pollinations'].includes(provider)) return res.status(400).json({ error: 'bad provider' });
      await put('/settings/aiImageProvider', provider);
      return res.status(200).json({ ok: true, provider });
    }

    // ---- ADMIN: скрыть или показать аккаунт (админ может скрыть себя или другого админа) ----
    if (action === 'setHidden') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { targetUid, hidden } = body;
      if (!ID_RE.test(targetUid || '') || typeof hidden !== 'boolean') return res.status(400).json({ error: 'bad request' });
      const targetIsAdmin = await isAdmin(targetUid);
      if (targetUid !== uid && !targetIsAdmin) return res.status(403).json({ error: 'скрывать можно себя или других админов' });
      await put('/users/' + targetUid + '/hidden', hidden);
      await push('/adminLogs/hidden', { target: targetUid, hidden, by: uid, time: Date.now() });
      return res.status(200).json({ ok: true, hidden });
    }

    // ---- ADMIN: мут аккаунта (нельзя публиковать в Шортс) ----
    if (action === 'setMute') {
      if (!(await isAdmin(uid))) return res.status(403).json({ error: 'только админ' });
      const { targetUid, muted } = body;
      if (!ID_RE.test(targetUid || '') || typeof muted !== 'boolean') return res.status(400).json({ error: 'bad request' });
      await put('/users/' + targetUid + '/muted', muted);
      await push('/adminLogs/mute', { target: targetUid, muted, by: uid, time: Date.now() });
      return res.status(200).json({ ok: true, muted });
    }

    // ---- ADMIN: выдать волчата ----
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
