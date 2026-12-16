import { useEffect, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowDown, ArrowUp, ChevronDown, Clock, Copy, Repeat, Route, Target as TargetIcon, Trash2 } from 'lucide-react';
import { api, type Criterion, type Plan, type Step, type Target, type Workout } from './api';
import { sportKey, sportNames } from './activity';
import { fmt } from './format';
import { Button, Field, Form } from './ui';
import { criteria, criterionUnits, durationText, equipment, kinds, newCriterion, newStep, newTarget, paceText,
  sportFields, stepCount, strokes, targets, targetText, targetUnits, template, timedSeconds } from './workout-model';
import { WorkoutBar } from './workout-bar';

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
function plural(n: number, one: string, few: string, many: string) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}
/** «↻ 5 кругов» для бега и «↻ 5 подходов» для силовой; для не-счётчика — как в критерии. */
function repeatLabel(step: Step, sport: string) {
  if (step.repeat.type !== 'count') return `↻ ${durationText(step.repeat)}`;
  const count = step.repeat.value ?? 0;
  const unit = sport === 'training' ? plural(count, 'подход', 'подхода', 'подходов') : plural(count, 'круг', 'круга', 'кругов');
  return `↻ ${count} ${unit}`;
}
function stepExtras(step: Step) {
  const extras: string[] = [];
  if (step.effort != null) extras.push(`RPE ${step.effort}`);
  if (step.weight_kg != null) extras.push(`${step.weight_kg} кг`);
  if (step.tempo) extras.push(`темп ${step.tempo}`);
  if (step.equipment && step.equipment !== 'none') extras.push((equipment as Record<string, string>)[step.equipment] ?? step.equipment);
  return extras;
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

function StepList({ steps, update, sport, depth = 0, selected, select, prefix = '' }: {
  steps: DraftStep[]; update: (steps: DraftStep[]) => void; sport: string; depth?: number; selected?: number; select: (key: number) => void; prefix?: string;
}) {
  const reduced = useReducedMotion();
  function add(kind: string) {
    const step = draftStep(newStep(sport, kind));
    update([...steps, step]);
    select(step.key);
  }
  return <div className={depth ? 'step-list step-children stack' : 'step-list stack'}>
    {steps.map((s, index) => {
      const number = `${prefix}${index + 1}`;
      const open = selected === s.key || hasStep(s.steps, selected);
      const patch = (change: Partial<DraftStep>) => update(steps.map(step => step.key === s.key ? { ...step, ...change } : step));
      const move = (offset: number) => {
        const next = [...steps];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        update(next);
      };
      const children = s.steps ?? [];
      const summary = s.kind === 'repeat'
        ? `${repeatLabel(s, sport)} · ${stepCount(children)} ${plural(stepCount(children), 'этап', 'этапа', 'этапов')}`
        : `${durationText(s.duration)} · ${targetText(s.target)}`;
      return <motion.div key={s.key} layout={reduced ? false : 'position'} className={`step-box wk-kind-${s.kind} ${open ? 'is-open' : ''}`}>
        <div className="step-head">
          <Button className="step-toggle" aria-expanded={open} onClick={() => select(selected === s.key ? -1 : s.key)}>
            <span className="step-number" aria-hidden="true">{number}</span>
            <span className="step-toggle-copy">
              <span className="step-title-row">
                <span className="step-kind">{kinds[s.kind] ?? s.kind}</span>
                <strong className="step-title">{s.name || kinds[s.kind]}</strong>
              </span>
              <span className="step-summary">{summary}</span>
            </span>
            <ChevronDown className="step-chevron" size={18} aria-hidden="true" />
          </Button>
          <div className="actions step-actions">
            <Button className="icon-button step-action" disabled={index === 0} aria-label="Переместить шаг вверх" title="Переместить вверх" onClick={() => move(-1)}>
              <ArrowUp size={16} aria-hidden="true" />
            </Button>
            <Button className="icon-button step-action" disabled={index === steps.length - 1} aria-label="Переместить шаг вниз" title="Переместить вниз" onClick={() => move(1)}>
              <ArrowDown size={16} aria-hidden="true" />
            </Button>
            <Button className="step-copy" onClick={() => { const copy = draftStep(serializeStep(s)); update([...steps.slice(0, index + 1), copy, ...steps.slice(index + 1)]); select(copy.key); }}>
              <Copy size={15} aria-hidden="true" /><span>Копия</span>
            </Button>
            <Button className="icon-button step-action step-delete" tone="danger" aria-label="Удалить шаг" title="Удалить шаг" onClick={() => update(steps.filter(step => step.key !== s.key))}>
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </div>
        </div>
        {open && <div className="step-body stack">
          <div className="form-grid step-fields">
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
          {s.kind === 'repeat' && <div className="step-repeat">
            <div className="step-repeat-head">
              <Repeat size={14} aria-hidden="true" /><span>Вложенные этапы</span>
              <span className="step-repeat-count">{stepCount(children)} {plural(stepCount(children), 'этап', 'этапа', 'этапов')}</span>
            </div>
            <StepList steps={children} update={steps => patch({ steps })} sport={sport} depth={depth + 1} {...{ selected, select }} prefix={`${number}.`} />
          </div>}
        </div>}
      </motion.div>;
    })}
    <div className="chips step-add">
      {Object.entries(kinds).filter(([kind]) => depth < 4 || kind !== 'repeat').map(([kind, label]) =>
        <Button key={kind} onClick={() => add(kind)}>+ {label}</Button>)}
    </div>
  </div>;
}
function hasStep(steps: DraftStep[] | undefined, key: number | undefined): boolean {
  return !!steps?.some(s => s.key === key || hasStep(s.steps, key));
}

const stepKeyOf = (step: Step, path: string) => 'key' in step ? String(step.key) : path;
function findStep(steps: Step[], target: string, prefix = ''): Step | undefined {
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const path = `${prefix}${index}`;
    if (stepKeyOf(step, path) === target) return step;
    const child = findStep(step.steps ?? [], target, `${path}-`);
    if (child) return child;
  }
  return undefined;
}

