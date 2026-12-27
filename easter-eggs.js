/* Wolf Messenger — пасхалки.
 * Код пасхалок лежит ЗДЕСЬ, в приложении. В базе (settings/easterEggs) хранятся только
 * включение, текст и выбранный эффект из списка EFFECTS. Код из базы не выполняется.
 * Новую пасхалку можно добавить здесь (EGG_DEFAULTS) или из админ-панели (вкладка «Пасхалки»). */
(function () {
  'use strict';

  // Готовые эффекты. Других эффектов нет, код в базе выполнить нельзя.
  var EFFECTS = {
    spin: 'Вращение',
    bounce: 'Прыжки',
    shake: 'Тряска',
    wolves: 'Дождь из волков'
  };

  // Заготовки пасхалок. Работают сразу после выкладки файла.
  var EGG_DEFAULTS = {
    egg67: { title: '67', trigger: '67', effect: 'spin', text: '', enabled: true },
    eggWolf: { title: 'Волк', trigger: 'волк', effect: 'bounce', text: 'Ауууу!', enabled: true },
    egg777: { title: '777', trigger: '777', effect: 'wolves', text: 'Удача!', enabled: true },
    eggShake: { title: 'Землетрясение', trigger: 'shake', effect: 'shake', text: '', enabled: true }
  };

  var eggs = {};
  var lastFire = 0;

  var CSS = '' +
    '@keyframes wolfSpin{to{transform:rotate(360deg)}}' +
    '@keyframes wolfBounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-60px)}}' +
    '@keyframes wolfShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-14px)}75%{transform:translateX(14px)}}' +
    '@keyframes wolfFall{to{transform:translateY(110vh)}}' +
    '.wolf-egg-overlay{position:fixed;inset:0;z-index:2147483000;pointer-events:none;overflow:hidden;}' +
    '.wolf-egg-center{position:absolute;left:50%;top:40%;width:0;height:0;}' +
    '.wolf-egg-box{position:absolute;left:-36px;top:-36px;font-size:72px;line-height:72px;animation-duration:1.6s;animation-timing-function:ease-in-out;animation-iteration-count:2;}' +
    '.wolf-egg-text{position:absolute;left:50%;top:60%;transform:translateX(-50%);color:#fff;font-size:22px;font-weight:700;text-shadow:0 2px 8px #000;white-space:nowrap;}' +
    '.wolf-egg-drop{position:absolute;top:-60px;font-size:34px;animation:wolfFall 2.4s linear forwards;}';

  function injectCss() {
    if (document.getElementById('wolfEggCss')) return;
    var s = document.createElement('style');
    s.id = 'wolfEggCss';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function play(egg) {
    injectCss();
    var ov = document.createElement('div');
    ov.className = 'wolf-egg-overlay';
    if (egg.effect === 'wolves') {
      for (var i = 0; i < 30; i++) {
        var d = document.createElement('div');
        d.className = 'wolf-egg-drop';
        d.textContent = '🐺';
        d.style.left = Math.random() * 100 + 'vw';
        d.style.animationDelay = Math.random() * 1.2 + 's';
        ov.appendChild(d);
      }
    } else {
      var c = document.createElement('div');
      c.className = 'wolf-egg-center';
      var b = document.createElement('div');
      b.className = 'wolf-egg-box';
      b.textContent = '🐺';
      b.style.animationName = { spin: 'wolfSpin', bounce: 'wolfBounce', shake: 'wolfShake' }[egg.effect] || 'wolfSpin';
      c.appendChild(b);
      ov.appendChild(c);
    }
    if (egg.text) {
      var t = document.createElement('div');
      t.className = 'wolf-egg-text';
      t.textContent = egg.text;
      ov.appendChild(t);
    }
    document.body.appendChild(ov);
    setTimeout(function () { ov.remove(); }, 3000);
  }

  function check(value) {
    var v = String(value || '').trim().toLowerCase();
    if (!v) return;
    Object.keys(eggs).forEach(function (id) {
      var e = eggs[id];
      if (!e.enabled || !e.trigger) return;
      if (v !== String(e.trigger).trim().toLowerCase()) return;
      if (Date.now() - lastFire < 1500) return;
      lastFire = Date.now();
      play(e);
    });
  }

  // Триггер ловим на уровне документа: поле поиска Шортс создаётся заново при каждом открытии
  function isShortsSearch(el) {
    return !!(el && el.tagName === 'INPUT' && (el.id === 'shSearchIn' || (el.closest && el.closest('#shortsFeed, #shortsOverlay'))));
  }
  document.addEventListener('input', function (ev) {
    if (isShortsSearch(ev.target)) check(ev.target.value);
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && isShortsSearch(ev.target)) check(ev.target.value);
  }, true);

  function sanitize(id, s) {
    var base = EGG_DEFAULTS[id] || {};
    var effect = EFFECTS[s.effect] ? s.effect : (base.effect || 'spin');
    return {
      title: String(s.title || base.title || id).slice(0, 40),
      trigger: String(s.trigger || base.trigger || '').slice(0, 20),
      effect: effect,
      text: String(s.text || '').slice(0, 60),
      enabled: s.enabled !== false
    };
  }

  function loadEggs() {
    if (!window.firebase || !firebase.database) return;
    firebase.database().ref('settings/easterEggs').on('value', function (snap) {
      var v = snap.val() || {};
      var next = {};
      Object.keys(EGG_DEFAULTS).forEach(function (id) { next[id] = sanitize(id, EGG_DEFAULTS[id]); });
      Object.keys(v).forEach(function (id) {
        if (v[id] && typeof v[id] === 'object') next[id] = sanitize(id, v[id]);
      });
      eggs = next;
    }, function () { /* нет доступа: остаются заготовки из этого файла */ });
  }

  // Админ-панель: вызывается из вкладки «🥚 Пасхалки». render — функция вывода HTML.
  function renderEggs(render) {
    var effectOptions = function (cur) {
      return Object.keys(EFFECTS).map(function (k) {
        return '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + EFFECTS[k] + '</option>';
      }).join('');
    };
    var rows = Object.keys(eggs).map(function (id) {
      var e = eggs[id];
      return '<div class="wolf-egg-row" data-id="' + esc(id) + '" style="background:var(--bg-element);border-radius:12px;padding:10px;margin-bottom:8px;">' +
        '<b>' + esc(e.title) + '</b> <span style="font-size:12px;color:var(--text-secondary);">триггер: ' + esc(e.trigger) + '</span>' +
        '<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center;">' +
        '<select class="wolf-egg-effect" style="padding:6px;border-radius:8px;">' + effectOptions(e.effect) + '</select>' +
        '<input class="wolf-egg-text" value="' + esc(e.text) + '" placeholder="Текст" style="flex:1;min-width:120px;padding:6px;border-radius:8px;">' +
        '<label style="font-size:13px;"><input type="checkbox" class="wolf-egg-on"' + (e.enabled ? ' checked' : '') + '> вкл</label>' +
        '<button class="wolf-egg-save" style="padding:6px 10px;border:none;border-radius:60px;background:var(--accent);color:#fff;">Сохранить</button>' +
        '<button class="wolf-egg-test" style="padding:6px 10px;border:none;border-radius:60px;background:var(--bg-card);color:var(--text);">Проверить</button>' +
        '</div></div>';
    }).join('');
    render('<h3>🥚 Пасхалки</h3>' +
      '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">Пасхалка срабатывает, когда в поиске Шортс введён триггер.</div>' +
      rows +
      '<hr style="border-color:var(--border);margin:10px 0;">' +
      '<b>Новая пасхалка</b>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">' +
      '<input id="wolfEggTitle" placeholder="Название" style="padding:6px;border-radius:8px;flex:1;min-width:120px;">' +
      '<input id="wolfEggTrig" placeholder="Триггер, например 67" style="padding:6px;border-radius:8px;flex:1;min-width:120px;">' +
      '<select id="wolfEggNewEffect" style="padding:6px;border-radius:8px;">' + effectOptions('spin') + '</select>' +
      '<input id="wolfEggNewText" placeholder="Текст" style="padding:6px;border-radius:8px;flex:1;min-width:120px;">' +
      '<button id="wolfEggAdd" style="padding:8px 14px;border:none;border-radius:60px;background:#2ecc71;color:#fff;">Добавить</button>' +
      '</div><div id="wolfEggMsg" style="font-size:12px;margin-top:8px;"></div>');

    setTimeout(bindPanel, 0);
  }

  // Право проверяем по базе (admins/<uid>), а не по флагу, который ставится только в панели Шортс
  window.wolfEggsPanel = function (render) {
    var user = window.firebase && firebase.auth && firebase.auth().currentUser;
    var check = user && firebase.database
      ? firebase.database().ref('admins/' + user.uid).once('value').then(function (s) { return !!s.val(); }).catch(function () { return false; })
      : Promise.resolve(!!window.__shIsAdmin);
    check.then(function (ok) {
      if (!ok) { render('<div style="padding:20px;color:var(--text-secondary);">Нет доступа</div>'); return; }
      renderEggs(render);
    });
  };

  function msg(text, ok) {
    var m = document.getElementById('wolfEggMsg');
    if (m) { m.style.color = ok ? '#2ecc71' : '#ff6b6b'; m.textContent = text; }
  }

  function bindPanel() {
    var db = window.firebase && firebase.database && firebase.database();
    if (!db) return;
    document.querySelectorAll('.wolf-egg-row').forEach(function (row) {
      var id = row.getAttribute('data-id');
      row.querySelector('.wolf-egg-save').onclick = function () {
        db.ref('settings/easterEggs/' + id).update({
          effect: row.querySelector('.wolf-egg-effect').value,
          text: row.querySelector('.wolf-egg-text').value.slice(0, 60),
          enabled: row.querySelector('.wolf-egg-on').checked
        }).then(function () { msg('✅ Сохранено', true); })
          .catch(function (e) { msg('❌ ' + (e.message || 'нет прав'), false); });
      };
      row.querySelector('.wolf-egg-test').onclick = function () {
        play(sanitize(id, {
          trigger: eggs[id] && eggs[id].trigger,
          effect: row.querySelector('.wolf-egg-effect').value,
          text: row.querySelector('.wolf-egg-text').value,
          enabled: true
        }));
      };
    });
    var add = document.getElementById('wolfEggAdd');
    if (add) add.onclick = function () {
      var title = document.getElementById('wolfEggTitle').value.trim();
      var trig = document.getElementById('wolfEggTrig').value.trim();
      if (!title || !trig) { msg('❌ Укажите название и триггер', false); return; }
      var id = 'egg' + Date.now();
      db.ref('settings/easterEggs/' + id).set({
        title: title.slice(0, 40),
        trigger: trig.slice(0, 20),
        effect: document.getElementById('wolfEggNewEffect').value,
        text: document.getElementById('wolfEggNewText').value.slice(0, 60),
        enabled: true
      }).then(function () { msg('✅ Пасхалка добавлена', true); })
        .catch(function (e) { msg('❌ ' + (e.message || 'нет прав'), false); });
    };
  }

  // Открытие окна пасхалок (кнопка в панели оповещений у значка щита в списке чатов).
  window.wolfEggsOpen = function () {
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:99600;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;';
    var box = document.createElement('div');
    box.style.cssText = 'background:var(--bg-card);color:var(--text);border-radius:22px;width:100%;max-width:440px;max-height:88vh;overflow-y:auto;padding:18px;';
    ov.appendChild(box);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) ov.remove(); });
    document.body.appendChild(ov);
    window.wolfEggsPanel(function (html) {
      box.innerHTML = '<div style="text-align:right;"><button id="wolfEggsClose" style="border:none;border-radius:60px;padding:4px 10px;background:var(--bg-element);color:var(--text);">✕</button></div>' + html;
      var c = document.getElementById('wolfEggsClose');
      if (c) c.onclick = function () { ov.remove(); };
    });
  };

  // Старт: заготовки сразу, база — после входа (правила требуют авторизацию).
  eggs = {};
  Object.keys(EGG_DEFAULTS).forEach(function (id) { eggs[id] = sanitize(id, EGG_DEFAULTS[id]); });
  if (window.firebase && firebase.auth) {
    firebase.auth().onAuthStateChanged(function (u) { if (u) loadEggs(); });
  }
})();
