/* Berrywell hero: split-word slider. Motion uses the Web Animations API with sampled curves. */
(() => {
  'use strict';
  const root = document.documentElement;
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));

  const SPRITE = {
    big: ['6.30% 13.19%', '49.62% 13.32%', '93.09% 13.32%'],
    small: ['6.68% 87.50%', '49.46% 87.50%', '93.01% 87.77%']
  };
  const STACKED = '(max-width:820px),(orientation:portrait) and (max-aspect-ratio:100/115),(orientation:landscape) and (max-height:500px)';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const REST = { small: -8, big: -12 };

  let hero, frame, bloom, bgA, bgB, w1, w2, prods;
  let slides = [];
  let pairs = [];          // [{ small: el|null, big: el }]
  let onSlide = () => {};
  let cur = 0;
  let started = false;
  let initialised = false;
  const pauses = new Set();

  // ---------- motion engine ----------
  const STEP = 20;
  const fpx = () => frame.offsetWidth / 1440;
  const decay = (k, T) => {
    const eT = Math.exp(-k * T);
    return t => (Math.exp(-k * Math.min(t, T)) - eT) / (1 - eT);
  };
  function sampled(el, T, fn, delay = 0) {
    const n = Math.max(1, Math.round(T / STEP));
    const kf = [];
    for (let i = 0; i <= n; i++) {
      const k = fn((i / n) * T / 1000);
      k.offset = i / n;
      kf.push(k);
    }
    return el.animate(kf, { duration: T, delay, fill: 'both', easing: 'linear' });
  }
  function fade(el, delay, duration, y) {
    return el.animate(
      [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }],
      { delay, duration, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'both' }
    );
  }
  const release = a => { a.finished.then(() => a.cancel()).catch(() => {}); return a; };

  // ---------- bowls ----------
  function buildBowls() {
    prods.textContent = '';
    pairs = slides.map((s, i) => {
      const mk = (size) => {
        const el = document.createElement('div');
        el.className = `bowl ${size}`;
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', s.label);
        if (s.art.type === 'sprite') {
          el.style.backgroundPosition = SPRITE[size][s.art.col];
        } else {
          el.classList.add('photo');
          el.style.backgroundImage = `url("${s.art.url}")`;
        }
        if (i === 0) el.classList.add('on');
        prods.appendChild(el);
        return el;
      };
      const small = s.art.type === 'sprite' ? mk('small') : null;
      const big = mk('big');
      return { small, big };
    });
  }

  function setTheme(i) {
    const s = slides[i];
    root.style.setProperty('--c', s.color);
    root.style.setProperty('--accent', s.accent);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', s.color);
  }

  // ---------- load sequence ----------
  function rise(b, delay, Lu, xu, rest, dr) {
    const f = fpx();
    const r = b.getBoundingClientRect();
    const y0 = innerHeight - r.top + 10;
    const L = Lu * f;
    const slow = decay(4.6, 0.9);
    return release(sampled(b, 900, t => {
      const s = slow(t);
      const y = (y0 - L) * Math.exp(-14 * t) + L * s;
      return { transform: `translate(${xu * f * s}px, ${y}px) rotate(${rest + dr * s}deg)` };
    }, delay));
  }

  function start() {
    if (started) return;
    started = true;
    if (reduced) { root.classList.remove('pre'); return; }
    // The hero only plays its entrance when it is on screen.
    if (hero.getBoundingClientRect().bottom < 0) { root.classList.remove('pre'); schedule(); return; }

    release(bloom.animate(
      [{ opacity: 1, transform: 'scale(1.06)' }, { opacity: 0, transform: 'scale(.86)' }],
      { duration: 260, easing: 'cubic-bezier(.3,.6,.3,1)', fill: 'both' }
    ));
    release($('.logo').animate([{ opacity: 0 }, { opacity: 1 }], { delay: 167, duration: 300, easing: 'ease-out', fill: 'both' }));
    $$('.links a').forEach((a, i) => release(fade(a, 233 + 67 * i, 350, 6)));

    const d = decay(5.5, 1.0);
    const r1 = w1.firstElementChild.getBoundingClientRect();
    const x1 = -r1.right - 4;
    release(sampled(w1, 1000, t => ({ transform: `translateX(${x1 * d(t)}px)` }), 233));
    const r2 = w2.firstElementChild.getBoundingClientRect();
    const x2 = innerWidth - r2.left + 4;
    release(sampled(w2, 1000, t => ({ transform: `translateX(${x2 * d(t)}px)` }), 300));

    const p = pairs[cur];
    if (p.small) rise(p.small, 400, 160, 53, REST.small, 6);
    rise(p.big, 430, 60, -25, REST.big, -8);

    release(fade($('.para'), 567, 420, 8));
    $$('.icons .ic').forEach((b, i) => release(fade(b, 700 + 67 * i, 320, 6)));
    release(fade($('.back'), 733, 420, 14));
    release(fade($('.name'), 733, 420, 14));
    release(fade($('.spec'), 867, 420, 14));
    release(fade($('.buy .price'), 933, 420, 14));
    release(fade($('.info .pills'), 967, 420, 14));
    release(fade($('.buy .step'), 1033, 420, 14));
    release(fade($('.cta'), 1100, 420, 14));
    const cue = $('.scroll-cue');
    if (cue) release(cue.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 1300, duration: 500, fill: 'both' }));

    root.classList.remove('pre');
    schedule();
  }

  // ---------- slide change ----------
  let change = null;

  function go(dir) {
    if (!initialised || slides.length < 2) return;
    if (change) change.finishNow();
    const from = cur, to = (cur + dir + slides.length) % slides.length;
    cur = to;
    const f = fpx();
    const H = innerHeight;
    const anims = [];

    // old pair leaves
    const old = pairs[from];
    [[old.small, false], [old.big, true]].forEach(([b, isBig]) => {
      if (!b) return;
      const r = b.getBoundingClientRect();
      const out = dir > 0 ? -(r.bottom + 40) : (H - r.top + 40);
      const side = isBig ? 15 : -50;
      const rest = isBig ? REST.big : REST.small;
      const tilt = isBig ? 10 : -8;
      anims.push(sampled(b, 280, t => {
        const p = Math.min(1, t / 0.28), q = Math.pow(p, 1.5);
        return { transform: `translate(${side * q}px, ${out * q}px) rotate(${rest + tilt * p}deg)` };
      }, isBig ? 15 : 0));
    });

    // new pair arrives
    const e = decay(7.5, 0.75);
    const nu = pairs[to];
    [[nu.small, false], [nu.big, true]].forEach(([b, isBig]) => {
      if (!b) return;
      const r = b.getBoundingClientRect();
      const startY = dir > 0 ? (H - r.top + 10) : -(r.bottom + 10);
      const dx = (isBig ? -25 : 53) * f;
      const rest = isBig ? REST.big : REST.small;
      const dr = isBig ? -8 : 6;
      anims.push(sampled(b, 750, t => {
        const v = e(t);
        return { transform: `translate(${dx * v}px, ${startY * v}px) rotate(${rest + dr * v}deg)` };
      }, isBig ? 150 : 120));
      b.classList.add('on');
    });

    // product text fades out, swaps at 470 ms, fades back in
    const textEls = [$('#heroInfo'), $('#heroPrice')];
    textEls.forEach(el => anims.push(el.animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }, { opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 760, delay: 210, easing: 'ease-out', fill: 'both' }
    )));

    // background crossfade
    bgB.style.setProperty('--bc', slides[to].color);
    anims.push(bgB.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 470, duration: 230, easing: 'ease-in-out', fill: 'both' }));
    let themed = false;
    const swap = () => { if (themed) return; themed = true; setTheme(to); onSlide(to, slides[to]); };
    const themeTimer = setTimeout(swap, 470);

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(themeTimer);
      swap();
      bgA.style.setProperty('--bc', slides[to].color);
      if (old.small) old.small.classList.remove('on');
      old.big.classList.remove('on');
      anims.forEach(a => a.cancel());
      if (change === ctl) change = null;
    };
    const ctl = {
      finishNow() { anims.forEach(a => { try { a.finish(); } catch (_) { /* ignore */ } }); cleanup(); }
    };
    change = ctl;
    Promise.all(anims.map(a => a.finished)).then(cleanup, () => {});

    if (reduced) ctl.finishNow();
    schedule();
  }

  // ---------- autoplay ----------
  const HOLD = 1030 + 2000;
  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    if (reduced || !started || pauses.size || slides.length < 2) return;
    timer = setTimeout(() => go(1), HOLD);
  }
  function pause(reason) { pauses.add(reason); clearTimeout(timer); }
  function resume(reason) { pauses.delete(reason); schedule(); }

  // ---------- input ----------
  function bindInput() {
    document.addEventListener('visibilitychange', () => { document.hidden ? pause('hidden') : resume('hidden'); });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([en]) => {
        en.isIntersecting ? resume('offscreen') : pause('offscreen');
      }, { threshold: 0.35 }).observe(hero);
    }

    let down = null;
    hero.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.target.closest('a,button,input')) return;
      down = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
      pause('drag');
    });
    window.addEventListener('pointerup', ev => {
      if (!down || ev.pointerId !== down.id) return;
      const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
      down = null;
      pauses.delete('drag');
      if (Math.hypot(dx, dy) > 40) {
        const dir = Math.abs(dy) > Math.abs(dx) ? (dy < 0 ? 1 : -1) : (dx < 0 ? 1 : -1);
        go(dir);
      } else {
        schedule();
      }
    });
    window.addEventListener('pointercancel', () => { if (down) { down = null; resume('drag'); } });

    // Vertical wheel scrolls the store; a sideways swipe on a trackpad changes the slide.
    const stackedMQ = matchMedia(STACKED);
    let lastWheel = -Infinity, lastStep = -Infinity;
    hero.addEventListener('wheel', ev => {
      if (stackedMQ.matches) return;
      if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY)) return;
      ev.preventDefault();
      const d = ev.deltaX;
      if (Math.abs(d) < 6) return;
      const now = performance.now();
      if (now - lastWheel > 380 || now - lastStep > 520) {
        lastStep = now;
        go(d > 0 ? 1 : -1);
      }
      lastWheel = now;
    }, { passive: false });

    document.addEventListener('keydown', ev => {
      if (pauses.has('overlay') || pauses.has('offscreen')) return;
      if (ev.target.closest && ev.target.closest('input,textarea,select,[contenteditable]')) return;
      if (ev.key === 'ArrowRight') go(1);
      else if (ev.key === 'ArrowLeft') go(-1);
    });
  }

  // ---------- public API ----------
  let ready = null;
  function assetsReady() {
    if (ready) return ready;
    const sheet = new Image();
    sheet.src = '/assets/bowls-sheet.webp';
    const all = Promise.all([
      document.fonts.load('400 100px "League Gothic"'),
      document.fonts.load('500 16px "Manrope"'),
      document.fonts.load('400 40px "Kaushan Script"'),
      sheet.decode()
    ]).catch(() => {});
    ready = Promise.race([all, new Promise(r => setTimeout(r, 2500))]);
    return ready;
  }

  function init(opts) {
    hero = $('#inicio'); frame = $('#frame'); bloom = $('#bloom');
    bgA = $('#bgA'); bgB = $('#bgB'); w1 = $('#w1'); w2 = $('#w2'); prods = $('#prods');
    slides = (opts.slides && opts.slides.length) ? opts.slides : [{
      color: '#C8577A', accent: '#FFD3DF', label: 'Berry Bowl Ruby', art: { type: 'sprite', col: 0 }
    }];
    onSlide = opts.onSlide || (() => {});
    cur = 0;
    buildBowls();
    bgA.style.setProperty('--bc', slides[0].color);
    bgB.style.setProperty('--bc', slides[0].color);
    setTheme(0);
    onSlide(0, slides[0]);
    if (!initialised) bindInput();
    initialised = true;
    assetsReady().then(() => requestAnimationFrame(start));
  }

  setTimeout(() => root.classList.remove('pre'), 5000);
  assetsReady();

  window.BWHero = {
    init, go, pause, resume,
    index: () => cur,
    count: () => slides.length,
    SPRITE
  };
})();
