import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Activity as Pulse, BatteryCharging, CalendarDays, ChevronLeft, ChevronRight, Flame, Footprints, Heart, MoonStar, Settings2, UserRound } from 'lucide-react';
import { api, useResource, type Activity, type Dashboard, type Day, type Detail, type Plan, type Profile, type ProfileStats } from './api';
import { ActivityRow, Sport, sportKey, type OpenActivity } from './activity';
import { DetailContent, TrendBars, trendDetail } from './charts';
import { activityLevel, dateText, fmt, hours, isoDate, shiftDate } from './format';
import { ActionButton, Button, Card, Empty, Field, Metric, Modal, Result, Row } from './ui';

export function Overview({ data, onSleep, onWorkouts, openActivity, openPlan, light, revision }: {
  data: Dashboard; onSleep: () => void; onWorkouts: () => void; openActivity: OpenActivity; openPlan: (p: Plan) => void;
  light: boolean; revision: number;
}) {
  const [detail, setDetail] = useState<{ title: string; load: (signal: AbortSignal) => Promise<Detail> }>();
  const d = data.today;
  const stepsByDate = new Map(data.days?.map(day => [day.date, day.steps]));
  const weeklySteps = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(data.today_date, index - 6);
    return { date, value: stepsByDate.get(date) ?? null };
  });
  const trend = (key: Exclude<keyof Day, 'date'>, title: string, unit: string, yearly = false) => setDetail({ title,
    load: async signal => {
      const history = yearly ? await api<ProfileStats>('profile', 'GET', undefined, signal) : await api<Dashboard>('dashboard?days=30', 'GET', undefined, signal);
      const start = 'year' in history ? `${history.year}-01-01` : shiftDate(history.today_date, -29);
      return trendDetail(title, start, yearly ? 366 : 29, { id: key, name: title, unit, color: '', points: (history.days ?? []).flatMap(day => {
        const value = day[key];
        return value == null ? [] : [{ x: (Date.parse(day.date) - Date.parse(start)) / 1000, y: value }];
      }) });
    },
  });
  return <>
    <div className="metrics overview-metrics">
      <Metric label="Шаги сегодня" value={fmt(d?.steps)} hint="Дневная активность" accent="mint" icon={<Footprints size={19} />} onClick={() => trend('steps', 'Шаги за доступную историю', 'шагов', true)} />
      <Metric label="Средняя ЧСС" value={fmt(d?.average_hr)} unit="уд/мин" hint="По дневным измерениям" accent="rose" icon={<Heart size={19} />}
        onClick={() => setDetail({ title: 'ЧСС сегодня', load: signal => api(`days/${data.today_date}/detail`, 'GET', undefined, signal) })} />
      <Metric label="Последний сон" value={hours(data.last_sleep?.sleep_seconds)} hint={data.last_sleep?.date ? dateText(data.last_sleep.date) : 'Нет данных'} accent="violet" icon={<MoonStar size={19} />} onClick={onSleep} />
      <Metric label="Body Battery" value={fmt(d?.body_battery)} unit="/ 100" hint="Последнее измерение" accent="mint" icon={<BatteryCharging size={19} />} onClick={() => trend('body_battery', 'Body Battery', '/ 100')} />
      <Metric label="Калории" value={fmt(d?.calories)} unit="ккал" hint="За сегодня" accent="amber" icon={<Flame size={19} />} onClick={() => trend('calories', 'Калории', 'ккал')} />
      <Metric label="ЧСС в покое" value={fmt(d?.resting_hr)} unit="уд/мин" hint="За сегодня" accent="rose" icon={<Pulse size={19} />} onClick={() => trend('resting_hr', 'ЧСС в покое', 'уд/мин')} />
    </div>
    <div className="overview-columns">
      <div className="stack">
        <Card title="Предстоящие тренировки" extra={<CalendarDays size={20} aria-hidden />}>
          {data.upcoming_plans?.length ? data.upcoming_plans.map(p => <Row key={p.id} title={p.title}
            detail={`${p.date === data.today_date ? 'Сегодня' : dateText(p.date)}${p.time ? ` · ${p.time}` : ''}`}
            end={<Sport type={p.workout?.sport} kind={p.kind} />} onClick={() => openPlan(p)} />) : <Empty>Предстоящих тренировок пока нет.</Empty>}
          <div className="mt-4"><Button onClick={onWorkouts}>Открыть тренировки</Button></div>
        </Card>
        {data.last_sleep && <Card title="Последняя ночь" extra={<span className="pill">{dateText(data.last_sleep.date)}</span>}>
          <Row title="Оценка сна" end={`${fmt(data.last_sleep.sleep_score)} / 100`} />
          <Row title="Ночной HRV" end={`${fmt(data.last_sleep.hrv)} мс`} />
          <div className="mt-4"><Button onClick={onSleep}>Подробности сна</Button></div>
        </Card>}
      </div>
      <div className="stack">
        <Card title="Активность за неделю" extra={<span className="pill">Шаги</span>}>
          <TrendBars values={weeklySteps} label="Шаги за неделю" light={light} unit="шагов" />
        </Card>
        <Calendar today={data.today_date} {...{ revision, openActivity, openPlan }} />
      </div>
    </div>
    {detail && <MetricDialog {...detail} timezone={data.settings.timezone} light={light} close={() => setDetail(undefined)} />}
  </>;
}

