import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';
import { Activity, RefreshCw } from 'lucide-react';
import { setNonce } from 'get-nonce';
import { api, useResource, type Activity as ActivityType, type Dashboard, type Detail, type Plan, type Status, type Summary, type CoachingData, type ProfileStats } from './api';
import { ActivityDialog } from './activity';
import { AddWorkoutFab } from './add-workout';
import { pages, navPages, focusContent, readPage, Navigation, useTelegramTheme, type Page } from './navigation-view';
import { ProfilePage, SleepPage, calendarPath, type CalendarData } from './dashboard';
import { Overview } from './overview';
import { dateText } from './format';
import { SettingsPage } from './garmin';
import { ActionButton, Button, KeyboardTools, Result, ReturningTab } from './ui';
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

const Coaching = lazy(async () => ({ default: (await import('./coaching')).Coaching }));

const nonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce;
if (nonce) setNonce(nonce);

function App() {
  const [page, setPage] = useState(readPage);
  const dashboard = useResource<Dashboard>('dashboard?days=30');
  const data = dashboard.data;
  const [revision, setRevision] = useState(0);
  const [planRevision, setPlanRevision] = useState(0);
  // Warm the main tab resources in parallel. Navigation never waits on a request.
  const profile = useResource<ProfileStats>(data ? 'profile' : undefined, revision);
  const coaching = useResource<CoachingData>(data ? 'coaching' : undefined, revision);
  const summary = useResource<Summary>(data ? 'training-summary' : undefined, revision);
  const calendar = useResource<CalendarData>(data ? calendarPath(Number(data.today_date.slice(0, 4))) : undefined, revision);
  const needed = page === 'workouts' ? [summary, calendar]
    : page === 'coaching' ? [coaching]
    : page === 'profile' ? [profile] : [];
  const waiting = needed.some(resource => resource.data === undefined && !resource.error);
  const previousPage = useRef(page);
  const [visited, setVisited] = useState<Set<Page>>(() => new Set());
  const [period, setPeriod] = useState(1);
  const [sleepDate, setSleepDate] = useState('');
  // Start the two latest-night requests after the initial overview has painted.
  const date = sleepDate || data?.last_sleep?.date || data?.today_date;
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    if (!date || warm) return;
    const timer = window.setTimeout(() => setWarm(true), 650);
    return () => window.clearTimeout(timer);
  }, [date, warm]);
  const daily = date && period === 1 && (warm || page === 'sleep' || visited.has('sleep'));
  const history90 = useResource<ActivityType[] | null>(
    data && (warm || page === 'workouts' || visited.has('workouts')) ? 'activities?days=90' : undefined, revision);
  const night = useResource<Detail>(daily ? `sleep/${date}/detail` : undefined, revision);
  const stages = useResource<Detail>(daily && (data?.watch_delivery.connected || data?.status.demo)
    ? `sleep/${date}/stages` : undefined, revision);
  const light = useTelegramTheme();
  const reduced = useReducedMotion();
  const detail = useResource<Dashboard>(period === 7 ? 'dashboard?days=7' : undefined, revision);
  const [status, setStatus] = useState<Status>();
  const [pollError, setPollError] = useState('');
  const [activity, setActivity] = useState<{ activity: ActivityType; path?: string }>();
  const [plan, setPlan] = useState<{ plan: Plan; edit: boolean }>();
  const scrollPositions = useRef<Partial<Record<Page, number>>>({});
  const changePlans = async () => {
    setPlanRevision(n => n + 1);
    await Promise.all([dashboard.reload(), calendar.reload(), coaching.reload()]);
  };
  const change = async () => {
    setRevision(n => n + 1);
    setStatus(undefined);
    await dashboard.reload();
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
    const previous = previousPage.current;
    previousPage.current = page;
    if (previous === page) return;
    window.scrollTo(0, scrollPositions.current[page] ?? 0);
    if (!visited.has(previous)) setVisited(old => new Set(old).add(previous));
    if (page === 'coaching' && coaching.data) coaching.reload();
  }, [page, visited, coaching.reload, coaching.data]);
  const navigate = useCallback((next: Page) => {
    if (page === next) return;
    scrollPositions.current[page] = window.scrollY;
    history.pushState(null, '', next === 'overview' ? '/' : `#${next}`);
    setPage(next);
  }, [page]);
  const openActivity = (activity: ActivityType, path?: string) => setActivity({ activity, path });
  const openPlan = (plan: Plan) => setPlan({ plan, edit: false });
  const editPlan = (plan: Plan) => setPlan({ plan, edit: true });
  const settings = () => navigate('settings');
  const workouts = () => navigate('workouts');
  const heading = pages[page];
  const slide = page === 'settings' || previousPage.current === 'settings' ? 0
    : Math.sign(navPages.indexOf(page) - navPages.indexOf(previousPage.current));
  return <>
    <a className="skip-link" href="#main" onClick={event => { event.preventDefault(); focusContent(); }}>К содержанию</a>
    <div className="shell">
      <a className="brand" href="/" onClick={e => { e.preventDefault(); navigate('overview'); }} title="На главную">
        <span className="brand-mark"><Activity aria-hidden size={22} /></span><strong>G-Sign</strong>{data?.status.demo && <span className="demo-tag" title="Пример данных Garmin без подключения аккаунта">Демо</span>}</a>
      <Navigation page={page} navigate={navigate} />
      <main aria-busy={waiting} id="main" className="workspace stack">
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
          if (waiting) {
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
            <Suspense fallback={<div className="skeleton-card" role="status" aria-label="Загрузка раздела" />}>
            {page === 'workouts' && <Workouts history90={history90} current={calendar} summary={summary} data={current} revision={revision + planRevision} change={changePlans} {...{ openPlan, editPlan, openActivity }} />}
            {page === 'coaching' && <Coaching data={current} query={coaching} change={changePlans} {...{ openActivity, workouts }} />}
            </Suspense>
            {page === 'profile' && <ProfilePage query={profile} today={value.today_date} {...{ settings, openActivity, revision }} />}
            {page === 'settings' && <SettingsPage mode={coaching} data={current} {...{ revision, change }} back={() => navigate('profile')} />}
          </motion.div></ReturningTab.Provider>;
        }}</Result>
        <KeyboardTools />
      </main>
      {data && plan && (plan.edit ? <PlanEditorDialog key={`edit-${plan.plan.id}`} initial={plan.plan} data={data} change={changePlans} close={() => setPlan(undefined)} />
        : <PlanDialog key={plan.plan.id} plan={plan.plan} data={data} change={changePlans} openActivity={openActivity} edit={editPlan} close={() => setPlan(undefined)} />)}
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
