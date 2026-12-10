/* Gemeinsam für alle Seiten (index.html, forecast.html, tracker.html):
   Farbschema-Umschalter (Hell nur nach Bestätigung), Kopfzeile, die beim Runterscrollen wegrutscht, und Menü oben rechts.
   Das Farbschema selbst setzt schon ein kleines Skript im <head>, damit beim Laden nichts aufblitzt. */
'use strict';
const Site = (() => {
  const byId = id => document.getElementById(id);
  const root = document.documentElement;
  const THEME_KEY = 'theme';
  const LIGHT_QUESTION = 'Willst du wirklich auf den hellen Modus wechseln?';
  const SCROLL_JITTER_PX = 6;       // kleinere Scroll-Wackler blenden die Kopfzeile weder ein noch aus
  const LIFT_AFTER_PX = 4;          // ab hier bekommt die Kopfzeile einen Schatten

  /* ---------- Farbschema
     onChange: wird nach jedem Wechsel aufgerufen (z. B. um ein Diagramm in den neuen Farben neu zu zeichnen).
     confirmFallback: Browser ohne <dialog> fragen per confirm() statt direkt umzuschalten.
     closeOnBackdrop: Klick neben den Dialog bricht ab. */
  function initTheme({ onChange, confirmFallback = false, closeOnBackdrop = false } = {}) {
    const seg = byId('themeSeg'), dlg = byId('lightDlg');
    function setTheme(theme, save) {
      root.dataset.theme = theme;
      if (save) { try { localStorage.setItem(THEME_KEY, theme); } catch (e) {} }
      seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.th === theme)));
      if (onChange) onChange(theme);
    }
    function askLight() {
      if (typeof dlg.showModal !== 'function') {
        if (!confirmFallback || confirm(LIGHT_QUESTION)) setTheme('light', true);
        return;
      }
      dlg.returnValue = '';
      dlg.showModal();
      byId('lightNo').focus();
    }
    seg.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.dataset.th === root.dataset.theme) return;
      if (b.dataset.th === 'light') askLight(); else setTheme(b.dataset.th, true);
    });
    dlg.addEventListener('close', () => { if (dlg.returnValue === 'yes') setTheme('light', true); });
    if (closeOnBackdrop) dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close('no'); });
    setTheme(root.dataset.theme, false);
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

  /* ---------- Menü oben rechts: Knopf öffnet/schließt, Klick daneben oder Escape schließt */
  function initMenu() {
    const btn = byId('menuBtn'), menu = byId('menu');
    function setOpen(open) {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    }
    btn.addEventListener('click', () => setOpen(menu.hidden));
    // Nach Wahl des Designs schließen (Hell fragt danach noch per Dialog nach)
    byId('themeSeg').addEventListener('click', e => { if (e.target.closest('button')) setOpen(false); });
    document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('.menuWrap')) setOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
  }

  // Dialog öffnen, auch in alten Browsern ohne showModal()
  function openDialog(dlg) {
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  }

  return { initTheme, initHeader, initMenu, openDialog };
})();
