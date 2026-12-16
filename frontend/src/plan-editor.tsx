import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Flag, Play } from 'lucide-react';
import { api, type Criterion, type Plan, type Step, type Target, type Workout } from './api';
import { sportNames } from './activity';
import { fmt } from './format';
import { Button, Field, Form } from './ui';
import { criteria, criterionUnits, durationText, equipment, kinds, newCriterion, newStep, newTarget, paceText,
  sportFields, stepCount, strokes, targets, targetText, targetUnits, template, timedSeconds } from './workout-model';

type DraftStep = Omit<Step, 'steps'> & { key: number; steps?: DraftStep[] };
let nextStepKey = 0;
function draftStep(step: Step): DraftStep {
  return { ...step, key: ++nextStepKey, steps: step.steps?.map(draftStep) };
}
function serializeStep({ key: _key, steps, ...step }: DraftStep): Step {
  return { ...step, steps: steps?.map(serializeStep) };
}
function options(labels: Record<string, string>, allowed: string[], current: string) {
  return Object.fromEntries([...new Set([...allowed, current])].filter(Boolean).map(key => [key, labels[key] ?? key]));
}
function Select({ label, value, choices, change }: { label: string; value: string | number; choices: Record<string, string>; change: (value: string) => void }) {
  return <Field label={label}><select value={value} onChange={event => change(event.target.value)}>{Object.entries(choices).map(([key, text]) =>
    <option value={key} key={key}>{text}</option>)}</select></Field>;
}
function Numeric({ label, value, change, min = 0, max, step = 'any', required }: { label: string; value?: number; change: (n: number | undefined) => void;
  min?: number; max?: number; step?: string | number; required?: boolean }) {
  return <Field label={label}><input type="number" value={value ?? ''} min={min} max={max} step={step} required={required}
    onChange={event => change(event.target.value === '' ? undefined : event.target.valueAsNumber)} /></Field>;
}

function CriterionFields({ criterion, onChange, sport, repeat = false }: { criterion: Criterion; onChange: (value: Criterion) => void; sport: string; repeat?: boolean }) {
  const available = sportFields[sport].duration;
  const values = repeat ? { ...criteria, count: sport === 'training' ? 'Количество подходов' : 'Количество кругов' } : criteria;
  const allowed = repeat ? ['count', ...available.filter(key => key !== 'lap' && key !== 'reps')] : available;
  const time = criterion.type === 'time';
  const value = criterion.value == null ? undefined : time ? Number((criterion.value / 60).toFixed(6)) : criterion.value;
  return <>
    <Select label={repeat ? 'Условие блока' : 'Когда закончить этап?'} value={criterion.type} choices={options(values, allowed, criterion.type)}
      change={type => onChange(newCriterion(type))} />
    {criterion.type !== 'lap' && <Numeric label={`Значение, ${criterionUnits[criterion.type] ?? ''}`} value={value} min={time ? .016 : 1}
      step={criterion.type === 'reps' || criterion.type === 'count' ? 1 : 'any'} required
      change={n => onChange({ ...criterion, value: n === undefined ? undefined : time ? Number((n * 60).toFixed(4)) : n })} />}
  </>;
}

function PaceInput({ label, value, change }: { label: string; value?: number; change: (n: number | undefined) => void }) {
  const [text, setText] = useState(() => paceText(value));
  return <Field label={label}><input value={text} placeholder="05:30" pattern="[0-9]{1,2}:[0-5][0-9]" required
    onChange={e => {
      setText(e.target.value);
      const match = /^(\d{1,2}):([0-5]\d)$/.exec(e.target.value);
      change(match ? Number(match[1]) * 60 + Number(match[2]) : undefined);
    }} /></Field>;
}
function TargetFields({ target, sport, onChange }: { target: Target; sport: string; onChange: (target: Target) => void }) {
  const type = target.type || 'open';
  const zone = type.endsWith('_zone');
  const choices = type === 'swim_stroke' ? strokes : Array.from({ length: type === 'hr_zone' ? 5 : 7 }, (_, i) => `Зона ${i + 1}`);
  return <>
    <Select label="Что удерживать?" value={type} choices={options(targets, sportFields[sport].target, type)} change={key => onChange(newTarget(key))} />
    {(zone || type === 'swim_stroke') ? <Select label={zone ? 'Зона' : 'Стиль плавания'} value={target.zone ?? (zone ? 2 : 0)}
      choices={Object.fromEntries(choices.map((name, i) => [zone ? i + 1 : i, name]))} change={value => onChange({ ...target, zone: Number(value) })} />
      : type !== 'open' && (['low', 'high'] as const).map((field, i) => {
        const label = `${i === 0 ? 'От' : 'До'}, ${targetUnits[type] ?? ''}`;
        const change = (n: number | undefined) => onChange({ ...target, [field]: n });
        return type === 'pace' ? <PaceInput key={field} {...{ label, change }} value={target[field]} />
          : <Numeric key={field} {...{ label, change }} value={target[field]} min={.1} required />;
      })}
  </>;
}

