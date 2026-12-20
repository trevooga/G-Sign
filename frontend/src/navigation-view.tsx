import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dumbbell, LayoutGrid, MoonStar, Settings2, UserRound, UsersRound } from 'lucide-react';
import { telegram } from './api';
import { editable } from './ui';
import { scrollIntent } from './navigation';

export const pages = {
  overview: { name: 'Обзор', title: 'Ваш ритм.', icon: LayoutGrid },
  sleep: { name: 'Сон', title: 'Время восстановиться.', icon: MoonStar },
  workouts: { name: 'Тренировки', title: 'Движение вперёд.', icon: Dumbbell },
  coaching: { name: 'Тренер', title: 'Тренируемся вместе.', icon: UsersRound },
  profile: { name: 'Профиль', title: 'Ваш профиль.', icon: UserRound },
  settings: { name: 'Настройки', title: 'Всё под вас.', icon: Settings2 },
} as const;
export type Page = keyof typeof pages;
export const navPages = (Object.keys(pages) as Page[]).filter(page => page !== 'settings');
export const readPage = (): Page => {
  const hash = window.location.hash.slice(1);
  if (Object.hasOwn(pages, hash)) return hash as Page;
  return new URLSearchParams(window.location.search).get('section') === 'coaching' ? 'coaching' : 'overview';
};

export function useTelegramTheme() {
  const light = false;
  useEffect(() => {
    const active = telegram();
    const root = document.documentElement;
    const inTelegram = !!active?.initData;
    root.dataset.theme = 'dark';
    const background = '#060909';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', background);
    if (inTelegram) {
      if (active?.isVersionAtLeast?.('6.9')) active.setHeaderColor?.(background);
      if (active?.isVersionAtLeast?.('6.1')) active.setBackgroundColor?.(background);
      if (active?.isVersionAtLeast?.('7.10')) active.setBottomBarColor?.(background);
    }
    const update = () => {
      for (const edge of ['top', 'left', 'right', 'bottom'] as const) {
        const inset = (active?.safeAreaInset?.[edge] ?? 0) + (active?.contentSafeAreaInset?.[edge] ?? 0);
        root.style.setProperty(`--tg-inset-${edge}`, `${Math.max(0, inset)}px`);
      }
      const visible = window.visualViewport?.height ?? window.innerHeight;
      const viewportTop = window.visualViewport?.offsetTop ?? 0;
      root.style.setProperty('--visible-height', `${Math.min(visible, active?.viewportHeight || visible)}px`);
      root.style.setProperty('--viewport-top', `${Math.max(0, viewportTop)}px`);
      root.style.setProperty('--keyboard-bottom', `${Math.max(0, window.innerHeight - visible - viewportTop)}px`);
    };
    const events = ['themeChanged', 'viewportChanged', 'safeAreaChanged', 'contentSafeAreaChanged'];
    if (active?.initData) {
      active?.ready();
      active?.expand();
      if (active?.isVersionAtLeast?.('7.7')) active.disableVerticalSwipes?.();
      events.forEach(event => active?.onEvent?.(event, update));
    }
    update();
    window.visualViewport?.addEventListener('resize', update);
    // Visual viewport scroll events only affect keyboard offsets.
    const syncKeyboard = () => {
      if (editable(document.activeElement)) update();
    };
    window.visualViewport?.addEventListener('scroll', syncKeyboard);
    window.addEventListener('resize', update);
    return () => {
      events.forEach(event => active?.offEvent?.(event, update));
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', syncKeyboard);
      window.removeEventListener('resize', update);
    };
  }, []);
  return light;
}

