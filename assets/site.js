/* Gemeinsam für alle Seiten (index.html, forecast.html, tracker.html):
   Design-Wechsler (Design + Hell/Dunkel, Hell nur nach Bestätigung), Kopfzeile, die beim Runterscrollen wegrutscht,
   und Menü oben rechts. Design und Hell/Dunkel setzt schon ein kleines Skript im <head>, damit beim Laden nichts aufblitzt. */
'use strict';
const Site = (() => {
  const byId = id => document.getElementById(id);
  const root = document.documentElement;
  const MODE_KEY = 'mode', DESIGN_KEY = 'design', OLD_MODE_KEY = 'theme';
  const LIGHT_QUESTION = 'Willst du wirklich auf den hellen Modus wechseln?';
  const SCROLL_JITTER_PX = 6;       // kleinere Scroll-Wackler blenden die Kopfzeile weder ein noch aus
  const LIFT_AFTER_PX = 4;          // ab hier bekommt die Kopfzeile einen Schatten

  /* Alle Designs. Farben, Schriften usw. stehen als Tokens in assets/themes.css ([data-theme="<id>"]).
     Neues Design: hier eintragen und dort einen Block anlegen. Das erste ist der Standard. */
  const DESIGNS = [
    { id: 'klassik', name: 'Klassik', desc: 'Bernstein, kantig, flach' },
    { id: 'aurora',  name: 'Aurora',  desc: 'Violett-Türkis, rund, leuchtend' },
  ];
  const isDesign = id => DESIGNS.some(d => d.id === id);
  const save = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  /* Wechsel weich überblenden (View Transitions API: Bildschirmfoto alt → neu, läuft auf der Grafikkarte).
     Ohne Unterstützung oder bei "Bewegung reduzieren" sofort. */
  function smoothly(update) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || typeof document.startViewTransition !== 'function') { update(); return; }
    document.startViewTransition(update);
  }

  /* Vorschau-Karte: eine Mini-Seite in den Tokens des jeweiligen Designs (data-theme am Element) */
  function designCard(d) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dcard'; b.dataset.design = d.id;
    b.setAttribute('role', 'radio');
    b.innerHTML = '<span class="dprev" aria-hidden="true"><span class="dp-card"><span class="dp-t">Aa 1.200</span>'
      + '<span class="dp-bar"></span><span class="dp-chip"></span></span></span>'
      + '<span class="dname"></span><span class="ddesc"></span>';
    b.querySelector('.dprev').dataset.theme = d.id;
    b.querySelector('.dname').textContent = d.name;
    b.querySelector('.ddesc').textContent = d.desc;
    return b;
  }

  /* ---------- Design + Hell/Dunkel
     onChange({ design, mode }): wird nach jedem Wechsel aufgerufen (z. B. um ein Diagramm in den neuen Farben neu zu zeichnen).
     confirmFallback: Browser ohne <dialog> fragen per confirm() statt direkt umzuschalten.
     closeOnBackdrop: Klick neben den Dialog bricht ab. */
  function initTheme({ onChange, confirmFallback = false, closeOnBackdrop = false } = {}) {
    const seg = byId('themeSeg'), dlg = byId('lightDlg'), list = byId('designList');
    if (!isDesign(root.dataset.theme)) root.dataset.theme = DESIGNS[0].id;
    // alten Speicher-Namen übernehmen, damit die frühere Wahl erhalten bleibt
    try {
      const old = localStorage.getItem(OLD_MODE_KEY);
      if (old && !localStorage.getItem(MODE_KEY)) { localStorage.setItem(MODE_KEY, old); }
      if (old) localStorage.removeItem(OLD_MODE_KEY);
    } catch (e) {}

    DESIGNS.forEach(d => list.append(designCard(d)));
    function sync() {
      seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.th === root.dataset.mode)));
      list.querySelectorAll('.dcard').forEach(b => {
        const on = b.dataset.design === root.dataset.theme;
        b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1;
      });
    }
    const pending = {};
    function change(key, value, animate) {
      const attr = key === MODE_KEY ? 'mode' : 'theme';
      // pending: Wert, der gerade überblendet wird (die Überblendung setzt ihn erst etwas später), damit Doppelklicks nichts doppelt tun
      if ((pending[attr] ?? root.dataset[attr]) === value) return;
      pending[attr] = value;
      const update = () => { root.dataset[attr] = value; delete pending[attr]; sync(); if (onChange) onChange({ design: root.dataset.theme, mode: root.dataset.mode }); };
      save(key, value);
      if (animate) smoothly(update); else update();
    }
    const setMode = mode => change(MODE_KEY, mode, true);
    const setDesign = id => change(DESIGN_KEY, id, true);

    function askLight() {
      if (typeof dlg.showModal !== 'function') {
        if (!confirmFallback || confirm(LIGHT_QUESTION)) setMode('light');
        return;
      }
      dlg.returnValue = '';
      dlg.showModal();
      byId('lightNo').focus();
    }
    seg.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.dataset.th === root.dataset.mode) return;
      if (b.dataset.th === 'light') askLight(); else setMode(b.dataset.th);
    });
    list.addEventListener('click', e => { const b = e.target.closest('.dcard'); if (b) setDesign(b.dataset.design); });
    // Pfeiltasten wie bei Radio-Knöpfen
    list.addEventListener('keydown', e => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const cards = [...list.querySelectorAll('.dcard')];
      const next = cards[(cards.indexOf(document.activeElement) + step + cards.length) % cards.length];
      next.focus(); setDesign(next.dataset.design);
    });
    dlg.addEventListener('close', () => { if (dlg.returnValue === 'yes') setMode('light'); });
    if (closeOnBackdrop) dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close('no'); });
    sync();
    if (onChange) onChange({ design: root.dataset.theme, mode: root.dataset.mode });
  }

  /* ---------- Kopfzeile: beim Runterscrollen weg, beim Hochscrollen wieder da.
     Animiert wird nur transform (Klasse .hide), damit nichts ruckelt. --hdrH = Höhe für klebende Leisten darunter. */
  function initHeader() {
    const top = document.querySelector('.top'), menu = byId('menu');
    let lastY = window.scrollY, hidden = false, queued = false;
    const measure = () => root.style.setProperty('--hdrH', top.offsetHeight + 'px');
    function setHidden(h) {
      if (h === hidden) return;
      hidden = h; top.classList.toggle('hide', h); root.classList.toggle('hdr-on', !h);
    }
    function check() {
      queued = false;
      const y = Math.max(0, window.scrollY), dy = y - lastY;
      if ((y > LIFT_AFTER_PX) !== top.classList.contains('lift')) top.classList.toggle('lift', y > LIFT_AFTER_PX);
      // ganz oben und bei offenem Menü immer sichtbar
      if (y <= top.offsetHeight || !menu.hidden) { setHidden(false); lastY = y; return; }
      if (dy > SCROLL_JITTER_PX) { setHidden(true); lastY = y; }
      else if (dy < -SCROLL_JITTER_PX) { setHidden(false); lastY = y; }
    }
    root.classList.add('hdr-on'); measure();
    addEventListener('resize', measure);
    top.addEventListener('focusin', () => setHidden(false));     // mit der Tastatur hineinspringen zeigt sie
    addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(check); } }, { passive: true });
    // Beim Laden ohne Animation in den richtigen Zustand
    top.classList.add('noanim'); check();
    requestAnimationFrame(() => requestAnimationFrame(() => top.classList.remove('noanim')));
  }

  /* ---------- Menü oben rechts: Knopf öffnet/schließt, Klick daneben oder Escape schließt.
     "Design" klappt darin die Box mit Design-Karten und Hell/Dunkel auf. */
  function initMenu() {
    const btn = byId('menuBtn'), menu = byId('menu'), dBtn = byId('designBtn'), dBox = byId('designBox');
    function setDesignOpen(open) {
      dBox.hidden = !open;
      dBtn.setAttribute('aria-expanded', String(open));
    }
    function setOpen(open) {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (!open) setDesignOpen(false);
    }
    btn.addEventListener('click', () => setOpen(menu.hidden));
    dBtn.addEventListener('click', () => {
      setDesignOpen(dBox.hidden);
      if (!dBox.hidden) dBox.querySelector('.dcard[aria-checked="true"]')?.focus({ preventScroll: true });
    });
    // Klick daneben schließt; Klicks im Hell-Dialog zählen nicht als "daneben"
    document.addEventListener('click', e => {
      if (!menu.hidden && !e.target.closest('.menuWrap') && !e.target.closest('dialog')) setOpen(false);
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || menu.hidden || document.querySelector('dialog[open]')) return;
      setOpen(false); btn.focus();
    });
  }

  // Dialog öffnen, auch in alten Browsern ohne showModal()
  function openDialog(dlg) {
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  }

  return { initTheme, initHeader, initMenu, openDialog };
})();