function StepList({ steps, update, sport, depth = 0, selected, select }: {
  steps: DraftStep[]; update: (steps: DraftStep[]) => void; sport: string; depth?: number; selected?: number; select: (key: number) => void;
}) {
  const reduced = useReducedMotion();
  function add(kind: string) {
    const step = draftStep(newStep(sport, kind));
    update([...steps, step]);
    select(step.key);
  }
  return <div className={depth ? 'step-children stack' : 'stack'}>
    {steps.map((s, index) => {
      const patch = (change: Partial<DraftStep>) => update(steps.map(step => step.key === s.key ? { ...step, ...change } : step));
      const move = (offset: number) => {
        const next = [...steps];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        update(next);
      };
      return <motion.div key={s.key} layout={reduced ? false : 'position'} className={`step-box step-${s.kind}`}>
        <div className="split step-head">
          <Button className="step-toggle" aria-expanded={selected === s.key || hasStep(s.steps, selected)}
            onClick={() => select(selected === s.key ? -1 : s.key)}>
            <strong>{index + 1}. {s.name || kinds[s.kind]}</strong>
            <span className="muted">{s.kind === 'repeat' ? durationText(s.repeat) : `${durationText(s.duration)} · ${targetText(s.target)}`}</span>
          </Button>
          <div className="actions">
            <Button className="icon-button" disabled={index === 0} aria-label="Переместить шаг вверх" onClick={() => move(-1)}>↑</Button>
            <Button className="icon-button" disabled={index === steps.length - 1} aria-label="Переместить шаг вниз" onClick={() => move(1)}>↓</Button>
            <Button onClick={() => { const copy = draftStep(serializeStep(s)); update([...steps.slice(0, index + 1), copy, ...steps.slice(index + 1)]); select(copy.key); }}>Копия</Button>
            <Button className="icon-button" tone="danger" aria-label="Удалить шаг" onClick={() => update(steps.filter(step => step.key !== s.key))}>×</Button>
          </div>
        </div>
        {(selected === s.key || hasStep(s.steps, selected)) && <div className="step-body stack">
          <div className="form-grid">
            <Select label="Тип этапа" value={s.kind} choices={options(kinds, Object.keys(kinds).filter(key => depth < 4 || key !== 'repeat'), s.kind)}
              change={kind => {
                if (kind === s.kind) return;
                patch({ kind, steps: kind === 'repeat' ? [draftStep({ ...serializeStep(s), kind: 'active' })] : undefined });
              }} />
            <Field label={sport === 'training' ? 'Упражнение' : 'Название шага'}><input value={s.name} maxLength={80}
              onChange={e => patch({ name: e.target.value })} /></Field>
            {s.kind === 'repeat' ? <CriterionFields criterion={s.repeat} onChange={repeat => patch({ repeat })} sport={sport} repeat />
              : <>
                <CriterionFields criterion={s.duration} onChange={duration => patch({ duration })} sport={sport} />
                <TargetFields target={s.target} onChange={target => patch({ target })} sport={sport} />
                {(sport === 'training' || !!s.weight_kg || !!s.tempo) && <>
                  <Numeric label="Вес, кг" min={0} max={1000} value={s.weight_kg} change={weight_kg => patch({ weight_kg })} />
                  <Field label="Темп повторения"><input value={s.tempo ?? ''} maxLength={40} placeholder="3–1–1" onChange={e => patch({ tempo: e.target.value })} /></Field>
                </>}
                <Numeric label="Усилие, RPE 1–10" min={1} max={10} step={1} value={s.effort} change={effort => patch({ effort })} />
                {sport === 'swimming' && <Select label="Оборудование" value={s.equipment || 'none'} choices={equipment} change={value => patch({ equipment: value })} />}
              </>}
          </div>
          <Field label="Инструкция на шаге"><textarea rows={2} value={s.notes ?? ''} maxLength={500}
            onChange={e => patch({ notes: e.target.value })} /></Field>
          {s.kind === 'repeat' && <StepList steps={s.steps ?? []} update={steps => patch({ steps })} sport={sport} depth={depth + 1} {...{ selected, select }} />}
        </div>}
      </motion.div>;
    })}
    <div className="chips">
      {Object.entries(kinds).filter(([kind]) => depth < 4 || kind !== 'repeat').map(([kind, label]) =>
        <Button key={kind} onClick={() => add(kind)}>+ {label}</Button>)}
    </div>
  </div>;
}
function hasStep(steps: DraftStep[] | undefined, key: number | undefined): boolean {
  return !!steps?.some(s => s.key === key || hasStep(s.steps, key));
}

