import type { Criterion, Plan, Step, Target } from './api';

export const kinds: Record<string, string> = {
  warmup: 'Разминка', active: 'Работа', interval: 'Интервал', recovery: 'Восстановление',
  rest: 'Отдых', cooldown: 'Заминка', repeat: 'Блок повторений',
};
export const criteria: Record<string, string> = {
  time: 'По времени', distance: 'По расстоянию', lap: 'До нажатия LAP', calories: 'По калориям',
  hr_below: 'До снижения ЧСС', hr_above: 'До повышения ЧСС', power_below: 'До снижения мощности',
  power_above: 'До повышения мощности', reps: 'Количество повторений',
};
export const targets: Record<string, string> = {
  open: 'Без цели', hr_zone: 'Зона ЧСС', hr_bpm: 'Диапазон ЧСС', hr_percent: '% максимальной ЧСС',
  pace: 'Темп бега', speed: 'Скорость', cadence: 'Каденс', power_watts: 'Мощность, Вт',
  power_zone: 'Зона мощности', power_percent: '% FTP', swim_stroke: 'Стиль плавания',
};
export const criterionUnits: Record<string, string> = {
  time: 'мин', distance: 'м', calories: 'ккал', hr_below: 'уд/мин', hr_above: 'уд/мин',
  power_below: 'Вт', power_above: 'Вт', reps: 'раз', count: 'раз',
};
export const targetUnits: Record<string, string> = {
  pace: 'мин/км', speed: 'км/ч', hr_bpm: 'уд/мин', hr_percent: '%', power_percent: '%', power_watts: 'Вт', cadence: '1/мин',
};
export const strokes = ['Кроль', 'На спине', 'Брасс', 'Баттерфляй', 'Упражнение', 'Смешанный', 'Комплекс'];
export const equipment = { none: 'Без оборудования', swim_fins: 'Ласты', swim_kickboard: 'Доска',
  swim_paddles: 'Лопатки', swim_pull_buoy: 'Колобашка', swim_snorkel: 'Трубка' };
const common = ['time', 'distance', 'lap', 'calories', 'hr_below', 'hr_above'];
const power = ['power_below', 'power_above'];
const heart = ['hr_zone', 'hr_bpm', 'hr_percent'];
const bike = ['power_watts', 'power_zone', 'power_percent', 'cadence', 'speed'];
export const sportFields: Record<string, { duration: string[]; target: string[] }> = {
  running: { duration: [...common, ...power], target: ['open', 'pace', ...heart, ...bike] },
  cycling: { duration: [...common, ...power], target: ['open', ...bike, ...heart] },
  swimming: { duration: ['distance', 'time', 'lap'], target: ['open', 'swim_stroke'] },
  training: { duration: ['reps', 'time', 'lap', 'calories', 'hr_below', 'hr_above'], target: ['open', ...heart] },
  walking: { duration: common, target: ['open', 'speed', ...heart, 'cadence'] },
  generic: { duration: Object.keys(criteria), target: Object.keys(targets).filter(key => key !== 'swim_stroke') },
};

const criterionDefaults: Record<string, number> = {
  time: 300, count: 5, distance: 400, hr_below: 140, hr_above: 140, power_below: 200, power_above: 200, calories: 100, reps: 10,
};
export const newCriterion = (type: string): Criterion => ({ type, value: criterionDefaults[type] });
const targetDefaults: Record<string, [number, number]> = { pace: [300, 360], hr_bpm: [130, 150], speed: [9, 12] };
export function newTarget(type: string): Target {
  if (type.endsWith('_zone')) return { type, zone: 2 };
  if (type === 'swim_stroke') return { type, zone: 0 };
  if (type === 'open') return { type };
  const [low, high] = targetDefaults[type] ?? [50, 80];
  return { type, low, high };
}
export function newStep(sport: string, kind = 'active'): Step {
  const step: Step = { kind, name: '', duration: { type: 'time', value: 300 }, target: { type: 'open' }, repeat: { type: 'count', value: 5 } };
  if (kind === 'repeat') return { ...step, repeat: { type: 'count', value: sport === 'training' ? 3 : 5 },
    steps: [newStep(sport), newStep(sport, 'rest')] };
  if (kind === 'rest' || kind === 'recovery') step.duration.value = 60;
  else if (sport === 'swimming') step.duration = { type: 'distance', value: 200 };
  else if (sport === 'training' && (kind === 'active' || kind === 'interval')) step.duration = { type: 'reps', value: 10 };
  else if (kind === 'warmup') step.duration.value = 600;
  return step;
}
export function newPlan(date: string, sport = 'running', kind = 'workout'): Plan {
  const steps = kind === 'race' ? [{ ...newStep(sport), duration: { type: 'distance', value: 10000 } }]
    : ['warmup', 'repeat', 'cooldown'].map(key => newStep(sport, key));
  return { id: 0, date, title: '', minutes: 0, notes: '', kind, workout: { sport, steps, pool_length: sport === 'swimming' ? 25 : undefined } };
}
export function template(interval: boolean): Step[] {
  if (!interval) return [{ ...newStep('running'), duration: { type: 'time', value: 2400 }, target: { type: 'hr_zone', zone: 2 } }];
  return [newStep('running', 'warmup'), { ...newStep('running', 'repeat'), repeat: { type: 'count', value: 6 }, steps: [
    { ...newStep('running'), name: 'Легко', duration: { type: 'distance', value: 200 }, target: { type: 'hr_zone', zone: 2 } },
    { ...newStep('running', 'interval'), name: 'Ускорение', duration: { type: 'distance', value: 400 }, target: { type: 'pace', low: 240, high: 270 } },
  ] }, { ...newStep('running', 'cooldown'), duration: { type: 'time', value: 600 } }];
}
export function durationText(c: Criterion) {
  if (c.type === 'lap') return 'До LAP';
  return `${c.type === 'time' ? Number(((c.value ?? 0) / 60).toFixed(2)) : c.value ?? '—'} ${criterionUnits[c.type] ?? ''}`;
}
export const paceText = (value: number | undefined) => value == null ? '' : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
export function targetText(t: Target = { type: 'open' }) {
  if (t.type === 'open' || !t.type) return targets.open;
  if (t.type.endsWith('_zone')) return `${targets[t.type]} ${t.zone ?? '—'}`;
  if (t.type === 'swim_stroke') return strokes[t.zone ?? 0];
  if (t.type === 'pace') return `${paceText(t.low)}–${paceText(t.high)} мин/км`;
  return `${targets[t.type] ?? t.type} · ${t.low ?? '—'}–${t.high ?? '—'} ${targetUnits[t.type] ?? ''}`;
}
export function stepCount(steps: Step[]): number {
  return steps.reduce((count, step) => count + 1 + stepCount(step.steps ?? []), 0);
}
export function timedSeconds(steps: Step[]): number | null {
  let seconds = 0;
  for (const step of steps) {
    if (step.kind === 'repeat') {
      if (step.repeat.type !== 'count') return null;
      const child = timedSeconds(step.steps ?? []);
      if (child === null) return null;
      seconds += child * (step.repeat.value ?? 0);
    } else if (step.duration.type === 'time') seconds += step.duration.value ?? 0;
    else return null;
  }
  return seconds;
}