function MetricDialog({ title, load, timezone, light, close }: {
  title: string; load: (signal: AbortSignal) => Promise<Detail>; timezone: string; light: boolean; close: () => void;
}) {
  const [data, setData] = useState<Detail>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [load, attempt]);
  return <Modal title={title} close={close} wide>
    <Result query={{ data, error, reload: () => { setError(''); setAttempt(n => n + 1); } }}>{value => <DetailContent detail={value} {...{ timezone, light }} />}</Result>
  </Modal>;
}

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const weekday = (date: string) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
export function Calendar({ today, revision, openActivity, openPlan }: { today: string; revision: number; openActivity: OpenActivity; openPlan: (plan: Plan) => void }) {
  const [anchor, setAnchor] = useState(today);
  const [monthly, setMonthly] = useState(false);
  const [selected, setSelected] = useState<string>();
  const reduced = useReducedMotion();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const ignoreClick = useRef(0);
  const [year, month] = anchor.split('-').map(Number);
  const first = monthly ? `${anchor.slice(0, 7)}-01` : shiftDate(anchor, -weekday(anchor));
  const count = monthly ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 7;
  const last = shiftDate(first, count - 1);
  const query = useResource<{ plans: Plan[] | null; activities: Activity[] | null }>(`calendar?from=${first}&to=${last}`, revision);
  function move(delta: number) {
    setAnchor(monthly ? isoDate(new Date(Date.UTC(year, month - 1 + delta, 1))) : shiftDate(anchor, delta * 7));
  }
  return <Card title="Календарь движения" className="calendar-card">
    <div className="calendar-controls stack">
      <div className="chips"><Button aria-pressed={!monthly} onClick={() => setMonthly(false)}>Неделя</Button>
        <Button aria-pressed={monthly} onClick={() => setMonthly(true)}>Месяц</Button>
        <Button onClick={() => setAnchor(today)}>Сегодня</Button></div>
      <div className="split"><Button className="icon-button" aria-label="Предыдущий период" onClick={() => move(-1)}><ChevronLeft size={18} /></Button>
        {monthly ? <input aria-label="Месяц календаря" type="month" value={anchor.slice(0, 7)} onChange={e => { if (e.target.value) setAnchor(`${e.target.value}-01`); }} />
          : <strong className="text-sm">{dateText(first)} — {dateText(last)}</strong>}
        <Button className="icon-button" aria-label="Следующий период" onClick={() => move(1)}><ChevronRight size={18} /></Button></div>
    </div>
    <Result query={query}>{value => {
      const plans = value.plans ?? [];
      const linked = new Set(plans.map(p => p.completed_activity_id));
      const activities = (value.activities ?? []).filter(a => !linked.has(a.id));
      const dayPlans = plans.filter(p => p.date === selected);
      const dayActivities = activities.filter(a => a.date === selected);
      return <>
        <motion.div key={first} className="calendar-grid" initial={reduced ? false : { opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: .18 }}
          onTouchStart={e => { touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }}
          onTouchEnd={e => {
            if (!touch.current) return;
            const dx = e.changedTouches[0].clientX - touch.current.x;
            const dy = e.changedTouches[0].clientY - touch.current.y;
            touch.current = null;
            if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.3) { ignoreClick.current = Date.now() + 350; move(dx < 0 ? 1 : -1); }
          }}>
          {weekdays.map(name => <span className="muted text-xs" key={name}>{name}</span>)}
          {Array.from({ length: weekday(first) }, (_, i) => <span key={`gap-${i}`} />)}
          {Array.from({ length: count }, (_, i) => {
            const day = shiftDate(first, i);
            const events = [
              ...plans.filter(p => p.date === day).map(p => ({ key: `p${p.id}`, name: p.title, sport: p.workout?.sport, kind: p.kind })),
              ...activities.filter(a => a.date === day).map(a => ({ key: `a${a.id}`, name: a.name, sport: a.type, kind: '' })),
            ];
            const names = events.map(event => event.name).filter(Boolean).join(', ');
            return <Button key={day} aria-current={day === today ? 'date' : undefined}
              aria-label={`${dateText(day)} · событий: ${events.length}${names ? ` · ${names}` : ''}`}
              onClick={() => { if (Date.now() >= ignoreClick.current) setSelected(day); }}>
              {Number(day.slice(8))}
              {!!events.length && <span className="calendar-markers" aria-hidden>{events.slice(0, 3).map(event =>
                <span key={event.key} className={`calendar-dot sport-${sportKey(event.sport)} ${event.kind === 'race' ? 'race-dot' : ''}`} title={event.name} />
              )}</span>}
            </Button>;
          })}
        </motion.div>
        {selected && <Modal title={dateText(selected)} close={() => setSelected(undefined)}>
          {!dayPlans.length && !dayActivities.length && <Empty>В этот день нет тренировок.</Empty>}
          {dayPlans.map(p => <Row key={p.id} title={p.title} detail={p.completed ? 'Выполнена' : p.time ?? 'Запланирована'}
            end={<Sport type={p.workout?.sport} kind={p.kind} />} onClick={() => { setSelected(undefined); openPlan(p); }} />)}
          {dayActivities.map(a => <ActivityRow key={a.id} activity={a} onOpen={() => { setSelected(undefined); openActivity(a); }} />)}
        </Modal>}
      </>;
    }}</Result>
  </Card>;
}