export function WorkoutPreview({ workout, selectedKey, onSelect }: {
  workout: Workout; selectedKey?: number; onSelect?: (key: number) => void;
}) {
  const [selected, setSelected] = useState('');
  const keyOf = (step: Step, path: string) => 'key' in step ? String(step.key) : path;
  const activeKey = (onSelect ? selectedKey?.toString() : selected) || (workout.steps[0] && keyOf(workout.steps[0], '0'));
  let active: Step | undefined;
  function segments(steps: Step[], prefix = '') {
    return steps.map((step, index) => {
      const path = `${prefix}${index}`;
      const key = keyOf(step, path);
      if (activeKey === key) active = step;
      return <div className={`segment segment-${step.kind}`} key={key}>
        <Button aria-pressed={activeKey === key} onClick={() => onSelect ? onSelect(Number(key)) : setSelected(key)}>
          {step.name || kinds[step.kind]} <small>{durationText(step.kind === 'repeat' ? step.repeat : step.duration)}</small>
        </Button>
        {!!step.steps?.length && <div className="segments nested">{segments(step.steps, `${path}-`)}</div>}
      </div>;
    });
  }
  const course = segments(workout.steps);
  if (!course.length) return null;
  return <div className="workout-preview stack"><div className="segments" role="group" aria-label="Схема этапов тренировки">
    <span className="course-marker"><Play size={13} aria-hidden />Старт</span>
    {course}
    <span className="course-marker"><Flag size={14} aria-hidden />Финиш</span>
  </div>
    {active && <div className="preview-readout"><strong>{active.name || kinds[active.kind]}</strong>
      <p className="muted">{active.kind === 'repeat' ? `Повторение · ${durationText(active.repeat)}` : `${durationText(active.duration)} · ${targetText(active.target)}`}</p>
      {active.notes && <p>{active.notes}</p>}</div>}
  </div>;
}

