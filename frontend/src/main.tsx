import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';
import { Activity, Dumbbell, LayoutGrid, MoonStar, RefreshCw, Settings2, UserRound, UsersRound } from 'lucide-react';
import { setNonce } from 'get-nonce';
import { api, telegram, useResource, type Activity as ActivityType, type Dashboard, type Detail, type Plan, type Status, type Summary, type CoachingData, type ProfileStats } from './api';
import { ActivityDialog } from './activity';
import { AddWorkoutFab } from './add-workout';
import { Coaching } from './coaching';
import { ProfilePage, SleepPage, calendarPath, type CalendarData } from './dashboard';
import { Overview } from './overview';
import { dateText } from './format';
import { SettingsPage } from './garmin';
import { scrollIntent } from './navigation';
import { ActionButton, Button, editable, KeyboardTools, Result, ReturningTab } from './ui';
import { PlanDialog, PlanEditorDialog, Workouts } from './workouts';
import { newPlan } from './workout-model';
import './styles.css';
import './liquid-glass.css';
import './overview.css';
import './charts.css';
import './heatmap.css';
import './workout.css';
import './sheet.css';
import './workouts.css';

const nonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce;
if (nonce) setNonce(nonce);

const pages = {
  overview: { name: 'Обзор', title: 'Ваш ритм.', icon: LayoutGrid },
  sleep: { name: 'Сон', title: 'Время восстановиться.', icon: MoonStar },
  workouts: { name: 'Тренировки', title: 'Движение вперёд.', icon: Dumbbell },
  coaching: { name: 'Тренер', title: 'Тренируемся вместе.', icon: UsersRound },
  profile: { name: 'Профиль', title: 'Ваш профиль.', icon: UserRound },
  settings: { name: 'Настройки', title: 'Всё под вас.', icon: Settings2 },
} as const;
type Page = keyof typeof pages;
const navPages = (Object.keys(pages) as Page[]).filter(page => page !== 'settings');
const readPage = (): Page => {
  const hash = window.location.hash.slice(1);
  if (Object.hasOwn(pages, hash)) return hash as Page;
  return new URLSearchParams(window.location.search).get('section') === 'coaching' ? 'coaching' : 'overview';
};

