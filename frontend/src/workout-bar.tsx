import type { Criterion, Step, Target, Workout } from './api';
import { durationText, kinds, targetText } from './workout-model';

/** Максимум сегментов полосы: дальше повторы/хвост схлопываются в один сегмент. */
export const WORKOUT_BAR_MAX_SEGMENTS = 40;
/** Запасной темп для distance-этапов без pace-цели: 6:00/км. */
const FALLBACK_PACE_SECONDS = 360;

type Segment = { kind: string; seconds: number; title: string };

function plural(n: number, one: string, few: string, many: string) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

function paceSeconds(target?: Target) {
  if (target?.type === 'pace') {
    const low = target.low ?? target.high;
    const high = target.high ?? target.low;
    if (low != null && high != null) return Math.max(1, (low + high) / 2);
    if (low != null) return Math.max(1, low);
  }
  return FALLBACK_PACE_SECONDS;
}

function finite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function criterionSeconds(criterion: Criterion | undefined, target?: Target): number {
  if (!criterion) return 0;
  const value = finite(criterion.value);
  switch (criterion.type) {
    case 'time': return Math.max(0, value);
    case 'distance': return Math.max(0, (value / 1000) * paceSeconds(target));
    case 'reps': return Math.max(0, value * 4);
    case 'lap': return 60;
    case 'count': return Math.max(0, value * 4);
    default: return 60;
  }
}

/** Оценка длительности шага в секундах: time → сек, distance → км × темп, reps → ×4с, lap → 60с, repeat → дети × count. */
export function stepSeconds(step: Step): number {
  if (step.kind === 'repeat') {
    const children = step.steps ?? [];
    const childTotal = children.reduce((sum, child) => sum + stepSeconds(child), 0);
    if (step.repeat?.type === 'count') {
      const count = Math.min(10000, Math.max(0, Math.round(finite(step.repeat.value))));
      return Math.max(0, childTotal * count);
    }
    return Math.max(0, criterionSeconds(step.repeat, step.target) || childTotal || 60);
  }
  return Math.max(0, criterionSeconds(step.duration, step.target));
}

function repeatLabel(step: Step, sport: string) {
  if (step.repeat.type !== 'count') return `↻ ${durationText(step.repeat)}`;
  const count = step.repeat.value ?? 0;
  const unit = sport === 'training' ? plural(count, 'подход', 'подхода', 'подходов') : plural(count, 'круг', 'круга', 'кругов');
  return `↻ ${count} ${unit}`;
}

function totalText(seconds: number) {
  if (seconds <= 0) return '';
  if (seconds < 60) return `≈ ${Math.max(1, Math.round(seconds))} с`;
  if (seconds < 3600) return `≈ ${Math.max(1, Math.round(seconds / 60))} мин`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return `≈ ${hours} ч${minutes ? ` ${minutes} мин` : ''}`;
}

/** Разворачивает шаги в пропорциональные сегменты; повторы — по кругам. */
export function flattenWorkout(workout: Workout): Segment[] {
  const segments: Segment[] = [];
  // Один слот держим под «хвост», чтобы не превысить WORKOUT_BAR_MAX_SEGMENTS.
  let left = WORKOUT_BAR_MAX_SEGMENTS - 1;
  let overflowSeconds = 0;

  const push = (segment: Segment) => {
    if (left > 0) { left -= 1; segments.push(segment); }
    else overflowSeconds += segment.seconds;
  };

  const walk = (steps: Step[], numberPrefix: string, cycle?: { index: number; total: number }) => {
    steps.forEach((step, index) => {
      const number = `${numberPrefix}${index + 1}`;
      const name = step.name || kinds[step.kind] || step.kind;
      if (step.kind === 'repeat') {
        const children = step.steps ?? [];
        if (!children.length) {
          push({ kind: 'repeat', seconds: stepSeconds(step), title: `${number} ${name} · ${durationText(step.repeat)}` });
          return;
        }
        if (step.repeat?.type === 'count') {
          const count = Math.min(10000, Math.max(0, Math.round(finite(step.repeat.value))));
          if (count <= 0) return;
          const cycleSeconds = children.reduce((sum, child) => sum + stepSeconds(child), 0);
          for (let c = 0; c < count; c++) {
            if (left <= 0) { overflowSeconds += cycleSeconds * (count - c); break; }
            walk(children, `${number}.`, { index: c + 1, total: count });
          }
        } else {
          push({ kind: 'repeat', seconds: stepSeconds(step), title: `${number} ${name} · ${durationText(step.repeat)}` });
        }
        return;
      }
      const cycleSuffix = cycle ? ` · круг ${cycle.index}/${cycle.total}` : '';
      push({ kind: step.kind, seconds: stepSeconds(step), title: `${number} ${name} · ${durationText(step.duration)}${cycleSuffix}` });
    });
  };

  walk(workout.steps, '');
  if (overflowSeconds > 0) {
    segments.push({ kind: 'repeat', seconds: overflowSeconds, title: 'Остальные этапы — свёрнуто для читаемости полосы' });
  }
  return segments;
}

function describeStep(step: Step, number: string, sport: string): string {
  const name = step.name || kinds[step.kind] || step.kind;
  if (step.kind === 'repeat') {
    const children = step.steps ?? [];
    const head = `${number}. ${name} — ${step.repeat?.type === 'count' ? repeatLabel(step, sport) : durationText(step.repeat)}`;
    return children.length
      ? `${head}: ${children.map((child, i) => describeStep(child, `${number}.${i + 1}`, sport)).join('; ')}`
      : head;
  }
  const target = step.target?.type && step.target.type !== 'open' ? `, цель: ${targetText(step.target)}` : '';
  return `${number}. ${name} — ${durationText(step.duration)}${target}`;
}

function describeWorkout(workout: Workout, total: number) {
  const parts = workout.steps.map((step, index) => describeStep(step, String(index + 1), workout.sport));
  const summary = total > 0 ? ` Оценка длительности: ${totalText(total)}.` : '';
  return `Полоса этапов тренировки: ${parts.join('. ')}.${summary}`;
}

export function WorkoutBar({ workout, className = '', showLegend = true }: {
  workout: Workout; className?: string; showLegend?: boolean;
}) {
  const segments = flattenWorkout(workout);
  if (!segments.length) return null;
  const total = segments.reduce((sum, segment) => sum + segment.seconds, 0);
  const legend = [...new Set(segments.map(segment => segment.kind))].map(kind => ({ kind, label: kinds[kind] ?? kind }));
  const summary = totalText(total);
  return <div className={`workout-bar ${className}`.trim()} data-testid="workout-bar">
    <div className="workout-bar-track" data-testid="workout-bar-track" role="img" aria-label={describeWorkout(workout, total)}>
      {segments.map((segment, index) =>
        <span key={`${segment.kind}-${index}`} className={`workout-bar-seg wk-kind-${segment.kind}`} data-kind={segment.kind}
          data-seconds={Math.round(segment.seconds)} style={{ flexGrow: Math.max(segment.seconds, 1), flexBasis: 0 }} title={segment.title} />)}
    </div>
    {(showLegend || summary) && <div className="workout-bar-meta">
      {showLegend && <ul className="workout-bar-legend" aria-label="Обозначения типов этапов">
        {legend.map(item => <li key={item.kind} className="workout-bar-legend-item">
          <span className={`workout-bar-dot wk-kind-${item.kind}`} aria-hidden="true" />{item.label}
        </li>)}
      </ul>}
      {summary && <span className="workout-bar-total">{summary}</span>}
    </div>}
  </div>;
}