export function SleepPage({ data, date, setDate, period, setPeriod, light, settings, revision }: {
  data: Dashboard; date: string; setDate: (date: string) => void; period: number; setPeriod: (period: number) => void;
  light: boolean; settings: () => void; revision: number;
}) {
  const daily = period === 1;
  const hasStages = data.watch_delivery.connected || data.status.demo;
  const night = useResource<Detail>(daily ? `sleep/${date}/detail` : undefined, revision);
  const stages = useResource<Detail>(daily && hasStages ? `sleep/${date}/stages` : undefined, revision);
  const day = night.data?.day ?? stages.data?.day ?? (date === data.last_sleep?.date ? data.last_sleep : data.days?.find(d => d.date === date));
  const days = new Map(data.days?.map(d => [d.date, d.sleep_seconds]));
  const durationValues = Array.from({ length: period }, (_, i) => {
    const date = shiftDate(data.today_date, i - period + 1);
    const seconds = days.get(date);
    return { date, value: seconds == null ? null : seconds / 3600 };
  });
  return <>
    <div className="split"><div className="chips" role="group" aria-label="Период сна">
      {[[1, 'День'], [7, 'Неделя'], [30, 'Месяц']].map(([n, label]) => <Button key={n} aria-pressed={period === n} onClick={() => setPeriod(Number(n))}>{label}</Button>)}
    </div>{daily && <Field label="Дата ночи"><input type="date" value={date} max={data.today_date} onChange={e => { if (e.target.value) setDate(e.target.value); }} /></Field>}</div>
    {daily ? <>
      <div className="metrics four">
        <Metric label="Продолжительность" value={hours(day?.sleep_seconds)} accent="violet" icon={<MoonStar size={19} />} />
        <Metric label="Оценка сна" value={fmt(day?.sleep_score)} unit="/ 100" />
        <Metric label="Глубокий сон" value={hours(day?.deep_seconds)} />
        <Metric label="REM" value={hours(day?.rem_seconds)} />
      </div>
      <Card title="Гипнограмма" extra={<span className="pill">{dateText(date)}</span>}>
        {hasStages ? <Result query={stages}>{detail => <DetailContent key={date} detail={detail} timezone={data.settings.timezone} light={light} />}</Result>
          : <><p className="muted mb-4">Для фаз сна нужна сессия Garmin Connect.</p><Button onClick={settings}>Подключить Garmin Connect</Button></>}
      </Card>
      <Card title="Ночные измерения"><Result query={night}>{detail => <DetailContent key={date} detail={detail} timezone={data.settings.timezone} light={light} />}</Result></Card>
      <Card title="Фазы сна — суммарно">{([['Лёгкий сон', 'light_seconds'], ['Глубокий сон', 'deep_seconds'], ['REM', 'rem_seconds'], ['Бодрствование', 'awake_seconds']] as const)
        .map(([label, key]) => <Row key={key} title={label} end={hours(day?.[key])} />)}</Card>
    </> : <>
      <div className="metrics"><Metric label="Сон в среднем" value={hours(data.summary.sleep_seconds)} /><Metric label="Ночной HRV" value={fmt(data.summary.hrv)} unit="мс" /></div>
      <Card title="Продолжительность сна" extra={<span className="pill">Часы · {period} дней</span>}><TrendBars key={period} values={durationValues} label="Часы сна по дням" light={light} /></Card>
    </>}
  </>;
}