function useTelegramTheme() {
  const [light, setLight] = useState(false);
  useEffect(() => {
    const active = telegram();
    const root = document.documentElement;
    const update = () => {
      const inTelegram = !!active?.initData;
      const day = false;
      setLight(day);
      root.dataset.theme = day ? 'light' : 'dark';
      const background = '#060909';
      document.querySelector('meta[name=theme-color]')?.setAttribute('content', background);
      if (inTelegram) {
        if (active?.isVersionAtLeast?.('6.9')) active.setHeaderColor?.(background);
        if (active?.isVersionAtLeast?.('6.1')) active.setBackgroundColor?.(background);
        if (active?.isVersionAtLeast?.('7.10')) active.setBottomBarColor?.(background);
      }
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
    window.visualViewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      events.forEach(event => active?.offEvent?.(event, update));
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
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
        event.target.closest('input, select, textarea, [contenteditable], .chart-section, .heat-scroll, .calendar-stage, .chips, [role=dialog], [role=menu]')) return;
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

function App() {
  const [requested, setPage] = useState(readPage);
  const dashboard = useResource<Dashboard>('dashboard?days=30');
  const data = dashboard.data;
  const [revision, setRevision] = useState(0);
  // Keep tab summaries in this session. Slow requests must not move the
  // planner or unmount the previous page before the next one is ready.
  const profile = useResource<ProfileStats>(data ? 'profile' : undefined, revision);
  const coaching = useResource<CoachingData>(data ? 'coaching' : undefined, revision);
  const summary = useResource<Summary>(data ? 'training-summary' : undefined, revision);
  const calendar = useResource<CalendarData>(data ? calendarPath(Number(data.today_date.slice(0, 4))) : undefined, revision);
  const [shown, setShown] = useState(requested);
  const needed = requested === 'workouts' ? [summary, calendar]
    : requested === 'coaching' ? [coaching]
    : requested === 'profile' ? [profile] : [];
  const waiting = needed.some(resource => resource.data === undefined && !resource.error);
  const page = waiting ? shown : requested;
  const [visited, setVisited] = useState<Set<Page>>(() => new Set());
  useLayoutEffect(() => {
    if (shown === page) return;
    setVisited(previous => previous.has(shown) ? previous : new Set(previous).add(shown));
    setShown(page);
    if (page === 'coaching') coaching.reload();
  }, [shown, page, coaching.reload]);
  const [period, setPeriod] = useState(1);
  const [sleepDate, setSleepDate] = useState('');
  // Fetch Garmin sleep details only after the first visit and retain the chosen night.
  const date = sleepDate || data?.last_sleep?.date || data?.today_date;
  const daily = date && period === 1 && (page === 'sleep' || visited.has('sleep'));
  const night = useResource<Detail>(daily ? `sleep/${date}/detail` : undefined, revision);
  const stages = useResource<Detail>(daily && (data?.watch_delivery.connected || data?.status.demo)
    ? `sleep/${date}/stages` : undefined, revision);
  const light = useTelegramTheme();
  const reduced = useReducedMotion();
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
  const detail = useResource<Dashboard>(period === 7 ? 'dashboard?days=7' : undefined, revision);
  const [status, setStatus] = useState<Status>();
  const [pollError, setPollError] = useState('');
  const [activity, setActivity] = useState<{ activity: ActivityType; path?: string }>();
  const [plan, setPlan] = useState<{ plan: Plan; edit: boolean }>();
  const main = useRef<HTMLElement>(null);
  const scrollPositions = useRef<Partial<Record<Page, number>>>({});
  const previousPage = useRef(page);
  const change = async () => {
    dashboard.reload();
    setRevision(n => n + 1);
    setStatus(undefined);
  };
  const activeStatus = status ?? data?.status;
  const needPoll = activeStatus?.running;
  const reload = dashboard.reload;
  useEffect(() => {
    if (!needPoll) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const next = await api<Status>('status', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(next);
        setPollError('');
        if (!next.running) {
          reload();
          setRevision(n => n + 1);
          return;
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        setPollError(reason instanceof Error ? reason.message : String(reason));
      }
      timer = window.setTimeout(poll, 1500);
    };
    timer = window.setTimeout(poll, 1500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [needPoll, reload]);
  useEffect(() => {
    const handle = () => { setActivity(undefined); setPlan(undefined); setPage(readPage()); };
    window.addEventListener('popstate', handle);
    return () => window.removeEventListener('popstate', handle);
  }, []);
  useLayoutEffect(() => {
    window.scrollTo(0, scrollPositions.current[page] ?? 0);
    if (previousPage.current !== page) main.current?.focus({ preventScroll: true });
    previousPage.current = page;
  }, [page]);
  const navigate = useCallback((next: Page) => {
    if (requested === next) return;
    scrollPositions.current[page] = window.scrollY;
    history.pushState(null, '', next === 'overview' ? '/' : `#${next}`);
    setPage(next);
  }, [page, requested]);
  const hidden = useMobileNav(page, navigate);
  const openActivity = (activity: ActivityType, path?: string) => setActivity({ activity, path });
  const openPlan = (plan: Plan) => setPlan({ plan, edit: false });
  const editPlan = (plan: Plan) => setPlan({ plan, edit: true });
  const settings = () => navigate('settings');
  const workouts = () => navigate('workouts');
  const heading = pages[page];
  const slide = page === 'settings' || previousPage.current === 'settings' ? 0
    : Math.sign(navPages.indexOf(page) - navPages.indexOf(previousPage.current));
  return <>
    <a className="skip-link" href="#main" onClick={event => { event.preventDefault(); main.current?.focus(); }}>К содержанию</a>
    <div className="shell">
      <a className="brand" href="/" onClick={e => { e.preventDefault(); navigate('overview'); }} title="На главную">
        <span className="brand-mark"><Activity aria-hidden size={22} /></span><strong>G-Sign</strong>{data?.status.demo && <span className="demo-tag" title="Пример данных Garmin без подключения аккаунта">Демо</span>}</a>
      <aside className="sidebar">
        <nav ref={nav} id="navigation" aria-label="Разделы" className={hidden ? 'nav-hidden' : ''} inert={hidden}>

          <i aria-hidden className="nav-lens" />
          {navPages.map(key => {
            const item = pages[key], Icon = item.icon;
            return <a key={key} href={key === 'overview' ? '/' : `#${key}`} aria-current={(page === 'settings' ? 'profile' : page) === key ? 'page' : undefined}
              onClick={e => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); navigate(key); } }}>
              <Icon size={20} aria-hidden /><span>{item.name}</span>
            </a>;
          })}
        </nav>
        <div className="side-footer"><span className="status-dot" /><div><strong>Garmin Connect</strong></div></div>
      </aside>
      <main aria-busy={waiting} id="main" className="workspace stack" ref={main} tabIndex={-1}>
        <header className="page-header">
          <div key={page} className="page-copy">
            <p className="eyebrow">{data ? dateText(data.today_date, { day: 'numeric', month: 'long', year: 'numeric' }) : 'Garmin Connect'}</p>
            <h1>{heading.title}</h1>
          </div>
          <div className="sync-block">
            <ActionButton aria-label="Обновить данные" disabled={!activeStatus || activeStatus.running || (!activeStatus.demo && !activeStatus.connected)}
              action={async () => { await api('sync', 'POST', {}); await change(); setStatus(await api<Status>('status')); }}>
              <RefreshCw size={17} aria-hidden className={activeStatus?.running ? 'spin' : ''} />{activeStatus?.running ? 'Синхронизация…' : null}
            </ActionButton>
            {activeStatus && data && <p className="muted text-xs" role="status">{activeStatus.running ? activeStatus.progress || 'Синхронизация…'
              : activeStatus.error ? `Ошибка синхронизации: ${activeStatus.error}`
                : activeStatus.last_sync ? `Обновлено ${new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: data.settings.timezone }).format(new Date(activeStatus.last_sync))}`
                  : 'Подключите Garmin в настройках.'}</p>}
          </div>
        </header>
        {pollError && <p role="alert" className="error">{pollError}</p>}
        <Result query={dashboard}>{value => {
          if (waiting && requested === shown) {
            return <div className="skeleton-card" role="status" aria-label="Загрузка раздела" />;
          }
          const current = { ...value, status: activeStatus ?? value.status };
          return <ReturningTab.Provider value={visited.has(page)}><motion.div key={page} className="stack page-content" data-returning={visited.has(page)} initial={reduced ? false : { opacity: 0, x: slide * 42, y: slide ? 0 : 12 }}
            animate={{ opacity: 1, x: 0, y: 0 }} transition={{ duration: .36, ease: [0.2, 0.7, 0.2, 1] }}>
            {page === 'overview' && <Overview data={current} openPlan={openPlan} onWorkouts={workouts} />}
            {page === 'sleep' && <SleepPage data={period === 1 ? current : {
              ...current, summary: period === 30 ? current.summary : detail.data?.summary ?? { ...current.summary, sleep_seconds: null, hrv: null },
            }} date={date ?? value.today_date} setDate={setSleepDate}
              {...{ period, setPeriod, light, settings, night, stages }} />}
            {page === 'sleep' && period === 7 && detail.error && <div className="stack"><p className="error" role="alert">{detail.error}</p><Button onClick={detail.reload}>Повторить</Button></div>}
            {page === 'workouts' && <Workouts current={calendar} summary={summary} data={current} {...{ revision, openPlan, editPlan, openActivity, change }} />}
            {page === 'coaching' && <Coaching data={current} query={coaching} {...{ change, openActivity, workouts }} />}
            {page === 'profile' && <ProfilePage query={profile} today={value.today_date} {...{ settings, openActivity, revision }} />}
            {page === 'settings' && <SettingsPage data={current} {...{ revision, change }} back={() => navigate('profile')} />}
          </motion.div></ReturningTab.Provider>;
        }}</Result>
        <KeyboardTools />
      </main>
      {data && plan && (plan.edit ? <PlanEditorDialog key={`edit-${plan.plan.id}`} initial={plan.plan} data={data} change={change} close={() => setPlan(undefined)} />
        : <PlanDialog key={plan.plan.id} plan={plan.plan} data={data} {...{ change, openActivity }} edit={editPlan} close={() => setPlan(undefined)} />)}
      {data && activity && <ActivityDialog key={activity.path ?? activity.activity.id} {...activity} timezone={data.settings.timezone}
        plans={data.plans ?? []} demo={data.status.demo} light={light} close={() => setActivity(undefined)} />}
      {data && page !== 'settings' && <AddWorkoutFab
        onWorkout={() => editPlan(newPlan(data.today_date, 'running', 'workout'))}
        onRace={() => editPlan(newPlan(data.today_date, 'running', 'race'))} />}
    </div>
  </>;
}

document.documentElement.dataset.theme = 'dark';
createRoot(document.getElementById('root')!).render(<MotionConfig reducedMotion="user"><App /></MotionConfig>);