export function WorkoutPreview({ workout, selectedKey, onSelect, collapsible = false, defaultOpen = false }: {
  workout: Workout; selectedKey?: number; onSelect?: (key: number) => void; collapsible?: boolean; defaultOpen?: boolean;
}) {
  const [selected, setSelected] = useState('');
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  // Без collapsible карта всегда полная; с collapsible по умолчанию свёрнута (defaultOpen — исключение).
  const expanded = !collapsible || (openOverride ?? defaultOpen);
  const first = workout.steps[0];
  const activeKey = (onSelect ? (selectedKey == null ? '' : String(selectedKey)) : selected) || (first ? stepKeyOf(first, '0') : '');
  const active = findStep(workout.steps, activeKey);
  const total = stepCount(workout.steps);
  function choose(key: string) {
    if (onSelect) onSelect(Number(key));
    else setSelected(key);
  }
  function renderSteps(steps: Step[], prefix = '', numberPrefix = ''): ReactNode[] {
    return steps.map((step, index) => {
      const path = `${prefix}${index}`;
      const number = `${numberPrefix}${index + 1}`;
      const key = stepKeyOf(step, path);
      const pressed = activeKey === key;
      const title = step.name || kinds[step.kind] || step.kind;
      if (step.kind === 'repeat') {
        const children = step.steps ?? [];
        const childCount = stepCount(children);
        return <div className={`map-group wk-kind-repeat ${pressed ? 'is-active' : ''}`} key={key}>
          <button type="button" className={`map-card map-repeat-card ${pressed ? 'is-active' : ''}`} aria-pressed={pressed} onClick={() => choose(key)}>
            <span className="map-card-top">
              <span className="map-number">{number}</span>
              <span className="map-kind">{kinds.repeat ?? 'Блок повторений'}</span>
            </span>
            <span className="map-card-title">{title}</span>
            <span className="map-card-meta">
              <span className="map-meta map-meta-repeat"><Repeat size={13} aria-hidden="true" />{repeatLabel(step, workout.sport)}</span>
              {childCount > 0 && <span className="map-meta">{childCount} {plural(childCount, 'этап', 'этапа', 'этапов')}</span>}
            </span>
          </button>
          {children.length > 0 && <div className="map-children" role="group" aria-label={`Вложенные этапы блока ${number}`}>
            {renderSteps(children, `${path}-`, `${number}.`)}
          </div>}
        </div>;
      }
      return <button type="button" key={key} className={`map-card wk-kind-${step.kind} ${pressed ? 'is-active' : ''}`} aria-pressed={pressed} onClick={() => choose(key)}>
        <span className="map-card-top">
          <span className="map-number">{number}</span>
          <span className="map-kind">{kinds[step.kind] ?? step.kind}</span>
        </span>
        <span className="map-card-title">{title}</span>
        <span className="map-card-meta">
          <span className="map-meta"><Clock size={13} aria-hidden="true" />{durationText(step.duration)}</span>
          <span className="map-meta"><TargetIcon size={13} aria-hidden="true" />{targetText(step.target)}</span>
        </span>
      </button>;
    });
  }
  if (!workout.steps.length) return null;
  const hint = !collapsible
    ? (onSelect ? 'Нажмите на этап — шаг откроется в редакторе' : 'Нажмите на этап, чтобы увидеть подробности')
    : expanded
      ? 'Нажмите на этап, чтобы увидеть подробности'
      : 'Пропорциональная полоса этапов — разверните, чтобы увидеть карточки';
  return <div className={`workout-preview stack ${collapsible ? 'is-collapsible' : ''} ${expanded ? 'is-expanded' : 'is-collapsed'}`}>
    <div className="workout-map" data-sport={sportKey(workout.sport)} data-testid="workout-map">
      <div className="workout-map-head">
        <div className="workout-map-title">
          <span className="workout-map-icon" aria-hidden="true"><Route size={18} /></span>
          <div>
            <h3 className="workout-map-heading">Карта тренировки</h3>
            <p className="workout-map-hint">{hint}</p>
          </div>
        </div>
        <div className="workout-map-tools">
          <span className="workout-map-count"><strong>{total}</strong> {plural(total, 'этап', 'этапа', 'этапов')}</span>
          {collapsible && <button type="button" className="workout-map-toggle" aria-expanded={expanded}
            onClick={() => setOpenOverride(!expanded)}>
            {expanded ? 'Свернуть карту' : 'Развернуть карту'}
            <ChevronDown size={16} aria-hidden="true" />
          </button>}
        </div>
      </div>
      <WorkoutBar workout={workout} className="workout-map-bar" showLegend />
      {expanded && <div className="workout-map-list" data-testid="workout-map-list" role="group" aria-label="Схема этапов тренировки">
        {renderSteps(workout.steps)}
      </div>}
    </div>
    {expanded && active && <div className="preview-readout" aria-live="polite">
      <div className="preview-readout-head">
        <span className={`preview-kind wk-kind-${active.kind}`}>{kinds[active.kind] ?? active.kind}</span>
        <strong>{active.name || kinds[active.kind] || active.kind}</strong>
      </div>
      <p className="preview-readout-meta">
        <span>{active.kind === 'repeat' ? repeatLabel(active, workout.sport) : `${durationText(active.duration)} · ${targetText(active.target)}`}</span>
        {stepExtras(active).map(extra => <span className="preview-readout-extra" key={extra}>{extra}</span>)}
      </p>
      {active.notes && <p className="preview-readout-notes">{active.notes}</p>}
    </div>}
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
    <div className="workout-editor">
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
    <div className="split workout-section-head"><h3>Этапы тренировки</h3><span className="pill">{stepCount(workout.steps)} / 100{seconds == null ? '' : ` · ${fmt(seconds / 60)} мин`}</span></div>
    <WorkoutPreview workout={{ ...workout, steps }} selectedKey={selected} onSelect={setSelected} collapsible={false} />
    <StepList steps={steps} update={setSteps} {...{ sport, selected }} select={setSelected} />
    <Field label="Заметки к тренировке"><textarea value={plan.notes} rows={3} maxLength={2000} onChange={e => patch({ notes: e.target.value })} /></Field>
    {!coaching && <Forecast plan={payload} {...{ today, timezone }} />}
    <p className="muted text-sm">Доступность целей и условий зависит от модели часов.</p>
    </div>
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
  const title = <p className="forecast-title">Ориентир для предстоящей тренировки</p>;
  if (result?.body !== body) return <div className="workout-forecast stack" aria-busy="true">
    {title}<p className="muted text-sm">Пересчитываем по вашей истории…</p>
  </div>;
  const estimate = result.estimate;
  if (!estimate?.available) return <div className="workout-forecast stack">
    {title}<p className="muted text-sm">{result.error || estimate?.source}</p>
  </div>;
  const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: timezone });
  const min = Math.max(1, Math.floor(estimate.min_seconds / 60));
  const max = Math.max(min, Math.ceil(estimate.max_seconds / 60));
  return <div className="workout-forecast stack">
    {title}
    <strong>{min === max ? min : `${min}–${max}`} мин</strong>
    <p>{estimate.finish_min && estimate.finish_max ? `Примерный финиш: ${time.format(new Date(estimate.finish_min))}–${time.format(new Date(estimate.finish_max))}`
      : 'Укажите время старта для расчёта финиша.'}</p>
    <p className="muted text-sm">{estimate.source}{estimate.samples ? ` · записей: ${estimate.samples}` : ''}</p>
    {estimate.battery != null && <p>Body Battery сейчас: {fmt(estimate.battery)} / 100</p>}
    {[estimate.battery_note, ...(estimate.notes ?? [])].filter(Boolean).map((note, i) => <p className="muted text-sm" key={i}>{note}</p>)}
  </div>;
}