export function Identity({ profile }: { profile: Profile }) {
  const name = profile.name || (profile.username ? `@${profile.username}` : 'Спортсмен G-Sign');
  return <div className="identity"><span className="avatar">{profile.avatar ?
    <img alt="" src={profile.avatar} /> : profile.name ? profile.name.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase() : <UserRound size={28} aria-hidden />}</span>
    <div><strong>{name}</strong><p className="muted">{profile.username && profile.name ? `@${profile.username} · ` : ''}{profile.trainer ? 'Тренер' : 'Спортсмен'}</p></div></div>;
}

export function ProfilePage({ settings, openActivity, revision, today }: { settings: () => void; openActivity: OpenActivity; revision: number; today: string }) {
  const query = useResource<ProfileStats>('profile', revision);
  const [copied, setCopied] = useState(false);
  const [showID, setShowID] = useState(false);
  return <Result query={query}>{stats => <>
    <Card className="profile-hero"><div className="split"><Identity profile={stats.profile} />
      <Button className="icon-button" aria-label="Настройки" onClick={settings}><Settings2 size={21} /></Button></div>
      <div className="profile-id"><span className="muted">Ваш ID</span><code>{stats.profile.id}</code>
        <Button onClick={async () => {
          try { await navigator.clipboard.writeText(stats.profile.id); setCopied(true); }
          catch { setShowID(true); }
        }}>Скопировать ID</Button>{copied && <span role="status">Скопировано</span>}</div>
      {showID && <Modal title="Ваш ID" close={() => setShowID(false)}><code>{stats.profile.id}</code></Modal>}
    </Card>
    <div className="metrics four">
      <Metric label="Всего шагов" value={fmt(stats.steps)} icon={<Footprints size={19} />} accent="mint" />
      <Metric label="Пройдено пешком" value={fmt(stats.walking_meters / 1000, 1)} unit="км" hint="Ходьба и походы" />
      <Metric label="Тренировок" value={fmt(stats.activities)} icon={<Pulse size={19} />} accent="rose" />
      <Metric label="Самая длинная" value={stats.longest.seconds ? hours(stats.longest.seconds) : '—'} hint={stats.longest.name || 'Пока нет записей'}
        onClick={stats.longest.id ? () => openActivity(stats.longest) : undefined} />
    </div>
    <Heatmap initial={stats} revision={revision} today={today} />
    <p className="muted text-sm">Статистика по загруженной истории Garmin{stats.since ? ` с ${dateText(stats.since, { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}.</p>
  </>}</Result>;
}

function Heatmap({ initial, revision, today }: { initial: ProfileStats; revision: number; today: string }) {
  const [year, setYear] = useState(initial.year);
  const [selection, setSelection] = useState('');
  const [focused, setFocused] = useState('');
  const [month, setMonth] = useState('all');
  const query = useResource<ProfileStats>(year === initial.year ? undefined : `profile?year=${year}`, revision);
  const scroll = useRef<HTMLDivElement>(null);
  const data = year === initial.year ? initial : query.data;
  useEffect(() => {
    const container = scroll.current;
    if (!container) return;
    const currentDay = month === 'all' && year === initial.year && container.querySelector(`[data-date="${today}"]`);
    container.scrollLeft = currentDay instanceof HTMLElement ? currentDay.offsetLeft - container.clientWidth * .72 : 0;
  }, [year, initial.year, month, data?.year, today]);
  const start = month === 'all' ? `${year}-01-01` : `${year}-${month}-01`;
  const end = month === 'all' ? `${year}-12-31` : isoDate(new Date(Date.UTC(year, Number(month), 0)));
  const offset = weekday(start);
  const count = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  const weeks = Math.ceil((count + offset) / 7);
  const steps = new Map(data?.days?.map(d => [d.date, d.steps]));
  const tabDate = focused >= start && focused <= end ? focused : today >= start && today <= end ? today : start;
  const ranges = ['Нет данных', '0–2 999', '3 000–6 999', '7 000–9 999', '10 000+'];
  return <Card title="Активность по дням" extra={<span className="pill">Шаги</span>} className="heat-card">
    <div className="split heat-header"><p className="muted">Каждый квадрат — один день.</p><div className="actions">
      <select aria-label="Месяц активности" value={month} onChange={e => { setMonth(e.target.value); setSelection(''); }}>
        <option value="all">Весь год</option>{Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0')).map(m =>
          <option key={m} value={m}>{dateText(`${year}-${m}-01`, { month: 'long' })}</option>)}
      </select>
      <select aria-label="Год активности" value={year} onChange={e => { setYear(Number(e.target.value)); setSelection(''); }}>
        {Array.from({ length: initial.year - 1999 }, (_, i) => initial.year - i).map(y => <option key={y}>{y}</option>)}
      </select>
    </div></div>
    <Result query={data ? { data, reload: query.reload } : query}>{() => <div className="heat-overflow" ref={scroll}>
      <div className="heat-labels" aria-hidden>{weekdays.map(day => <span key={day}>{day}</span>)}</div>
      <div className="heat-weeks" role="group" aria-label={`Дневные значения шагов за ${year} год`}>
        {Array.from({ length: weeks }, (_, w) => {
          const weekStart = shiftDate(start, w * 7 - offset);
          const monthBoundary = w === 0 || Number(weekStart.slice(8)) <= 7;
          return <div className="heat-week" key={weekStart}>
            <span className="heat-month" aria-hidden>{monthBoundary ? dateText(w === 0 ? start : weekStart, { month: 'short' }).replace('.', '') : ''}</span>
            {Array.from({ length: 7 }, (_, j) => {
              const date = shiftDate(weekStart, j);
              if (date < start || date > end) return <span key={date} aria-hidden />;
              const value = steps.get(date);
              const label = `${date} · ${value == null ? 'нет данных' : `${fmt(value)} шагов`}`;
              return <button key={date} type="button" className={`heat-square heat-${activityLevel(value)}`} aria-label={label} title={label}
                onFocus={() => { setFocused(date); setSelection(label); }} onMouseEnter={() => setSelection(label)} onClick={() => setSelection(label)}
                onKeyDown={e => {
                  const delta = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 } as Record<string, number>)[e.key];
                  if (!delta) return;
                  e.preventDefault();
                  const next = shiftDate(date, delta);
                  scroll.current?.querySelector<HTMLButtonElement>(`[data-date="${next}"]`)?.focus();
                }} data-date={date} tabIndex={date === tabDate ? 0 : -1} />;
            })}
          </div>;
        })}
      </div>
    </div>}</Result>
    <p className="heat-selection muted" aria-live="polite">{selection || 'Выберите день, чтобы увидеть количество шагов.'}</p>
    <div className="heat-legend" role="group" aria-label="Легенда активности">{ranges.map((range, i) => <span key={range}><i className={`heat-square heat-${i}`} />{range}</span>)}</div>
  </Card>;
}
