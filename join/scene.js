/* The trade picture behind the questions and the price. Data comes from TRADES (build.py). */
(function () {
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var stage, scene, row = null, imgs = [], start = 0, swept = null;
  var px = 0, py = 0, cx = 0, cy = 0;

  function wrap(nodes, parent) {
    stage = document.createElement('div'); stage.className = 'mk-stage';
    scene = document.createElement('div'); scene.className = 'mk-scene';
    var card = document.createElement('div'); card.className = 'mk-card';
    parent.insertBefore(stage, nodes[0]);
    nodes.forEach(function (n) { card.appendChild(n); });
    stage.appendChild(scene); stage.appendChild(card);
  }

  /* Only the picked trade's picture is ever downloaded. */
  function pick(value, head) {
    var next = TRADES[value] || null;
    if (next === row) { return; }
    row = next; imgs = []; swept = null; scene.textContent = '';
    stage.classList.toggle('mk-on', !!row);
    stage.classList.toggle('mk-below', !!(row && row.below_header));
    stage.classList.toggle('mk-before', !!(row && row.before));
    if (!row) { return; }
    stage.style.setProperty('--desktop', row.desktop);
    stage.style.setProperty('--phone', row.phone);
    stage.style.setProperty('--zoom', row.zoom || 1);
    var pic = document.createElement('div'); pic.className = 'mk-pic';
    var add = function (src, alt, cls) {
      var i = document.createElement('img'); i.src = src; i.alt = alt; i.className = cls || '';
      pic.appendChild(i); imgs.push(i);
    };
    if (row.before) {
      add(row.before, ''); add(row.image, row.alt, 'mk-top');
      pic.insertAdjacentHTML('beforeend', '<div class="mk-line"></div>');
    } else {
      add(row.image, row.alt);
    }
    scene.appendChild(pic);
    scene.insertAdjacentHTML('beforeend', '<div class="mk-shade"></div>');
    start = performance.now() - (head || 0) * 1000;
  }

  function sweep(pct, now) {
    var top = scene.querySelector('.mk-top'), line = scene.querySelector('.mk-line');
    if (!top || pct === swept) { return; }
    swept = pct;
    if (now) { top.style.transition = line.style.transition = 'none'; }
    top.style.clipPath = 'inset(0 ' + (100 - pct) + '% 0 0)';
    line.style.left = pct + '%';
    if (now) { void top.offsetWidth; top.style.transition = line.style.transition = ''; return; }
    scene.classList.add('mk-sweep');
    clearTimeout(scene.timer);
    scene.timer = setTimeout(function () { scene.classList.remove('mk-sweep'); }, 1700);
  }

  /* One gentle push in; a little drift with the mouse. */
  function frame(t) {
    if (row) {
      var s = Math.max(0, (t - start) / 1000), move;
      var push = 1 - Math.pow(1 - Math.min(s / (row.before ? 8 : 5), 1), 3);
      if (row.before) {
        move = 'scale(' + (1.01 + 0.04 * push) + ')';
      } else {
        cx += (px - cx) * 0.05; cy += (py - cy) * 0.05;
        var x = cx * 0.7 + Math.sin(s * 0.45) * 0.35;
        move = 'translate3d(' + (-x * 14) + 'px,' + (-cy * 5) + 'px,0) scale(' + (1.03 + 0.03 * push) + ')';
      }
      imgs.forEach(function (i) { i.style.transform = move; });
    }
    requestAnimationFrame(frame);
  }
  if (!calm) {
    addEventListener('pointermove', function (e) { px = e.clientX / innerWidth * 2 - 1; py = e.clientY / innerHeight * 2 - 1; });
    requestAnimationFrame(frame);
  }

  var form = document.getElementById('startForm');
  if (!form) {
    /* the price page: the picture follows the answer */
    var work = new URLSearchParams(location.search).get('work'), main = document.querySelector('main');
    if (!TRADES[work]) { return; }
    wrap([].slice.call(main.children), main);
    pick(work, 8);
    sweep(76, true);
    setTimeout(function () { sweep(100); }, 500);
    return;
  }

  var section = form.closest('section');
  wrap([section], section.parentNode);
  var questions = [].slice.call(form.querySelectorAll('.q'));
  var picked = function () { return form.querySelector('input[name="work"]:checked'); };
  var follow = function () {
    var w = picked();
    pick(w && w.value);
    var step = questions.findIndex(function (q) { return q.classList.contains('here'); });
    sweep([0, 60, 76, 100][Math.max(0, step)]);
  };
  form.addEventListener('change', follow);
  new MutationObserver(follow).observe(form, { subtree: true, attributes: true, attributeFilter: ['class'] });

  /* a tap on an answer that is already picked also moves on (no change event fires for it) */
  var was = null;
  form.addEventListener('pointerdown', function (e) {
    var label = e.target.closest('label[for]'), input = label && document.getElementById(label.htmlFor);
    was = input && input.type === 'radio' && input.checked ? input : null;
  });
  form.addEventListener('click', function (e) {
    var label = e.target.closest('label[for]');
    if (was && label && label.htmlFor === was.id) { var input = was; was = null; input.dispatchEvent(new Event('change', { bubbles: true })); }
  });

  follow();
})();
