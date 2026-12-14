/* Explicit editing controls for mobile WebViews, including iOS numeric keyboards. */
(function () {
  'use strict';
  const tg = window.Telegram?.WebApp;
  const editable = node => node instanceof Element && node.matches('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=button]):not([type=submit]),textarea,select') && !node.disabled && !node.readOnly;
  const bar = document.createElement('div');
  bar.className = 'keyboard-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Ввод данных');
  bar.hidden = true;
  let current = null;
  const button = (text, fn) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('click', fn); bar.append(b); return b;
  };
  function controls() {
    const parent = current?.closest('form,dialog') || document.querySelector('#content') || document.body;
    return [...parent.querySelectorAll('input,textarea,select')].filter(n => editable(n) && n.getClientRects().length > 0);
  }
  function move(delta) {
    const list = controls(), index = list.indexOf(current), next = list[index + delta];
    if (!next) return;
    next.focus({preventScroll: true}); next.scrollIntoView({block: 'center', behavior: 'smooth'});
  }
  const prev = button('← Назад', () => move(-1));
  const next = button('Далее →', () => move(1));
  const done = button('Готово', dismiss); done.classList.add('primary');
  function dismiss() {
    if (editable(document.activeElement)) document.activeElement.blur();
    if (tg?.isVersionAtLeast?.('9.1')) tg.hideKeyboard?.();
    current = null; update();
  }
  function update() {
    const viewport = window.visualViewport;
    const height = viewport?.height || tg?.viewportStableHeight || window.innerHeight;
    const top = viewport?.offsetTop || 0;
    document.documentElement.style.setProperty('--app-visible-height', `${height}px`);
    document.documentElement.style.setProperty('--keyboard-bottom', `${Math.max(0, window.innerHeight - height - top)}px`);
    current = editable(document.activeElement) ? document.activeElement : null;
    document.body.classList.toggle('is-editing', !!current);
    bar.hidden = !current;
    const parent = current?.closest('dialog') || document.body;
    if (bar.parentElement !== parent) parent.append(bar);
    if (current) {
      if (current.tagName === 'INPUT') current.enterKeyHint = 'done';
      const list = controls(), index = list.indexOf(current);
      prev.disabled = index <= 0; next.disabled = index < 0 || index >= list.length - 1;
    }
  }
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', () => requestAnimationFrame(update));
  document.addEventListener('pointerdown', e => {
    if (current && !bar.contains(e.target) && !editable(e.target) && !e.target.closest('label')) dismiss();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && current) { e.preventDefault(); dismiss(); }
    if (e.key === 'Enter' && current?.tagName === 'INPUT') { e.preventDefault(); dismiss(); }
  });
  window.visualViewport?.addEventListener('resize', update);
  window.visualViewport?.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  tg?.onEvent?.('viewportChanged', update);
  document.body.append(bar); update();
})();
