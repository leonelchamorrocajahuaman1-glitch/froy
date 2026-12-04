/* Berrywell — capa de movimiento inspirada en Mont-Fort.
   Sin dependencias: IntersectionObserver para las apariciones, un único bucle rAF que solo corre
   mientras hay scroll o el cursor se mueve, y nada que bloquee el carrito, el checkout ni el hero. */
(() => {
  const root = document.documentElement;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  root.classList.add('mf-js');

  // ---------------------------------------------------------------- texto partido
  // Título: palabras agrupadas en líneas reales; cada línea se rellena con el scroll.
  function splitTitle(el) {
    const text = el.dataset.text || el.textContent.replace(/\s+/g, ' ').trim();
    el.dataset.text = text;
    if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', text);
    const words = text.split(' ');
    el.textContent = '';
    const spans = words.map((w, i) => {
      const s = document.createElement('span');
      s.className = 'wd';
      s.textContent = i < words.length - 1 ? w + ' ' : w;
      el.append(s);
      return s;
    });
    const lines = [];
    let top = null;
    spans.forEach(s => {
      const t = s.offsetTop;
      if (top === null || Math.abs(t - top) > 4) { lines.push([]); top = t; }
      lines[lines.length - 1].push(s.textContent);
    });
    el.textContent = '';
    el._lines = lines.map(ws => {
      const ln = document.createElement('span');
      ln.className = 'ln';
      ln.setAttribute('aria-hidden', 'true');
      ln.textContent = ws.join('');
      el.append(ln);
      return ln;
    });
    el._w = el.clientWidth;
  }

  // Bloque: cada palabra aparece con un pequeño desfase.
  function splitWords(el) {
    const text = el.textContent;
    el.dataset.text = text;
    el.textContent = '';
    let k = 0;
    text.split(/(\s+)/).forEach(part => {
      if (!part) return;
      if (/^\s+$/.test(part)) { if (part.includes('\n')) el.append(document.createElement('br')); el.append(' '); return; }
      const s = document.createElement('span');
      s.className = 'wd';
      s.style.setProperty('--k', Math.min(k++, 60));
      s.textContent = part;
      el.append(s);
    });
  }

  // ---------------------------------------------------------------- apariciones
  const titles = new Set();
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      en.target.classList.add('in');
      io.unobserve(en.target);
    });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.01 }) : null;

  function scan(scope = document) {
    $$('[data-anim]', scope).forEach(el => {
      const kind = el.dataset.anim;
      const stale = el.dataset.ready && el.dataset.text !== undefined &&
        el.textContent.replace(/\s+/g, ' ').trim() !== el.dataset.text.replace(/\s+/g, ' ').trim();
      if (el.dataset.ready && !stale) return;
      if (stale) { delete el.dataset.text; el.classList.remove('in'); }
      el.dataset.ready = '1';
      if (reduced) { el.classList.add('in'); if (kind === 'title') splitTitle(el), el._lines.forEach(l => l.style.setProperty('--p', 1)); return; }
      if (kind === 'title') { splitTitle(el); titles.add(el); }
      else if (kind === 'split') { splitWords(el); io ? io.observe(el) : el.classList.add('in'); }
      else if (kind === 'readmore') initReadMore(el);
      else io ? io.observe(el) : el.classList.add('in');
    });
    // pequeño escalonado entre hermanos que aparecen juntos
    $$('.mf-story-facts, .division-content, .mf-intro-text').forEach(group => {
      $$(':scope > [data-anim="fade"]', group).forEach((el, i) => el.style.setProperty('--d', `${i * 0.12}s`));
    });
    requestTick();
  }

  // ---------------------------------------------------------------- leer más
  function initReadMore(el) {
    const box = $('.rm-content', el), btn = $('.rm-button', el);
    const measure = () => {
      const full = box.scrollHeight;
      const lh = parseFloat(getComputedStyle(box).lineHeight) || parseFloat(getComputedStyle($('p', box)).fontSize) * 1.6;
      const clampH = lh * (parseInt(el.style.getPropertyValue('--line-count')) || 4);
      el._clamp = clampH;
      el.classList.toggle('no-clamp', full <= clampH + 2);
      box.style.maxHeight = el.classList.contains('open') || full <= clampH + 2 ? `${full}px` : `${clampH}px`;
    };
    btn.addEventListener('click', () => {
      const open = !el.classList.contains('open');
      el.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'Leer menos' : 'Leer más');
      measure();
    });
    el._measure = measure;
    measure();
    if (io) io.observe(el);
  }

  // ---------------------------------------------------------------- pestañas
  function initTabs(wrap) {
    const tabs = $$('[role="tab"]', wrap);
    const bar = $('.mf-tab-bar', wrap);
    const place = t => { bar.style.setProperty('--x', `${t.offsetLeft}px`); bar.style.setProperty('--w', `${t.offsetWidth}px`); };
    const select = (t, focus) => {
      tabs.forEach(x => {
        const on = x === t;
        x.setAttribute('aria-selected', String(on));
        x.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(x.getAttribute('aria-controls'));
        panel.hidden = !on;
        if (on && !reduced) { panel.classList.remove('enter'); void panel.offsetWidth; panel.classList.add('enter'); }
      });
      place(t);
      if (focus) t.focus();
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', ev => {
        const d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
        if (ev.key === 'Home') { ev.preventDefault(); select(tabs[0], true); }
        else if (ev.key === 'End') { ev.preventDefault(); select(tabs[tabs.length - 1], true); }
        else if (d) { ev.preventDefault(); select(tabs[(i + d + tabs.length) % tabs.length], true); }
      });
    });
    wrap._place = () => place(tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0]);
    wrap._place();
  }

  // ---------------------------------------------------------------- menú
  const menu = $('#mfMenu'), menuBtn = $('#menuBtn');
  let lastFocus = null;
  function openMenu() {
    if (!menu.hidden) return;
    lastFocus = document.activeElement;
    menu.hidden = false;
    menu.classList.remove('leave');
    root.classList.add('menu-open');
    menuBtn.setAttribute('aria-expanded', 'true');
    menuBtn.setAttribute('aria-label', 'Cerrar menú');
    setTimeout(() => { const a = $('.mf-menu-nav a', menu); a && a.focus({ preventScroll: true }); }, 60);
  }
  function closeMenu(restore = true) {
    if (menu.hidden) return;
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.removeAttribute('aria-label');
    root.classList.remove('menu-open');
    const done = () => { menu.hidden = true; menu.classList.remove('leave'); };
    if (reduced) done(); else { menu.classList.add('leave'); setTimeout(done, 560); }
    if (restore && lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  if (menu && menuBtn) {
    menuBtn.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
    // Los enlaces del menú también llevan data-scroll / data-open: store.js hace la navegación real.
    menu.addEventListener('click', ev => { if (ev.target.closest('[data-menu-close]')) closeMenu(false); });
    document.addEventListener('keydown', ev => {
      if (menu.hidden) return;
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(); return; }
      if (ev.key === 'Tab') {
        const items = [menuBtn, ...$$('a[href]', menu)];
        const i = items.indexOf(document.activeElement);
        if (ev.shiftKey && i <= 0) { ev.preventDefault(); items[items.length - 1].focus(); }
        else if (!ev.shiftKey && i === items.length - 1) { ev.preventDefault(); items[0].focus(); }
      }
    }, true);
  }

  // ---------------------------------------------------------------- scroll: títulos, cielo, capítulos
  const hero = $('#inicio');
  const sky = $('#sky');
  const layers = $$('[data-depth]', sky || document.createElement('div'));
  const peak = $('#skyPeak');
  const chapters = $('#chapters');
  const toTop = $('#toTop');
  const chapterEls = $$('[data-chapter]');
  const navLinks = $$('[data-chapter-link]');
  const barLinks = $$('.bar-links [data-nav]');
  const indicator = $('.bar-indicator');
  let vh = innerHeight, ticking = false, current = '';

  function setActive(id) {
    if (id === current) return;
    current = id;
    navLinks.forEach(a => {
      const on = a.dataset.chapterLink === id;
      a.classList.toggle('active', on);
      on ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
    });
    const mapId = id === 'que-hacemos' ? 'nosotros' : id;
    let hit = null;
    barLinks.forEach(a => { const on = a.dataset.nav === mapId; a.classList.toggle('active', on); if (on) hit = a; });
    if (indicator) {
      if (hit) {
        indicator.style.setProperty('--x', `${hit.offsetLeft}px`);
        indicator.style.setProperty('--w', `${hit.offsetWidth}px`);
        indicator.style.setProperty('--o', 1);
      } else indicator.style.setProperty('--o', 0);
    }
  }

  function frame() {
    ticking = false;
    const y = scrollY;
    const heroH = hero ? hero.offsetHeight : 0;
    const past = y > heroH * 0.6;
    chapters && chapters.classList.toggle('show', past);
    toTop && toTop.classList.toggle('show', past);

    // Cielo: parallax por capas (solo mientras se ve)
    if (sky && !reduced) {
      const intro = document.getElementById('nosotros');
      const rel = Math.max(0, y - ((intro ? intro.getBoundingClientRect().top + y : heroH) - vh));
      if (rel > 0 || y > 0) {
        for (const l of layers) {
          if (l === peak) continue;
          l.style.transform = `translate3d(0,${(-rel * l.dataset.depth).toFixed(1)}px,0)`;
        }
        if (peak) {
          const p = clamp(rel / (vh * 2.2));
          peak.style.transform = `translate3d(0,${(-rel * peak.dataset.depth).toFixed(1)}px,0) scale(${(1.08 - p * 0.3).toFixed(3)})`;
          peak.style.opacity = (1 - clamp((rel - vh * 1.6) / vh)).toFixed(3);
        }
      }
    }

    // Títulos: relleno línea a línea entre el 88 % y el 38 % del viewport
    for (const el of titles) {
      if (!el._lines) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < -50 || r.top > vh + 50) continue;
      const start = vh * 0.88, end = vh * 0.38;
      const p = clamp((start - r.top) / (start - end + r.height * 0.5));
      const n = el._lines.length;
      el._lines.forEach((ln, i) => ln.style.setProperty('--p', clamp(p * n - i).toFixed(3)));
    }

    // Capítulo activo: el último cuyo inicio pasó el 45 % del viewport
    let active = '';
    for (const c of chapterEls) if (c.getBoundingClientRect().top < vh * 0.45) active = c.dataset.chapter;
    setActive(active);
  }
  function requestTick() { if (!ticking) { ticking = true; requestAnimationFrame(frame); } }
  addEventListener('scroll', requestTick, { passive: true });

  let resizeT = 0;
  addEventListener('resize', () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => {
      vh = innerHeight;
      titles.forEach(el => { if (Math.abs(el.clientWidth - el._w) > 2) splitTitle(el); });
      $$('.read-more').forEach(el => el._measure && el._measure());
      $$('[data-tabs]').forEach(w => w._place && w._place());
      const c = current; current = ''; setActive(c);
      requestTick();
    }, 150);
  });

  // ---------------------------------------------------------------- cursor
  function initCursor() {
    const cur = $('#cursor');
    if (!cur || !finePointer || reduced) { cur && cur.remove(); return; }
    let x = -100, y = -100, cx = -100, cy = -100, raf = 0, shown = false;
    const loop = () => {
      cx += (x - cx) * 0.2; cy += (y - cy) * 0.2;
      cur.style.transform = `translate3d(${cx.toFixed(1)}px,${cy.toFixed(1)}px,0)`;
      raf = Math.abs(x - cx) + Math.abs(y - cy) > 0.3 ? requestAnimationFrame(loop) : 0;
    };
    addEventListener('pointermove', ev => {
      if (ev.pointerType !== 'mouse') return;
      x = ev.clientX; y = ev.clientY;
      if (!shown) { cx = x; cy = y; shown = true; cur.classList.add('on'); }
      const t = ev.target;
      const interactive = t.closest && t.closest('a,button,input,select,textarea,label,summary,[role="tab"]');
      cur.classList.toggle('hover', !!interactive);
      cur.classList.toggle('drag', !interactive && !!(t.closest && t.closest('[data-cursor="drag"]')));
      cur.classList.toggle('light', !!(t.closest && t.closest('.hero,.foot,.product-sheet,.wa-fab')));
      // sobre formularios u overlays el cursor nativo basta
      cur.classList.toggle('on', !(t.closest && t.closest('.drawer,.track-inner,input,textarea,select')));
      if (!raf) raf = requestAnimationFrame(loop);
    }, { passive: true });
    document.addEventListener('pointerleave', () => { cur.classList.remove('on'); shown = false; });
    addEventListener('pointerdown', () => cur.classList.add('down'), { passive: true });
    addEventListener('pointerup', () => cur.classList.remove('down'), { passive: true });
  }

  // ---------------------------------------------------------------- arranque
  function init() {
    scan();
    $$('[data-tabs]').forEach(initTabs);
    initCursor();
    // Fuentes de sistema pueden cambiar el ancho de línea: recalcular una vez cargadas.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { titles.forEach(splitTitle); requestTick(); });
  }
  // store.js pinta divisiones, textos de la tienda y catálogo después de cargar la API.
  document.addEventListener('bw:ready', () => { scan(); requestTick(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
