/* Wolf Messenger — связанные аккаунты (клиент).
 * Долгое нажатие на свою аватарку (#myAvatar) открывает окно связывания.
 * Все действия идут через сервер (/api/linked), пароль спрашивается при каждом открытии окна
 * и хранится только в памяти, пока окно открыто. */
(function () {
  'use strict';

  var ACTION_NAMES = { sendMessage: 'Писать сообщения', readChats: 'Видеть список чатов', readMessages: 'Читать сообщения', fullLogin: 'Полный вход (30 мин)' };
  var MAX = 5;
  var session = { password: '', data: null, pending: null };

  var CSS = '' +
    '@keyframes wlFade{from{opacity:0}to{opacity:1}}' +
    '@keyframes wlIn{from{opacity:0;transform:translateY(24px) scale(.92)}to{opacity:1;transform:none}}' +
    '@keyframes wlOut{to{opacity:0;transform:translateY(16px) scale(.94)}}' +
    '@keyframes wlRow{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}' +
    '@keyframes wlPulse{0%{box-shadow:0 0 0 0 rgba(46,204,113,.7)}70%{box-shadow:0 0 0 14px rgba(46,204,113,0)}100%{box-shadow:0 0 0 0 rgba(46,204,113,0)}}' +
    '.wl-ov{position:fixed;inset:0;z-index:99500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;animation:wlFade .25s ease-out both;}' +
    '.wl-ov.out{animation:wlFade .2s ease-in reverse both;}' +
    '.wl-panel{background:var(--bg-card);color:var(--text);border-radius:22px;width:100%;max-width:440px;max-height:88vh;overflow-y:auto;padding:18px;box-shadow:0 14px 50px rgba(0,0,0,.6);animation:wlIn .35s cubic-bezier(.2,.8,.2,1) both;}' +
    '.wl-panel.out{animation:wlOut .22s ease-in both;}' +
    '.wl-row{background:var(--bg-element);border-radius:14px;padding:12px;margin-bottom:10px;animation:wlRow .3s ease-out both;}' +
    '.wl-row.new{animation:wlPulse 1.2s ease-out 2;}' +
    '.wl-btn{border:none;border-radius:60px;padding:8px 14px;color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:transform .12s;}' +
    '.wl-btn:active{transform:scale(.94);}' +
    '.wl-btn.ok{background:#2ecc71}.wl-btn.no{background:#e74c3c}.wl-btn.acc{background:var(--accent)}.wl-btn.gray{background:var(--bg-card);color:var(--text)}' +
    '.wl-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:60px;font-size:12px;margin:3px 4px 3px 0;cursor:pointer;background:var(--bg-card);border:1px solid var(--border);color:var(--text);transition:all .2s;}' +
    '.wl-chip.on{background:#2ecc71;border-color:#2ecc71;color:#fff;}' +
    '.wl-in{width:100%;box-sizing:border-box;padding:10px;border-radius:12px;border:1px solid var(--border);background:var(--bg-element);color:var(--text);font-size:14px;margin-top:6px;}' +
    '.wl-msg{font-size:12px;margin-top:8px;min-height:16px;}' +
    '.wl-orb{position:absolute;left:50%;top:50%;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:700;color:#fff;background:linear-gradient(135deg,#9b59b6,#2ecc71);box-shadow:0 0 18px rgba(155,89,182,.6);}' +
    '.wl-orb-a{animation:wlOrbA 1.6s ease-in-out forwards;}' +
    '.wl-orb-b{animation:wlOrbB 1.6s ease-in-out forwards;}' +
    '@keyframes wlOrbA{0%{transform:translate(-80px,0) rotate(0)}50%{transform:translate(0,-34px) rotate(180deg) scale(1.1)}100%{transform:translate(0,0) rotate(360deg) scale(.5);opacity:0}}' +
    '@keyframes wlOrbB{0%{transform:translate(80px,0)}50%{transform:translate(0,34px) rotate(-180deg) scale(1.1)}100%{transform:translate(0,0) scale(1.4);opacity:0}}' +
    '.wl-core{position:absolute;left:50%;top:50%;width:0;height:0;border-radius:50%;border:3px solid #2ecc71;animation:wlCore 1.6s ease-out forwards;}' +
    '@keyframes wlCore{0%,70%{width:0;height:0;margin:0;opacity:0}85%{width:150px;height:150px;margin:-75px 0 0 -75px;opacity:.8}100%{width:220px;height:220px;margin:-110px 0 0 -110px;opacity:0}}';

  function injectCss() {
    if (document.getElementById('wlCss')) return;
    var s = document.createElement('style');
    s.id = 'wlCss';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- сеть ----------
  function api(body) {
    var user = firebase.auth().currentUser;
    if (!user) return Promise.resolve({ ok: false, d: { error: 'Войдите в аккаунт' } });
    return user.getIdToken().then(function (tok) {
      return fetch('/api/linked', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify(body)
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
      });
    }).catch(function () { return { ok: false, d: { error: 'Нет связи с сервером' } }; });
  }

  // ---------- окно ----------
  function overlay() {
    var ov = document.getElementById('wlOv');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'wlOv';
      ov.className = 'wl-ov';
      ov.innerHTML = '<div class="wl-panel" id="wlPanel"></div>';
      ov.addEventListener('click', function (e) { if (e.target === ov) closeModal(); });
      document.body.appendChild(ov);
    }
    return ov;
  }

  function panel() { return document.getElementById('wlPanel'); }

  function openModal() {
    injectCss();
    session.password = '';
    session.data = null;
    overlay().classList.remove('out');
    renderPassword('');
  }

  function closeModal() {
    session.password = '';
    session.data = null;
    var ov = document.getElementById('wlOv');
    if (!ov) return;
    var p = panel();
    if (p) p.classList.add('out');
    ov.classList.add('out');
    setTimeout(function () { ov.remove(); }, 230);
  }

  function header(title) {
    return '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">' +
      '<b style="font-size:17px;">🔗 ' + esc(title) + '</b>' +
      '<button class="wl-btn gray" id="wlClose" style="padding:4px 10px;">✕</button></div>';
  }

  function bindClose() {
    var c = document.getElementById('wlClose');
    if (c) c.onclick = closeModal;
  }

  function msg(text, ok) {
    var m = document.getElementById('wlMsg');
    if (m) { m.style.color = ok ? '#2ecc71' : '#ff6b6b'; m.textContent = text; }
  }

  // ---------- шаг 1: пароль ----------
  function renderPassword(error) {
    panel().innerHTML = header('Связывание аккаунтов') +
      '<div style="font-size:13px;color:var(--text-secondary);">Чтобы открыть настройки связанных аккаунтов, введите пароль от своего аккаунта. Пароль спрашивается при каждом открытии окна.</div>' +
      '<input type="password" id="wlPw" class="wl-in" placeholder="Пароль">' +
      '<div style="margin-top:10px;text-align:right;"><button class="wl-btn acc" id="wlEnter">Войти</button></div>' +
      '<div class="wl-msg" id="wlMsg" style="color:#ff6b6b;">' + esc(error) + '</div>';
    bindClose();
    var pw = document.getElementById('wlPw');
    pw.focus();
    var go = function () {
      var v = pw.value;
      if (!v) return msg('Введите пароль', false);
      msg('⏳ Проверяем...', true);
      api({ action: 'checkPassword', password: v }).then(function (r) {
        if (!r.ok) return renderPassword(r.d.error || 'Неверный пароль');
        session.password = v;
        loadMain();
      });
    };
    document.getElementById('wlEnter').onclick = go;
    pw.onkeydown = function (e) { if (e.key === 'Enter') go(); };
  }

  // ---------- шаг 2: список и настройки ----------
  function loadMain() {
    panel().innerHTML = header('Связанные аккаунты') + '<div style="text-align:center;padding:20px;color:var(--text-secondary);">⏳ Загрузка...</div>';
    bindClose();
    api({ action: 'listLinks' }).then(function (r) {
      if (!r.ok) return renderPassword(r.d.error || 'Ошибка');
      session.data = r.d;
      renderMain();
    });
  }

  function renderMain() {
    var d = session.data;
    var links = d.links || [];
    var incoming = links.filter(function (l) { return l.status === 'pending' && !l.iRequested; });
    var outgoing = links.filter(function (l) { return l.status === 'pending' && l.iRequested; });
    var active = links.filter(function (l) { return l.status === 'active'; });
    var linkedCount = links.length;

    var html = header('Связанные аккаунты') +
      '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">Связано: ' + linkedCount + ' из ' + MAX + '</div>';

    if (incoming.length) {
      html += '<div style="font-weight:700;margin:8px 0 4px;">Запросы вам</div>';
      incoming.forEach(function (l) {
        html += '<div class="wl-row"><b>' + esc(l.otherName) + '</b> хочет связать аккаунты' +
          '<div style="margin-top:8px;display:flex;gap:6px;">' +
          '<button class="wl-btn ok" data-act="accept" data-id="' + esc(l.id) + '">Принять</button>' +
          '<button class="wl-btn no" data-act="reject" data-id="' + esc(l.id) + '">Отклонить</button></div></div>';
      });
    }
    if (outgoing.length) {
      html += '<div style="font-weight:700;margin:8px 0 4px;">Ждём ответа</div>';
      outgoing.forEach(function (l) {
        html += '<div class="wl-row"><b>' + esc(l.otherName) + '</b>' +
          '<div style="margin-top:8px;"><button class="wl-btn gray" data-act="cancel" data-id="' + esc(l.id) + '">Отменить запрос</button></div></div>';
      });
    }

    html += '<div style="font-weight:700;margin:8px 0 4px;">Связанные аккаунты</div>';
    if (!active.length) html += '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">Пока никого.</div>';
    active.forEach(function (l, idx) {
      var mineChips = Object.keys(ACTION_NAMES).map(function (k) {
        var on = !!(l.grantsMine && l.grantsMine[k]);
        return '<span class="wl-chip' + (on ? ' on' : '') + '" data-toggle="' + k + '" data-id="' + esc(l.id) + '">' + (on ? '✓ ' : '') + ACTION_NAMES[k] + '</span>';
      }).join('');
      var theirChips = Object.keys(ACTION_NAMES).map(function (k) {
        var on = !!(l.grantsTheirs && l.grantsTheirs[k]);
        return '<span class="wl-chip' + (on ? ' on' : '') + '" style="cursor:default;">' + (on ? '✓ ' : '') + ACTION_NAMES[k] + '</span>';
      }).join('');
      html += '<div class="wl-row" style="animation-delay:' + (idx * 80) + 'ms" data-row="' + esc(l.id) + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><b>' + esc(l.otherName) + '</b>' +
        '<button class="wl-btn no" data-act="unlink" data-id="' + esc(l.id) + '" style="padding:4px 10px;">Отвязать</button></div>' +
        '<div style="font-size:12px;color:var(--text-secondary);margin-top:8px;">Что ' + esc(l.otherName) + ' может делать от моего имени (нажмите, чтобы изменить):</div>' +
        '<div>' + mineChips + '</div>' +
        '<div style="font-size:12px;color:var(--text-secondary);margin-top:8px;">Что я могу делать от его имени (меняет он):</div>' +
        '<div>' + theirChips + '</div>' +
        '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">' +
        (l.grantsTheirs && l.grantsTheirs.fullLogin ? '<button class="wl-btn ok" data-act="fullLogin" data-id="' + esc(l.id) + '" data-name="' + esc(l.otherName) + '">🔐 Войти полностью</button>' : '') +
        (l.grantsTheirs && (l.grantsTheirs.sendMessage || l.grantsTheirs.readChats) ? '<button class="wl-btn acc" data-act="enter" data-id="' + esc(l.id) + '" data-name="' + esc(l.otherName) + '">⚡ Перейти</button>' : '') +
        (l.grantsTheirs && l.grantsTheirs.sendMessage ? '<button class="wl-btn acc" data-act="write" data-id="' + esc(l.id) + '" data-name="' + esc(l.otherName) + '">✉️ Написать от его имени</button>' : '') +
        (l.grantsTheirs && l.grantsTheirs.readChats ? '<button class="wl-btn gray" data-act="chats" data-id="' + esc(l.id) + '" data-name="' + esc(l.otherName) + '">👁 Его чаты</button>' : '') +
        '</div></div>';
    });

    html += '<div style="margin-top:12px;">' +
      (linkedCount < MAX ? '<button class="wl-btn acc" data-act="add">+ Связать с другом</button>' : '<div style="font-size:12px;color:var(--text-secondary);">Достигнут лимит ' + MAX + ' связей.</div>') +
      '</div><div class="wl-msg" id="wlMsg"></div>';

    panel().innerHTML = html;
    bindClose();
    bindMain();
  }

  function bindMain() {
    panel().querySelectorAll('[data-act]').forEach(function (b) {
      b.onclick = function () {
        var act = b.getAttribute('data-act');
        var id = b.getAttribute('data-id');
        if (act === 'add') return openFriendPicker();
        if (act === 'enter') return enterAccount(id, b.getAttribute('data-name'));
        if (act === 'fullLogin') return startFullLogin(id, b.getAttribute('data-name'));
        if (act === 'write') return openWrite(id, b.getAttribute('data-name'));
        if (act === 'chats') return openChats(id, b.getAttribute('data-name'));
        if (act === 'accept' || act === 'reject' || act === 'cancel' || act === 'unlink') {
          msg('⏳ ...', true);
          var body = { action: act, linkId: id, password: session.password };
          return api(body).then(function (r) {
            if (!r.ok) return msg('❌ ' + (r.d.error || 'Ошибка'), false);
            if (act === 'accept') { session.pendingNew = id; }
            reload();
          });
        }
      };
    });
    panel().querySelectorAll('[data-toggle]').forEach(function (chip) {
      chip.onclick = function () {
        var id = chip.getAttribute('data-id');
        var key = chip.getAttribute('data-toggle');
        var link = session.data.links.find(function (l) { return l.id === id; });
        var on = !!(link && link.grantsMine && link.grantsMine[key]);
        var grants = {}; grants[key] = !on;
        msg('⏳ Сохраняем...', true);
        api({ action: 'setGrants', linkId: id, password: session.password, grants: grants }).then(function (r) {
          if (!r.ok) return msg('❌ ' + (r.d.error || 'Ошибка'), false);
          msg('✅ Сохранено', true);
          reload();
        });
      };
    });
    if (session.pendingNew) {
      var row = panel().querySelector('[data-row="' + session.pendingNew + '"]');
      if (row) row.classList.add('new');
      session.pendingNew = null;
    }
  }

  function reload() {
    api({ action: 'listLinks' }).then(function (r) {
      if (!r.ok) return msg('❌ ' + (r.d.error || 'Ошибка'), false);
      session.data = r.d;
      renderMain();
    });
  }

  // ---------- выбор друга из чатов ----------
  function openFriendPicker() {
    var me = firebase.auth().currentUser && firebase.auth().currentUser.uid;
    panel().innerHTML = header('Выберите друга') + '<div style="text-align:center;padding:20px;color:var(--text-secondary);">⏳ Загрузка чатов...</div>';
    bindClose();
    var linked = {};
    (session.data.links || []).forEach(function (l) { linked[l.otherName] = true; });
    firebase.database().ref('chats').once('value').then(function (snap) {
      var partners = [];
      snap.forEach(function (c) {
        var v = c.val() || {};
        if (v.type === 'group' || !v.participants || !v.participants[me]) return;
        Object.keys(v.participants).forEach(function (p) { if (p !== me && p !== 'ai_assistant' && partners.indexOf(p) < 0) partners.push(p); });
      });
      return Promise.all(partners.map(function (uid) {
        return firebase.database().ref('users/' + uid).once('value').then(function (s) {
          var v = s.val();
          return v ? { uid: uid, name: v.username || 'Пользователь' } : null;
        });
      }));
    }).then(function (list) {
      var rows = (list || []).filter(function (p) { return p && !linked[p.name]; });
      var html = header('Выберите друга') +
        '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">Друг получит запрос и должен подтвердить связь своим паролем.</div>';
      if (!rows.length) html += '<div style="text-align:center;color:var(--text-secondary);padding:20px;">Нет друзей из ваших чатов</div>';
      rows.forEach(function (p, i) {
        html += '<div class="wl-row" style="animation-delay:' + (i * 60) + 'ms;display:flex;justify-content:space-between;align-items:center;">' +
          '<b>' + esc(p.name) + '</b><button class="wl-btn acc" data-pick="' + esc(p.uid) + '">Связать</button></div>';
      });
      html += '<div style="margin-top:8px;"><button class="wl-btn gray" id="wlBack">← Назад</button></div><div class="wl-msg" id="wlMsg"></div>';
      panel().innerHTML = html;
      bindClose();
      document.getElementById('wlBack').onclick = function () { renderMain(); };
      panel().querySelectorAll('[data-pick]').forEach(function (b) {
        b.onclick = function () {
          msg('⏳ Отправляем запрос...', true);
          api({ action: 'request', target: b.getAttribute('data-pick'), password: session.password }).then(function (r) {
            if (!r.ok) return msg('❌ ' + (r.d.error || 'Ошибка'), false);
            msg('✅ Запрос отправлен', true);
            setTimeout(loadMain, 700);
          });
        };
      });
    }).catch(function () { msg('❌ Не удалось загрузить чаты', false); });
  }

  // ---------- действие от имени друга ----------
  function openWrite(linkId, name) {
    panel().innerHTML = header('Написать от имени: ' + name) +
      '<div style="font-size:13px;color:var(--text-secondary);">Сообщение уйдёт от аккаунта «' + esc(name) + '», он получит уведомление.</div>' +
      '<div id="wlBody" style="margin-top:8px;text-align:center;color:var(--text-secondary);">⏳ Загрузка чатов...</div>' +
      '<div style="margin-top:8px;"><button class="wl-btn gray" id="wlBack">← Назад</button></div><div class="wl-msg" id="wlMsg"></div>';
    bindClose();
    document.getElementById('wlBack').onclick = loadMain;
    api({ action: 'act', linkId: linkId, kind: 'readChats', chatId: '' }).then(function (r) {
      var body = document.getElementById('wlBody');
      if (!body) return;
      if (!r.ok) { body.textContent = '❌ ' + (r.d.error || 'Нет доступа'); return; }
      var chats = r.d.chats || [];
      if (!chats.length) { body.textContent = 'У него нет чатов'; return; }
      body.innerHTML = '<select id="wlChat" class="wl-in">' + chats.map(function (c) {
        return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>';
      }).join('') + '</select>' +
        '<textarea id="wlText" class="wl-in" rows="3" placeholder="Текст сообщения"></textarea>' +
        '<div style="margin-top:8px;text-align:right;"><button class="wl-btn acc" id="wlSend">Отправить</button></div>';
      document.getElementById('wlSend').onclick = function () {
        var text = document.getElementById('wlText').value.trim();
        if (!text) return msg('Введите текст', false);
        msg('⏳ Отправляем...', true);
        api({ action: 'act', linkId: linkId, kind: 'sendMessage', chatId: document.getElementById('wlChat').value, text: text }).then(function (res) {
          if (!res.ok) return msg('❌ ' + (res.d.error || 'Ошибка'), false);
          msg('✅ Отправлено от имени ' + name, true);
          document.getElementById('wlText').value = '';
        });
      };
    });
  }

  // ---------- список чатов друга ----------
  function openChats(linkId, name) {
    panel().innerHTML = header('Чаты: ' + name) + '<div id="wlBody" style="text-align:center;padding:20px;color:var(--text-secondary);">⏳ Загрузка...</div>' +
      '<div style="margin-top:8px;"><button class="wl-btn gray" id="wlBack">← Назад</button></div>';
    bindClose();
    document.getElementById('wlBack').onclick = loadMain;
    api({ action: 'act', linkId: linkId, kind: 'readChats', chatId: '' }).then(function (r) {
      var body = document.getElementById('wlBody');
      if (!body) return;
      if (!r.ok) { body.textContent = '❌ ' + (r.d.error || 'Нет доступа'); return; }
      var chats = r.d.chats || [];
      body.style.textAlign = 'left';
      body.innerHTML = chats.length ? chats.map(function (c, i) {
        return '<div class="wl-row" style="animation-delay:' + (i * 60) + 'ms">' + esc(c.name) +
          ' <span style="font-size:11px;color:var(--text-secondary);">' + (c.type === 'group' ? 'группа' : 'личный') + '</span></div>';
      }).join('') : 'Чатов нет';
    });
  }

  // ---------- переход в аккаунт друга (с анимацией) ----------
  // Экран аккаунта друга: его чаты и сообщения, отправка от его имени.
  // Пароль не спрашивается: всё ограничено разрешениями, которые друг выбрал сам. Сервер проверяет каждое действие.
  function enterAccount(linkId, name) {
    injectCss();
    var letter = esc(String(name || '?').charAt(0).toUpperCase());
    panel().innerHTML = header('Переход') +
      '<div style="position:relative;height:200px;margin:8px 0;overflow:hidden;">' +
        '<div class="wl-orb wl-orb-a">🐺</div>' +
        '<div class="wl-orb wl-orb-b">' + letter + '</div>' +
        '<div class="wl-core"></div>' +
      '</div>' +
      '<div style="text-align:center;font-size:13px;color:var(--text-secondary);">Переходим в аккаунт «' + esc(name) + '»…</div>';
    bindClose();
    setTimeout(function () { renderAccount(linkId, name); }, 1700);
  }

  function linkOf(linkId) {
    return ((session.data && session.data.links) || []).find(function (l) { return l.id === linkId; }) || {};
  }

  function renderAccount(linkId, name) {
    var link = linkOf(linkId);
    var can = link.grantsTheirs || {};
    panel().innerHTML = header('Аккаунт: ' + name) +
      '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">Вы в аккаунте друга. Действия только по его разрешениям.</div>' +
      '<div id="wlBody" style="color:var(--text-secondary);text-align:center;padding:12px;">⏳ Загрузка чатов...</div>' +
      '<div style="margin-top:10px;"><button class="wl-btn gray" id="wlBack">← Вернуться в свой аккаунт</button></div>' +
      '<div class="wl-msg" id="wlMsg"></div>';
    bindClose();
    document.getElementById('wlBack').onclick = loadMain;
    if (!can.readChats) {
      document.getElementById('wlBody').textContent = 'Друг не разрешил видеть список чатов';
      return;
    }
    api({ action: 'act', linkId: linkId, kind: 'readChats', chatId: '' }).then(function (r) {
      var body = document.getElementById('wlBody');
      if (!body) return;
      if (!r.ok) { body.textContent = '❌ ' + (r.d.error || 'Нет доступа'); return; }
      var chats = r.d.chats || [];
      if (!chats.length) { body.textContent = 'Чатов нет'; return; }
      body.style.textAlign = 'left';
      body.innerHTML = chats.map(function (c, i) {
        return '<div class="wl-row wl-chat" style="animation-delay:' + (i * 50) + 'ms;cursor:pointer;" data-chat="' + esc(c.id) + '" data-name="' + esc(c.name) + '">' +
          '<b>' + esc(c.name) + '</b> <span style="font-size:11px;color:var(--text-secondary);">' + (c.type === 'group' ? 'группа' : 'личный') + '</span></div>';
      }).join('');
      body.querySelectorAll('.wl-chat').forEach(function (el) {
        el.onclick = function () { openAccountChat(linkId, name, el.getAttribute('data-chat'), el.getAttribute('data-name')); };
      });
    });
  }

  var KIND_LABEL = { image: '📷 Фото', video: '🎬 Видео', voice: '🎤 Голосовое', circle: '⭕ Кружок', sticker: '🎨 Стикер' };

  function openAccountChat(linkId, name, chatId, chatName) {
    var link = linkOf(linkId);
    var can = link.grantsTheirs || {};
    var me = link.other;
    panel().innerHTML = header(chatName) +
      '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">От имени: ' + esc(name) + '</div>' +
      '<div id="wlMsgs" style="max-height:48vh;overflow-y:auto;padding:4px;">⏳ Загрузка...</div>' +
      (can.sendMessage
        ? '<textarea id="wlText" class="wl-in" rows="2" placeholder="Сообщение от его имени"></textarea>' +
          '<div style="margin-top:6px;text-align:right;"><button class="wl-btn acc" id="wlSend">Отправить</button></div>'
        : '<div style="font-size:12px;color:var(--text-secondary);">Отправка сообщений не разрешена</div>') +
      '<div style="margin-top:8px;display:flex;gap:6px;"><button class="wl-btn gray" id="wlBackChats">← Чаты</button>' +
      '<button class="wl-btn gray" id="wlRefresh">⟳ Обновить</button></div>' +
      '<div class="wl-msg" id="wlMsg"></div>';
    bindClose();
    document.getElementById('wlBackChats').onclick = function () { renderAccount(linkId, name); };
    document.getElementById('wlRefresh').onclick = function () { loadMessages(); };

    function loadMessages() {
      api({ action: 'act', linkId: linkId, kind: 'readMessages', chatId: chatId }).then(function (r) {
        var box = document.getElementById('wlMsgs');
        if (!box) return;
        if (!r.ok) { box.textContent = '❌ ' + (r.d.error || 'Нет доступа'); return; }
        var list = r.d.messages || [];
        if (!list.length) { box.textContent = 'Сообщений пока нет'; return; }
        box.innerHTML = list.map(function (m) {
          var mine = m.senderId === me;
          var text = m.text ? esc(m.text) : esc(KIND_LABEL[m.kind] || '📎 Медиа');
          return '<div style="display:flex;justify-content:' + (mine ? 'flex-end' : 'flex-start') + ';margin:4px 0;">' +
            '<div style="max-width:78%;padding:8px 12px;border-radius:14px;font-size:14px;background:' + (mine ? 'var(--accent)' : 'var(--bg-element)') + ';color:' + (mine ? '#fff' : 'var(--text)') + ';">' +
            (mine ? '' : '<div style="font-size:11px;opacity:.7;">' + esc(m.senderName) + '</div>') +
            text + '</div></div>';
        }).join('');
        box.scrollTop = box.scrollHeight;
      });
    }
    loadMessages();

    var send = document.getElementById('wlSend');
    if (send) send.onclick = function () {
      var text = document.getElementById('wlText').value.trim();
      if (!text) return msg('Введите текст', false);
      msg('⏳ Отправляем...', true);
      api({ action: 'act', linkId: linkId, kind: 'sendMessage', chatId: chatId, text: text }).then(function (res) {
        if (!res.ok) return msg('❌ ' + (res.d.error || 'Ошибка'), false);
        document.getElementById('wlText').value = '';
        msg('✅ Отправлено', true);
        loadMessages();
      });
    };
  }

  // ---------- полный вход в аккаунт друга (сессия 30 минут) ----------
  // Пароль не спрашивается: вход выдаёт сервер по разрешению fullLogin, которое друг выбрал заранее.
  // Администраторов сервер не пускает. Сессия закрывается сама через 30 минут или кнопкой «Вернуться».
  var SESS_KEY = 'wolfLinkSession';
  var returning = false;

  function getSess() {
    try { return JSON.parse(localStorage.getItem(SESS_KEY) || 'null'); } catch (e) { return null; }
  }

  function sessPost(body) {
    return fetch('/api/linked', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); });
  }

  function startFullLogin(linkId, name) {
    panel().innerHTML = header('Войти в аккаунт') +
      '<div style="font-size:14px;line-height:1.5;">Вы войдёте в аккаунт «' + esc(name) + '» на 30 минут.<br>' +
      'Пароль не нужен. Друг получит уведомление. Сессия закроется сама, или вы вернётесь раньше кнопкой «Вернуться».</div>' +
      '<div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">' +
        '<button class="wl-btn gray" id="wlNo">Отмена</button>' +
        '<button class="wl-btn ok" id="wlYes">Войти на 30 мин</button></div>' +
      '<div class="wl-msg" id="wlMsg"></div>';
    bindClose();
    document.getElementById('wlNo').onclick = loadMain;
    document.getElementById('wlYes').onclick = function () {
      msg('⏳ Входим...', true);
      api({ action: 'startFullLogin', linkId: linkId }).then(function (r) {
        if (!r.ok) return msg('❌ ' + (r.d.error || 'Ошибка'), false);
        // Сохраняем билет возврата до смены входа: без него не вернуться в свой аккаунт
        localStorage.setItem(SESS_KEY, JSON.stringify({
          sessionId: r.d.sessionId, ticket: r.d.ticket, expiresAt: r.d.expiresAt, targetName: r.d.targetName
        }));
        return firebase.auth().signInWithCustomToken(r.d.token).then(function () { location.reload(); });
      }).catch(function (e) {
        localStorage.removeItem(SESS_KEY);
        msg('❌ Не удалось войти: ' + ((e && e.message) || ''), false);
      });
    };
  }

  // Баннер сессии: виден сверху на всех экранах, пока вы в аккаунте друга
  function sessionBanner() {
    var s = getSess();
    if (!s || document.getElementById('wlSessBar')) return;
    var bar = document.createElement('div');
    bar.id = 'wlSessBar';
    bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99800;background:#7d3c98;color:#fff;padding:8px 12px;padding-top:calc(8px + env(safe-area-inset-top,0px));display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;box-shadow:0 2px 10px rgba(0,0,0,.4);';
    bar.innerHTML = '<span id="wlSessText">🔐 Вы в аккаунте «' + esc(s.targetName) + '»</span>' +
      '<button id="wlSessBack" style="border:none;border-radius:60px;padding:6px 12px;background:#fff;color:#7d3c98;font-weight:700;">Вернуться</button>';
    document.body.appendChild(bar);
    document.getElementById('wlSessBack').onclick = function () { returnHome(); };

    function tick() {
      var left = Math.max(0, s.expiresAt - Date.now());
      var m = Math.floor(left / 60000), sec = Math.floor((left % 60000) / 1000);
      var el = document.getElementById('wlSessText');
      if (el) el.textContent = '🔐 «' + s.targetName + '» · ' + m + ':' + (sec < 10 ? '0' : '') + sec;
      if (left <= 0) returnHome('Время сессии вышло');
    }
    tick();
    setInterval(tick, 1000);
    // Раз в минуту спрашиваем сервер: друг мог завершить сессию
    setInterval(function () {
      sessPost({ action: 'checkSession', sessionId: s.sessionId, ticket: s.ticket }).then(function (r) {
        if (r.ok && r.d && r.d.active === false) returnHome('Сессию завершил друг');
      }).catch(function () {});
    }, 60000);
  }

  function returnHome(reason) {
    var s = getSess();
    if (!s || returning) return;
    returning = true;
    var el = document.getElementById('wlSessText');
    if (el) el.textContent = '⏳ Возвращаем в ваш аккаунт…';
    sessPost({ action: 'endSession', sessionId: s.sessionId, ticket: s.ticket }).then(function (r) {
      if (!r.ok || !r.d.token) throw new Error((r.d && r.d.error) || 'не удалось вернуть вход');
      localStorage.removeItem(SESS_KEY);
      return firebase.auth().signInWithCustomToken(r.d.token).then(function () { location.reload(); });
    }).catch(function (e) {
      returning = false;
      if (el) el.textContent = '❌ ' + ((e && e.message) || 'Ошибка возврата') + ' — нажмите «Вернуться» ещё раз';
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sessionBanner);
  else sessionBanner();

  // ---------- долгое нажатие на свою аватарку ----------
  // Зона — вся аватарка в верхней панели (.user-info): и кружок #myAvatar, и картинка внутри.
  // Обработчики на уровне документа, поэтому работают, даже если картинку пересоздали.
  var pressTimer = null, longDone = false, sx = 0, sy = 0, bound = false;
  function isAvatar(el) {
    return !!(el && el.closest && el.closest('.user-info') && (el.closest('#myAvatar') || el.tagName === 'IMG'));
  }
  function bindAvatar() {
    if (bound) return;
    bound = true;
    document.addEventListener('pointerdown', function (e) {
      if (!isAvatar(e.target)) return;
      longDone = false; sx = e.clientX; sy = e.clientY;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () { longDone = true; openModal(); }, 600);
    }, true);
    ['pointerup', 'pointercancel'].forEach(function (ev) {
      document.addEventListener(ev, function () { clearTimeout(pressTimer); }, true);
    });
    document.addEventListener('pointermove', function (e) {
      if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) clearTimeout(pressTimer);
    }, true);
    document.addEventListener('click', function (e) {
      if (longDone && isAvatar(e.target)) { e.stopPropagation(); e.preventDefault(); longDone = false; }
    }, true);
    // Системное меню (сохранить изображение, поделиться и т.д.) на аватарке не показываем
    document.addEventListener('contextmenu', function (e) {
      if (isAvatar(e.target)) e.preventDefault();
    }, true);
    document.addEventListener('dragstart', function (e) {
      if (isAvatar(e.target)) e.preventDefault();
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindAvatar);
  else bindAvatar();
})();