export function PlanEditor({ initial, today, timezone, save, coaching = false }: {
  initial: Plan; today: string; timezone: string; save: (plan: Plan) => Promise<void>; coaching?: boolean;
}) {
  const [plan, setPlan] = useState(initial);
  const [sport, setSport] = useState(initial.workout?.sport ?? 'running');
  const [pool, setPool] = useState(initial.workout?.pool_length || 25);
  const [steps, setSteps] = useState(() => (initial.workout?.steps ?? [
    { ...newStep('running'), duration: { type: 'time', value: initial.minutes * 60 } },
  ]).map(draftStep));
  const [selected, setSelected] = useState<number>();
  const patch = (change: Partial<Plan>) => setPlan(p => ({ ...p, ...change }));
  const workout: Workout = { sport, steps: steps.map(serializeStep), pool_length: sport === 'swimming' ? pool : undefined };
  const seconds = timedSeconds(workout.steps);
  const payload = { ...plan, workout, minutes: plan.minutes || (seconds == null ? 0 : Math.min(1440, Math.ceil(seconds / 60))) };
  return <Form submit={initial.id && !coaching ? 'Сохранить изменения' : coaching ? 'Отправить предложение' : 'Сохранить тренировку'} onSubmit={() => save(payload)}>
    <div className="form-grid">
      <Field label="Название"><input value={plan.title} required maxLength={120} onChange={e => patch({ title: e.target.value })} /></Field>
      <Field label="Дата"><input type="date" value={plan.date} required onChange={e => patch({ date: e.target.value })} /></Field>
      <Field label="Время (необязательно)"><input type="time" value={plan.time ?? ''} onChange={e => patch({ time: e.target.value })} /></Field>
      <Select label="Вид спорта" value={sport} choices={sportNames} change={setSport} />
      <Select label="Тип события" value={plan.kind || 'workout'} choices={{ workout: 'Тренировка', race: 'Соревнование' }} change={kind => patch({ kind })} />
      <Numeric label="Ожидаемая длительность, мин" value={plan.minutes || undefined} max={1440} step={1} change={minutes => patch({ minutes: minutes ?? 0 })} />
      {sport === 'swimming' && <Numeric label="Длина бассейна, м" value={pool} min={1} max={150} change={n => setPool(n ?? 0)} required />}
    </div>
    {sport === 'running' && <div className="chips"><span className="muted">Шаблоны</span>
      <Button onClick={() => { setSteps(template(true).map(draftStep)); if (!plan.title) patch({ title: 'Интервалы 200 / 400' }); }}>200 м легко / 400 м быстро</Button>
      <Button onClick={() => setSteps(template(false).map(draftStep))}>Ровный бег в зоне 2</Button>
    </div>}
    <div className="split"><h3>Этапы тренировки</h3><span className="pill">{stepCount(workout.steps)} / 100{seconds == null ? '' : ` · ${fmt(seconds / 60)} мин`}</span></div>
    <WorkoutPreview workout={{ ...workout, steps }} selectedKey={selected} onSelect={setSelected} />
    <StepList steps={steps} update={setSteps} {...{ sport, selected }} select={setSelected} />
    <Field label="Заметки к тренировке"><textarea value={plan.notes} rows={3} maxLength={2000} onChange={e => patch({ notes: e.target.value })} /></Field>
    {!coaching && <Forecast plan={payload} {...{ today, timezone }} />}
    <p className="muted text-sm">Доступность целей и условий зависит от модели часов.</p>
  </Form>;
}

type Estimate = { available: boolean; source: string; min_seconds: number; max_seconds: number; finish_min?: string;
  finish_max?: string; samples?: number; battery?: number | null; battery_note?: string; notes?: string[] };
export function Forecast({ plan, today, timezone }: { plan: Plan; today: string; timezone: string }) {
  const body = plan.workout?.sport === 'training' || plan.completed || plan.date < today ? '' : JSON.stringify(plan);
  const [result, setResult] = useState<{ body: string; estimate?: Estimate; error?: string }>();
  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api<Estimate>('plans/forecast', 'POST', JSON.parse(body), controller.signal)
        .then(estimate => { if (!controller.signal.aborted) setResult({ body, estimate }); })
        .catch(reason => { if (!controller.signal.aborted) setResult({ body, error: reason.message }); });
    }, 550);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [body]);
  if (!body) return null;
  if (result?.body !== body) return <p className="muted text-sm">Пересчитываем по вашей истории…</p>;
  const estimate = result.estimate;
  if (!estimate?.available) return <p className="muted text-sm">{result.error || estimate?.source}</p>;
  const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: timezone });
  const min = Math.max(1, Math.floor(estimate.min_seconds / 60));
  const max = Math.max(min, Math.ceil(estimate.max_seconds / 60));
  return <div className="forecast stack">
    <p className="muted text-sm">Ориентир для предстоящей тренировки</p>
    <strong>{min === max ? min : `${min}–${max}`} мин</strong>
    <p>{estimate.finish_min && estimate.finish_max ? `Примерный финиш: ${time.format(new Date(estimate.finish_min))}–${time.format(new Date(estimate.finish_max))}`
      : 'Укажите время старта для расчёта финиша.'}</p>
    <p className="muted text-sm">{estimate.source}{estimate.samples ? ` · записей: ${estimate.samples}` : ''}</p>
    {estimate.battery != null && <p>Body Battery сейчас: {fmt(estimate.battery)} / 100</p>}
    {[estimate.battery_note, ...(estimate.notes ?? [])].filter(Boolean).map((note, i) => <p className="muted text-sm" key={i}>{note}</p>)}
  </div>;
}