function useMobileNav(page: Page, navigate: (next: Page) => void) {
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState(false);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    setHidden(false);
    let previous = window.scrollY, effort = 0, frame = 0, focusFrame = 0;
    let resumeAfter = 0, wasEditing = editable(document.activeElement);
    let swipe: { x: number; y: number; scroll: number } | undefined;
    const media = matchMedia('(max-width: 760px)');
    const paused = () => !media.matches || document.querySelector('[role=dialog], [role=menu]') ||
      editable(document.activeElement) || performance.now() < resumeAfter;
    const resetIntent = () => {
      previous = window.scrollY;
      effort = 0;
    };
    const resize = () => {
      setMobile(media.matches);
      if (wasEditing || performance.now() < resumeAfter) {
        resumeAfter = performance.now() + 250;
        resetIntent();
      }
    };
    const focus = () => {
      const active = editable(document.activeElement);
      setEditing(active);
      if (active !== wasEditing) {
        resumeAfter = performance.now() + 250;
        resetIntent();
      }
      wasEditing = active;
    };
    const scroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const current = window.scrollY;
        if (paused()) {
          effort = 0;
        } else {
          const next = scrollIntent(previous, current, effort);
          effort = next.effort;
          if (next.hidden !== undefined) setHidden(next.hidden);
        }
        previous = current;
      });
    };
    const focusOut = () => {
      cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(focus);
    };
    const startSwipe = (event: TouchEvent) => {
      swipe = undefined;
      if (paused() || event.touches.length !== 1 || !(event.target instanceof Element) ||
        event.target.closest('nav, input, select, textarea, [contenteditable], .chart-plot, .bar-chart, .heat-scroll, .calendar-stage, [role=dialog], [role=menu]')) return;
      const { clientX: x, clientY: y } = event.touches[0];
      swipe = { x, y, scroll: window.scrollY };
    };
    const endSwipe = (event: TouchEvent) => {
      const start = swipe;
      swipe = undefined;
      if (!start || paused() || event.touches.length || Math.abs(window.scrollY - start.scroll) > 8) return;
      const { clientX: x, clientY: y } = event.changedTouches[0];
      const dx = x - start.x;
      const delta = start.y - y;
      if (page !== 'settings' && Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(delta) * 1.7 &&
          start.x > 20 && start.x < window.innerWidth - 20) {
        const next = navPages[navPages.indexOf(page) + (dx < 0 ? 1 : -1)];
        if (next) navigate(next);
        return;
      }
      if (Math.abs(delta) >= 45 && Math.abs(delta) > Math.abs(x - start.x) * 1.4) setHidden(delta > 0);
    };
    const cancelSwipe = () => { swipe = undefined; };
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    media.addEventListener('change', resize);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', focusOut);
    window.addEventListener('touchstart', startSwipe, { passive: true });
    window.addEventListener('touchend', endSwipe, { passive: true });
    window.addEventListener('touchcancel', cancelSwipe);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      media.removeEventListener('change', resize);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', focusOut);
      window.removeEventListener('touchstart', startSwipe);
      window.removeEventListener('touchend', endSwipe);
      window.removeEventListener('touchcancel', cancelSwipe);
    };
  }, [page, navigate]);
  return mobile && (hidden || editing);
}

// Only keyboard navigation needs a focusable landmark. A permanent tabindex
// makes taps on otherwise non-interactive text focus the entire page in WebKit.
export function focusContent(preventScroll = false) {
  const main = document.getElementById('main');
  if (!main) return;
  main.tabIndex = -1;
  main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
  main.focus({ preventScroll });
}

// Scrolling and keyboard visibility should only render the navigation.
export function Navigation({ page, navigate }: { page: Page; navigate: (next: Page) => void }) {
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const menu = nav.current;
    const active = menu?.querySelector<HTMLElement>('a[aria-current]');
    if (!menu || !active) return;
    const position = () => {
      menu.style.setProperty('--lens-x', active.offsetLeft + 'px');
      menu.style.setProperty('--lens-y', active.offsetTop + 'px');
      menu.style.setProperty('--lens-w', active.offsetWidth + 'px');
      menu.style.setProperty('--lens-h', active.offsetHeight + 'px');
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    observer.observe(active);
    return () => observer.disconnect();
  }, [page]);
  const hidden = useMobileNav(page, navigate);
  useEffect(() => {
    const menu = nav.current;
    if (!menu) return;
    // Commit a tap on release in WKWebView, before its synthetic hover/click.
    // Keep native links for keyboard, mouse and assistive technologies.
    let tap: { key: Page; x: number; y: number } | undefined;
    const start = (event: TouchEvent) => {
      tap = undefined;
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      const key = navPages.find(item => item === link?.dataset.page);
      if (!key || event.touches.length !== 1) return;
      const touch = event.touches[0];
      tap = { key, x: touch.clientX, y: touch.clientY };
    };
    const end = (event: TouchEvent) => {
      const origin = tap;
      tap = undefined;
      if (!origin || event.touches.length || !event.cancelable) return;
      const touch = event.changedTouches[0];
      if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 12) return;
      event.preventDefault();
      navigate(origin.key);
    };
    menu.addEventListener('touchstart', start, { passive: true });
    menu.addEventListener('touchend', end, { passive: false });
    return () => {
      menu.removeEventListener('touchstart', start);
      menu.removeEventListener('touchend', end);
    };
  }, [navigate]);
  return <aside className="sidebar">
    <nav ref={nav} id="navigation" aria-label="Разделы" className={hidden ? 'nav-hidden' : ''} inert={hidden}>
      <i aria-hidden className="nav-lens" />
      {navPages.map(key => {
        const item = pages[key], Icon = item.icon;
        return <a key={key} data-page={key} href={key === 'overview' ? '/' : `#${key}`} aria-current={(page === 'settings' ? 'profile' : page) === key ? 'page' : undefined}
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            navigate(key);
            if (e.detail === 0) focusContent(true);
          }}>
          <Icon size={20} aria-hidden /><span>{item.name}</span>
        </a>;
      })}
    </nav>
    <div className="side-footer"><span className="status-dot" /><div><strong>Garmin Connect</strong></div></div>
  </aside>;
}
