import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { motion, useReducedMotion } from 'motion/react';
import {
  Activity as Pulse, ArrowRight, ArrowUpRight, BatteryCharging, CalendarPlus, Clock, Flame, Footprints,
  HeartPulse, Info, MoonStar, Sparkles, Timer,
} from 'lucide-react';
import { api, type Dashboard, type Day, type Detail, type Plan, type ProfileStats } from './api';
import { sportKey, sportNames, type OpenActivity } from './activity';
import { DetailContent, trendDetail } from './charts';
import { dateText, fmt, hours, shiftDate } from './format';
import { Modal, Result } from './ui';

const STEP_GOAL = 10_000;

const TONES = {
  steps: '#b3d069',
  sleep: '#9aa6bd',
  battery: '#9eb27f',
  averageHr: '#8faeaa',
  restingHr: '#b89ba1',
  calories: '#b8a682',
  hrv: '#aaa0b8',
} as const;

const SLEEP_PHASES = [
  { key: 'deep_seconds', label: 'Глубокий', color: '#7f8ea9' },
  { key: 'light_seconds', label: 'Лёгкий', color: '#9aa7bd' },
  { key: 'rem_seconds', label: 'REM', color: '#aca6c4' },
  { key: 'awake_seconds', label: 'Бодрствование', color: '#bda98a' },
] as const;

const SPORT_EMOJI: Record<string, string> = {
  running: '🏃',
  cycling: '🚴',
  swimming: '🏊',
  training: '🏋️',
  walking: '🚶',
  generic: '🏅',
};

type Tip = {
  date: string;
  value: string;
  note: string;
  avg?: string;
  cta: string;
  color: string;
  phases?: { label: string; value: string; color: string }[];
};

/** Counts a number up to its real value, skipping the animation for reduced-motion users. */
function useCountUp(target: number | null | undefined, duration = 700, delay = 0) {
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState<number | null>(() => (target == null ? null : 0));
  const current = useRef(0);
  useEffect(() => {
    if (target == null) {
      current.current = 0;
      setDisplay(null);
      return;
    }
    if (reduced) {
      current.current = target;
      setDisplay(target);
      return;
    }
    const from = current.current;
    const start = performance.now() + delay;
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = from + (target - from) * eased;
      current.current = next;
      setDisplay(next);
      if (progress < 1) frame = requestAnimationFrame(step);
      else {
        current.current = target;
        setDisplay(target);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, reduced, duration, delay]);
  return display;
}

function average(values: (number | null | undefined)[]) {
  const valid = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
}

function daysWord(count: number) {
  if (count === 1) return '1 день';
  if (count > 1 && count < 5) return `${count} дня`;
  return `${count} дней`;
}

function plural(count: number, one: string, few: string, many: string) {
  const abs = Math.abs(Math.round(count)) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

const stepsWord = (count: number) => plural(count, 'шаг', 'шага', 'шагов');

/** Bar height as a percentage of the series maximum; missing/zero values stay tiny but visible. */
function barHeight(value: number | null | undefined, max: number, floor: number) {
  if (value == null) return 6;
  if (value <= 0) return 3;
  return Math.max(floor, Math.min(100, value / max * 100));
}

const fullDate = (date: string) => dateText(date, { day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = (date: string) => dateText(date, { day: '2-digit', month: '2-digit', year: 'numeric' });

type Spark = { path: string; area: string; last: { x: number; y: number } | null; count: number };

/** Builds an SVG sparkline from a daily series, keeping gaps for null values. */
function buildSpark(values: (number | null | undefined)[]): Spark {
  const width = 160;
  const height = 40;
  const pad = 5;
  const points = values.map((value, index) => ({
    index,
    value: typeof value === 'number' && Number.isFinite(value) ? value : null,
  }));
  const numbers = points.flatMap(point => (point.value == null ? [] : [point.value]));
  if (!numbers.length) return { path: '', area: '', last: null, count: 0 };
  let min = Math.min(...numbers);
  let max = Math.max(...numbers);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const x = (index: number) => (points.length <= 1 ? width / 2 : (index / (points.length - 1)) * width);
  const y = (value: number) => pad + (1 - (value - min) / (max - min)) * (height - pad * 2);
  const segments: { x: number; y: number }[][] = [];
  let segment: { x: number; y: number }[] = [];
  let last: { x: number; y: number } | null = null;
  for (const point of points) {
    if (point.value == null) {
      if (segment.length) {
        segments.push(segment);
        segment = [];
      }
      continue;
    }
    const next = { x: x(point.index), y: y(point.value) };
    segment.push(next);
    last = next;
  }
  if (segment.length) segments.push(segment);
  const line = (part: { x: number; y: number }[]) =>
    part.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  return {
    path: segments.map(line).join(' '),
    area: segments
      .filter(part => part.length > 1)
      .map(part => `${line(part)} L${part[part.length - 1].x.toFixed(1)},${height} L${part[0].x.toFixed(1)},${height} Z`)
      .join(' '),
    last,
    count: numbers.length,
  };
}

function Sparkline({ id, values, color }: { id: string; values: (number | null | undefined)[]; color: string }) {
  const spark = useMemo(() => buildSpark(values), [values]);
  const gradient = `ov-spark-${id}`;
  if (!spark.count) return <span className="widget-nodata">Нет данных за 30 дней</span>;
  return (
    <span className="widget-spark" aria-hidden="true">
      <svg viewBox="0 0 160 40" preserveAspectRatio="none" role="presentation" focusable="false">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity=".26" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {spark.area && <path className="widget-spark-area" d={spark.area} fill={`url(#${gradient})`} />}
        <path className="widget-spark-line" d={spark.path} pathLength={1} fill="none" stroke={color} strokeWidth="2.2"
          strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {spark.last && <circle className="widget-spark-dot" cx={spark.last.x} cy={spark.last.y} r="2.8" fill={color}
          vectorEffect="non-scaling-stroke" />}
      </svg>
    </span>
  );
}

function ProgressRing({ percent, reduced, label }: { percent: number | null; reduced: boolean | null; label: string }) {
  const gradient = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 70);
    return () => window.clearTimeout(timer);
  }, []);
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const value = Math.max(0, Math.min(100, percent ?? 0));
  const offset = circumference * (1 - (ready || reduced ? value : 0) / 100);
  return (
    <span className="widget-ring" aria-hidden="true">
      <svg viewBox="0 0 84 84" role="presentation" focusable="false">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#bfd873" />
            <stop offset="1" stopColor="#7e9a3f" />
          </linearGradient>
        </defs>
        <circle className="widget-ring-track" cx="42" cy="42" r={radius} />
        <g transform="rotate(-90 42 42)">
          <circle className="widget-ring-fill" cx="42" cy="42" r={radius} stroke={`url(#${gradient})`}
            strokeDasharray={circumference} strokeDashoffset={offset}
            style={{ transition: reduced || !ready ? 'none' : 'stroke-dashoffset 1.1s cubic-bezier(.22,.8,.24,1)' }} />
        </g>
      </svg>
      <span className="widget-ring-label">{label}</span>
    </span>
  );
}

function SleepBar({ day }: { day?: Day }) {
  const parts = SLEEP_PHASES.map(phase => ({ ...phase, seconds: Math.max(0, day?.[phase.key] ?? 0) }));
  const total = parts.reduce((sum, part) => sum + part.seconds, 0);
  if (!total) return <span className="widget-nodata">Нет данных о фазах сна</span>;
  return (
    <span className="widget-sleep-bar" aria-hidden="true">
      {parts.filter(part => part.seconds > 0).map((part, index) => (
        <span key={part.key} className="widget-sleep-seg"
          style={{ flexGrow: part.seconds, background: part.color, animationDelay: `${220 + index * 70}ms` }} />
      ))}
    </span>
  );
}

function Widget({ id, title, icon, featured = false, index, ariaLabel, value, onClick, tip, children }: {
  id: string; title: string; icon: ReactNode; featured?: boolean; index: number; ariaLabel: string;
  value: string | number | null; onClick: () => void; tip: Tip; children: ReactNode;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" className={`widget widget-${id}${featured ? ' widget-featured' : ''}`}
          style={{ animationDelay: `${80 + index * 55}ms` }} data-widget={id} data-value={value ?? ''}
          aria-description={ariaLabel} onClick={onClick}>
          <span className="widget-head">
            <span className="widget-icon" aria-hidden="true">{icon}</span>
            <span className="widget-title">{title}</span>
            <span className="widget-info" aria-hidden="true"><Info size={15} /></span>
          </span>
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="ui-tooltip" side="top" align="center" sideOffset={10} collisionPadding={12}>
          <span className="ui-tooltip-head">
            <span className="ui-tooltip-icon" style={{ color: tip.color }} aria-hidden="true">{icon}</span>
            <span>{title}</span>
          </span>
          <span className="ui-tooltip-date">{tip.date}</span>
          <strong className="ui-tooltip-value">{tip.value}</strong>
          <span className="ui-tooltip-note">{tip.note}</span>
          {tip.phases && (
            <span className="ui-tooltip-phases">
              {tip.phases.map(phase => (
                <span key={phase.label} className="ui-tooltip-phase">
                  <span className="ui-tooltip-phase-dot" style={{ background: phase.color }} aria-hidden="true" />
                  <span>{phase.label}</span>
                  <span className="ui-tooltip-phase-value">{phase.value}</span>
                </span>
              ))}
            </span>
          )}
          {tip.avg && <span className="ui-tooltip-avg">{tip.avg}</span>}
          <span className="ui-tooltip-cta">{tip.cta}<ArrowUpRight size={14} aria-hidden="true" /></span>
          <Tooltip.Arrow className="ui-tooltip-arrow" width={14} height={8} />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Overview({ data, onSleep, onWorkouts, openPlan, light }: {
  data: Dashboard; onSleep: () => void; onWorkouts: () => void; openActivity: OpenActivity; openPlan: (p: Plan) => void;
  light: boolean; revision: number;
}) {
  const reduced = useReducedMotion();
  const [detail, setDetail] = useState<{ title: string; load: (signal: AbortSignal) => Promise<Detail> }>();

  const days = useMemo(() => [...(data.days ?? [])].filter(day => day?.date).sort((a, b) => a.date.localeCompare(b.date)), [data.days]);
  const today = data.today ?? days.find(day => day.date === data.today_date);
  const night = data.last_sleep ?? today;

  const stepsByDate = useMemo(() => new Map(days.map(day => [day.date, day.steps])), [days]);
  const weeklySteps = useMemo(() => Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(data.today_date, index - 6);
    return { date, value: stepsByDate.get(date) ?? null };
  }), [stepsByDate, data.today_date]);
  const calorieBars = useMemo(() => days.slice(-14).map(day => day.calories ?? null), [days]);
  const avgHrSeries = useMemo(() => days.map(day => day.average_hr), [days]);
  const restingHrSeries = useMemo(() => days.map(day => day.resting_hr), [days]);
  const hrvSeries = useMemo(() => days.map(day => day.hrv), [days]);

  const sleepSeconds = night?.sleep_seconds ?? null;
  const sleepScore = night?.sleep_score ?? null;
  const hrvValue = night?.hrv ?? today?.hrv ?? null;
  const hrvDate = night?.date ?? data.today_date;

  const stepsCount = useCountUp(today?.steps ?? null, 800, 100);
  const sleepCount = useCountUp(sleepSeconds == null ? null : Math.round(sleepSeconds / 60), 700, 160);
  const batteryCount = useCountUp(today?.body_battery ?? null, 700, 200);
  const avgHrCount = useCountUp(today?.average_hr ?? null, 700, 240);
  const restingHrCount = useCountUp(today?.resting_hr ?? null, 700, 280);
  const caloriesCount = useCountUp(today?.calories ?? null, 700, 320);
  const hrvCount = useCountUp(hrvValue, 700, 360);

  const stepsPct = today?.steps == null ? null : Math.min(100, Math.round(today.steps / STEP_GOAL * 100));
  const stepsPctCount = stepsCount == null ? null : Math.min(100, stepsCount / STEP_GOAL * 100);
  const stepsText = today?.steps == null ? 'нет данных' : `${fmt(today.steps)} ${stepsWord(today.steps)}`;
  const sleepText = sleepSeconds == null ? 'нет данных' : hours(sleepSeconds);

  const avgSteps7 = average(weeklySteps.map(item => item.value));
  const avgSleep = average(days.map(day => day.sleep_seconds));
  const avgBattery = average(days.map(day => day.body_battery));
  const avgAverageHr = average(days.map(day => day.average_hr));
  const avgRestingHr = average(days.map(day => day.resting_hr));
  const avgCalories = average(days.map(day => day.calories));
  const avgHrv = average(hrvSeries);
  const historyLabel = daysWord(days.length);

  const trend = (key: Exclude<keyof Day, 'date'>, title: string, unit: string, yearly = false) => setDetail({
    title,
    load: async signal => {
      const history = yearly ? await api<ProfileStats>('profile', 'GET', undefined, signal) : await api<Dashboard>('dashboard?days=30', 'GET', undefined, signal);
      const start = 'year' in history ? `${history.year}-01-01` : shiftDate(history.today_date, -29);
      return trendDetail(title, start, yearly ? 366 : 29, {
        id: key, name: title, unit, color: '',
        points: (history.days ?? []).flatMap(day => {
          const value = day[key];
          return value == null ? [] : [{ x: (Date.parse(day.date) - Date.parse(start)) / 1000, y: value }];
        }),
      });
    },
  });

  const upcoming = useMemo(() => {
    const firstDay = [...(data.upcoming_plans ?? [])]
      .filter(plan => !plan.completed && plan.date >= data.today_date)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || a.id - b.id);
    return firstDay.slice(0, 3);
  }, [data.upcoming_plans, data.today_date]);

  const stepsBarsMax = Math.max(1, ...weeklySteps.map(item => item.value ?? 0));
  const calorieBarsMax = Math.max(1, ...calorieBars.map(value => value ?? 0));

  return (
    <div className="overview">
      <Tooltip.Provider delayDuration={130} skipDelayDuration={120}>
        <section className="widgets" aria-labelledby="overview-widgets-title">
          <h2 id="overview-widgets-title" className="ov-sr">Показатели дня</h2>

          <Widget id="steps" title="Шаги сегодня" icon={<Footprints size={17} />} featured index={0}
            ariaLabel={`Шаги сегодня: ${stepsText}${stepsPct == null ? '' : `, ${stepsPct}% от цели 10 000 шагов`}. Открыть годовой тренд шагов.`}
            value={today?.steps ?? null} onClick={() => trend('steps', 'Шаги за год', 'шагов', true)}
            tip={{
              color: TONES.steps, cta: 'Открыть годовой тренд шагов',
              date: `Сегодня · ${fullDate(data.today_date)}`,
              value: today?.steps == null ? 'Нет данных' : `${fmt(today.steps)} ${stepsWord(today.steps)}`,
              note: stepsPct == null ? 'Данные о шагах за сегодня ещё не поступили.' : `${stepsPct}% от цели 10 000 шагов.`,
              avg: avgSteps7 == null ? undefined : `Среднее за 7 дней — ${fmt(avgSteps7)} ${stepsWord(avgSteps7)}.`,
            }}>
            <span className="widget-featured-main">
              <span className="widget-featured-copy">
                <span className="widget-value">{fmt(stepsCount)}<span className="widget-unit">{today?.steps == null ? 'шагов' : stepsWord(today.steps)}</span></span>
                <span className="widget-caption">{stepsPct == null ? 'Нет данных за сегодня' : `${stepsPct}% от 10 000 шагов`}</span>
              </span>
              <ProgressRing percent={stepsPct} reduced={reduced} label={stepsPctCount == null ? '—' : `${Math.round(stepsPctCount)}%`} />
            </span>
            <span className="widget-visual">
              <span className="widget-bars widget-bars-steps" aria-hidden="true">
                {weeklySteps.map((item, index) => (
                  <span key={item.date} className={`widget-bar${item.value == null ? ' is-empty' : ''}${index === 6 ? ' is-today' : ''}`}
                    style={{ height: `${barHeight(item.value, stepsBarsMax, 12)}%`, animationDelay: `${220 + index * 45}ms` }} />
                ))}
              </span>
              <span className="widget-bar-caption" aria-hidden="true">7 дней</span>
            </span>
          </Widget>

          <Widget id="sleep" title="Последний сон" icon={<MoonStar size={17} />} index={1}
            ariaLabel={`Последний сон: ${sleepText}${sleepScore == null ? '' : `, оценка сна ${fmt(sleepScore)} из 100`}. Открыть подробности сна.`}
            value={sleepSeconds} onClick={onSleep}
            tip={{
              color: TONES.sleep, cta: 'Открыть подробности сна',
              date: night ? `Ночь · ${fullDate(night.date)}` : 'Нет данных',
              value: sleepSeconds == null ? 'Нет данных' : hours(sleepSeconds),
              note: sleepScore == null ? 'Оценка сна пока недоступна.' : `Оценка сна ${fmt(sleepScore)} из 100.`,
              avg: avgSleep == null ? undefined : `Среднее за ${historyLabel} — ${hours(Math.round(avgSleep))}.`,
              phases: SLEEP_PHASES.map(phase => ({ label: phase.label, value: hours(night?.[phase.key]), color: phase.color })),
            }}>
            <span className="widget-value">{sleepCount == null ? '—' : hours(sleepCount * 60)}</span>
            <span className="widget-caption">{sleepScore == null ? 'Нет данных о сне' : `Оценка сна ${fmt(sleepScore)} / 100`}</span>
            <span className="widget-visual"><SleepBar day={night} /></span>
          </Widget>

          <Widget id="battery" title="Body Battery" icon={<BatteryCharging size={17} />} index={2}
            ariaLabel={`Body Battery: ${today?.body_battery == null ? 'нет данных' : `${fmt(today.body_battery)} из 100`}. Открыть тренд за 30 дней.`}
            value={today?.body_battery ?? null} onClick={() => trend('body_battery', 'Body Battery', '/ 100')}
            tip={{
              color: TONES.battery, cta: 'Открыть тренд за 30 дней',
              date: `Сегодня · ${fullDate(data.today_date)}`,
              value: today?.body_battery == null ? 'Нет данных' : `${fmt(today.body_battery)} из 100`,
              note: 'Заряд восстановления: 0 — истощение, 100 — полный заряд.',
              avg: avgBattery == null ? undefined : `Среднее за ${historyLabel} — ${fmt(avgBattery)} из 100.`,
            }}>
            <span className="widget-value">{fmt(batteryCount)}<span className="widget-unit">/ 100</span></span>
            <span className="widget-caption">{today?.body_battery == null ? 'Нет данных за сегодня' : 'Заряд на сейчас'}</span>
            <span className="widget-visual">
              <span className="widget-battery" aria-hidden="true">
                <span className="widget-battery-track">
                  <span className="widget-battery-fill" style={{ width: `${today?.body_battery == null ? 0 : Math.max(0, Math.min(100, today.body_battery))}%` }} />
                </span>
                <span className="widget-battery-scale"><span>0</span><span>100</span></span>
              </span>
            </span>
          </Widget>

          <Widget id="average-hr" title="Средняя ЧСС" icon={<HeartPulse size={17} />} index={3}
            ariaLabel={`Средняя ЧСС: ${today?.average_hr == null ? 'нет данных' : `${fmt(today.average_hr)} уд/мин`}. Открыть тренд за 30 дней.`}
            value={today?.average_hr ?? null} onClick={() => trend('average_hr', 'Средняя ЧСС', 'уд/мин')}
            tip={{
              color: TONES.averageHr, cta: 'Открыть тренд за 30 дней',
              date: `Сегодня · ${fullDate(data.today_date)}`,
              value: today?.average_hr == null ? 'Нет данных' : `${fmt(today.average_hr)} уд/мин`,
              note: 'Средняя частота пульса за день по измерениям Garmin.',
              avg: avgAverageHr == null ? undefined : `Среднее за ${historyLabel} — ${fmt(avgAverageHr)} уд/мин.`,
            }}>
            <span className="widget-value">{fmt(avgHrCount)}<span className="widget-unit">уд/мин</span></span>
            <span className="widget-caption">По дневным измерениям</span>
            <span className="widget-visual"><Sparkline id="average-hr" values={avgHrSeries} color={TONES.averageHr} /></span>
          </Widget>

          <Widget id="resting-hr" title="ЧСС в покое" icon={<Pulse size={17} />} index={4}
            ariaLabel={`ЧСС в покое: ${today?.resting_hr == null ? 'нет данных' : `${fmt(today.resting_hr)} уд/мин`}. Открыть тренд за 30 дней.`}
            value={today?.resting_hr ?? null} onClick={() => trend('resting_hr', 'ЧСС в покое', 'уд/мин')}
            tip={{
              color: TONES.restingHr, cta: 'Открыть тренд за 30 дней',
              date: `Сегодня · ${fullDate(data.today_date)}`,
              value: today?.resting_hr == null ? 'Нет данных' : `${fmt(today.resting_hr)} уд/мин`,
              note: 'Пульс в покое — базовый показатель восстановления.',
              avg: avgRestingHr == null ? undefined : `Среднее за ${historyLabel} — ${fmt(avgRestingHr)} уд/мин.`,
            }}>
            <span className="widget-value">{fmt(restingHrCount)}<span className="widget-unit">уд/мин</span></span>
            <span className="widget-caption">Утреннее значение</span>
            <span className="widget-visual"><Sparkline id="resting-hr" values={restingHrSeries} color={TONES.restingHr} /></span>
          </Widget>

          <Widget id="calories" title="Калории" icon={<Flame size={17} />} index={5}
            ariaLabel={`Калории: ${today?.calories == null ? 'нет данных' : `${fmt(today.calories)} ккал`}. Открыть тренд за 30 дней.`}
            value={today?.calories ?? null} onClick={() => trend('calories', 'Калории', 'ккал')}
            tip={{
              color: TONES.calories, cta: 'Открыть тренд за 30 дней',
              date: `Сегодня · ${fullDate(data.today_date)}`,
              value: today?.calories == null ? 'Нет данных' : `${fmt(today.calories)} ккал`,
              note: 'Расход энергии за сегодня по данным Garmin.',
              avg: avgCalories == null ? undefined : `Среднее за ${historyLabel} — ${fmt(avgCalories)} ккал.`,
            }}>
            <span className="widget-value">{fmt(caloriesCount)}<span className="widget-unit">ккал</span></span>
            <span className="widget-caption">Расход за сегодня</span>
            <span className="widget-visual">
              {calorieBars.some(value => value != null) ? (
                <span className="widget-bars widget-bars-calories" aria-hidden="true">
                  {calorieBars.map((value, index) => (
                    <span key={index} className={`widget-bar${value == null ? ' is-empty' : ''}${index === calorieBars.length - 1 ? ' is-today' : ''}`}
                      style={{ height: `${barHeight(value, calorieBarsMax, 10)}%`, animationDelay: `${240 + index * 26}ms` }} />
                  ))}
                </span>
              ) : <span className="widget-nodata">Нет данных за 14 дней</span>}
            </span>
          </Widget>

          <Widget id="hrv" title="Ночной HRV" icon={<Pulse size={17} />} index={6}
            ariaLabel={`Ночной HRV: ${hrvValue == null ? 'нет данных' : `${fmt(hrvValue)} мс`}. Открыть тренд HRV за 30 дней.`}
            value={hrvValue} onClick={() => trend('hrv', 'Ночной HRV', 'мс')}
            tip={{
              color: TONES.hrv, cta: 'Открыть тренд HRV за 30 дней',
              date: `Ночь · ${fullDate(hrvDate)}`,
              value: hrvValue == null ? 'Нет данных' : `${fmt(hrvValue)} мс`,
              note: 'Вариабельность сердечного ритма ночью — показатель восстановления.',
              avg: avgHrv == null ? undefined : `Среднее за ${historyLabel} — ${fmt(avgHrv)} мс.`,
            }}>
            <span className="widget-value">{fmt(hrvCount)}<span className="widget-unit">мс</span></span>
            <span className="widget-caption">{`Ночь ${shortDate(hrvDate)}`}</span>
            <span className="widget-visual"><Sparkline id="hrv" values={hrvSeries} color={TONES.hrv} /></span>
          </Widget>
        </section>

        <motion.section className="upcoming-highlight" aria-labelledby="overview-upcoming-title"
          initial={reduced ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: .5, delay: reduced ? 0 : .18, ease: [0.22, 0.8, 0.24, 1] }}>
          <span className="upcoming-glow" aria-hidden="true" />
          <div className="upcoming-head">
            <div className="upcoming-heading">
              <p className="upcoming-kicker"><Sparkles size={13} aria-hidden="true" /> Следующий шаг</p>
              <h2 id="overview-upcoming-title">Предстоящие тренировки</h2>
            </div>
            {upcoming.length > 0 && (
              <span className="upcoming-count">{upcoming.length} {plural(upcoming.length, 'план', 'плана', 'планов')}</span>
            )}
          </div>

          {upcoming.length > 0 ? (
            <div className="upcoming-list">
              {upcoming.map((plan, index) => {
                const isToday = plan.date === data.today_date;
                const sportKind = sportKey(plan.workout?.sport);
                const isRace = plan.kind === 'race';
                const sport = plan.workout?.sport ? sportNames[sportKind] : isRace ? 'Соревнование' : null;
                const emoji = isRace ? '🏅' : SPORT_EMOJI[sportKind] ?? '🏅';
                const day = plan.date.slice(8, 10).replace(/^0/, '');
                const month = dateText(plan.date, { month: 'short' }).replace('.', '').toUpperCase();
                const timing = `${isToday ? 'сегодня' : dateText(plan.date)}${plan.time ? ` в ${plan.time}` : ''}${plan.minutes ? `, ${plan.minutes} мин` : ''}`;
                return (
                  <button type="button" key={plan.id} className="upcoming-item" onClick={() => openPlan(plan)}
                    style={{ animationDelay: `${260 + index * 70}ms` }} data-sport={sportKind} data-race={isRace ? 'true' : undefined}>
                    <span className="upcoming-date" aria-hidden="true">
                      <span className="upcoming-emoji">{emoji}</span>
                      <strong>{day}</strong><span className="upcoming-month">{month}</span>
                    </span>
                    <span className="upcoming-copy">
                      <span className="upcoming-tags">
                        {index === 0 && <span className="upcoming-tag">Ближайшая</span>}
                        {isToday && <span className="upcoming-tag upcoming-tag-today">Сегодня</span>}
                      </span>
                      <span className="upcoming-title">{plan.title}</span>
                      <span className="upcoming-meta">
                        {plan.time && <span className="upcoming-meta-item"><Clock size={14} aria-hidden="true" />{plan.time}</span>}
                        {!!plan.minutes && <span className="upcoming-meta-item"><Timer size={14} aria-hidden="true" />{plan.minutes} мин</span>}
                        {sport && <span className="upcoming-meta-item"><span className="upcoming-sport-dot" aria-hidden="true" />{sport}</span>}
                      </span>
                    </span>
                    <span className="upcoming-arrow" aria-hidden="true"><ArrowRight size={19} /></span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="upcoming-empty">
              <span className="upcoming-empty-icon" aria-hidden="true"><CalendarPlus size={24} /></span>
              <span className="upcoming-empty-copy">
                <strong>Пока всё спокойно</strong>
                <span>Запланируйте следующую тренировку — она появится здесь.</span>
              </span>
            </div>
          )}

          <div className="upcoming-actions">
            <button type="button" className="upcoming-cta" onClick={onWorkouts}>
              {upcoming.length > 0 ? 'Открыть календарь' : 'Запланировать тренировку'}
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
        </motion.section>
      </Tooltip.Provider>

      {detail && <MetricDialog {...detail} timezone={data.settings.timezone} light={light} close={() => setDetail(undefined)} />}
    </div>
  );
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
