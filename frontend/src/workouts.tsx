import { useState } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Activity as Pulse, Clock3, MapPin, Plus, Trophy } from 'lucide-react';
import { api, deleteResource, downloadFit, useResource, type Activity, type Dashboard, type Plan, type Summary } from './api';
import { ActivityHistory, Sport, sportNames, type OpenActivity } from './activity';
import { Calendar } from './dashboard';
import { FitMessage, Publications, WatchDelivery } from './garmin';
import { dateText, fmt } from './format';
import { Forecast, PlanEditor, WorkoutPreview } from './plan-editor';
import { ActionButton, Button, Card, Confirm, Empty, Field, Fold, Form, Metric, Modal, Pager, Result, Row } from './ui';
import { newPlan } from './workout-model';

export type EditPlan = (plan: Plan) => void;
export function Workouts({ data, revision, openPlan, editPlan, openActivity, change }: {
  data: Dashboard; revision: number; openPlan: EditPlan; editPlan: EditPlan;
  openActivity: OpenActivity; change: () => Promise<unknown>;
}) {
  const summary = useResource<Summary>('training-summary', revision);
  const plans = [...(data.plans ?? [])].sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`) || a.id - b.id);
  const future = plans.filter(p => p.kind !== 'race' && !p.completed && p.date >= data.today_date);
  const past = plans.filter(p => p.kind !== 'race' && (p.completed || p.date < data.today_date)).reverse();
  return <>
    <Result query={summary}>{s => <div className="metrics four">
      <Metric label="Тренировок" value={fmt(s.activities)} hint="Последние 20 записей" icon={<Pulse size={19} />} accent="mint" />
      <Metric label="Дистанция" value={fmt(s.distance / 1000, 1)} unit="км" icon={<MapPin size={19} />} />
      <Metric label="Длительность" value={fmt(s.training_seconds / 60)} unit="мин" icon={<Clock3 size={19} />} />
      <Metric label="Средняя ЧСС" value={fmt(s.training_hr)} unit="уд/мин" hint="Взвешена по длительности" accent="rose" />
    </div>}</Result>
    <div className="overview-columns">
      <Card title="Планировщик" extra={<NewPlanMenu onSelect={(sport, kind) => editPlan(newPlan(data.today_date, sport, kind))} />}>
        <div className="stack"><h3>Предстоящие тренировки</h3><PlanList plans={future} open={openPlan} />
          <h3 className="mt-2">Соревнования</h3><PlanList plans={plans.filter(p => p.kind === 'race')} open={openPlan} />
        </div>
      </Card>
      <Calendar today={data.today_date} {...{ revision, openActivity, openPlan }} />
    </div>
    <ActivityHistory {...{ revision, openActivity }} />
    <Fold title="Прошедшие и выполненные планы"><PlanList plans={past} open={openPlan} /></Fold>
    <Publications connected={data.watch_delivery.connected} {...{ change, revision }} />
  </>;
}
function NewPlanMenu({ onSelect }: { onSelect: (sport: string, kind: string) => void }) {
  return <Menu.Root><Menu.Trigger asChild><Button tone="primary"><Plus size={18} aria-hidden />Новый план</Button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="dropdown" sideOffset={8} align="end">
      {Object.entries(sportNames).map(([key, title]) => <Menu.Item key={key} onSelect={() => onSelect(key, 'workout')}>{title}</Menu.Item>)}
      <Menu.Separator /><Menu.Item onSelect={() => onSelect('running', 'race')}><Trophy size={16} aria-hidden />Соревнование</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
function PlanList({ plans, open }: { plans: Plan[]; open: EditPlan }) {
  const [page, setPage] = useState(0);
  if (!plans.length) return <Empty>Здесь пока нет планов.</Empty>;
  const total = Math.ceil(plans.length / 10);
  const current = Math.min(page, total - 1);
  return <><div className="row-list">{plans.slice(current * 10, current * 10 + 10).map(p =>
    <Row key={p.id} title={p.title} detail={`${dateText(p.date)}${p.time ? ` · ${p.time}` : ''}${p.completed ? ' · Выполнена' : ''}`}
      end={<Sport type={p.workout?.sport} kind={p.kind} />} onClick={() => open(p)} />)}</div>
    <Pager page={current} total={total} onChange={setPage} /></>;
}

export function PlanEditorDialog({ initial, data, close, change }: { initial: Plan; data: Dashboard; close: () => void; change: () => Promise<unknown> }) {
  return <Modal title={initial.id ? 'Редактировать тренировку' : 'Новая тренировка'} close={close} wide>
    <PlanEditor initial={initial} today={data.today_date} timezone={data.settings.timezone} save={async plan => {
      await api(initial.id ? `plans/${initial.id}` : 'plans', initial.id ? 'PUT' : 'POST', plan);
      close();
      await change();
    }} />
  </Modal>;
}

export function PlanDialog({ plan, close, data, edit, openActivity, change }: {
  plan: Plan; close: () => void; data: Dashboard; edit: EditPlan; openActivity: OpenActivity; change: () => Promise<unknown>;
}) {
  const [completion, setCompletion] = useState(false);
  const [notice, setNotice] = useState('');
  const p = data.plans?.find(item => item.id === plan.id) ?? plan;
  const published = data.published_plans?.[p.id];
  return <Modal title={p.title} description={`${dateText(p.date)}${p.time ? ` · ${p.time}` : ''}${p.minutes ? ` · ${p.minutes} мин` : ''}`} close={close} wide>
    <div className="actions"><Sport type={p.workout?.sport} kind={p.kind} />
      {p.coach_id && <span className="pill">Тренер · {data.coaches?.[p.coach_id] ?? p.coach_id}</span>}
      {p.completed && <span className="pill">✓ Выполнена</span>}
    </div>
    {p.workout && <WorkoutPreview workout={p.workout} />}
    {p.notes && <p className="preserve-lines">{p.notes}</p>}
    <Forecast plan={p} today={data.today_date} timezone={data.settings.timezone} />
    {p.workout && data.watch_delivery.connected && <WatchDelivery plan={p} onPublished={change} />}
    {p.workout && !data.watch_delivery.connected && <p className="muted text-sm">Для отправки на часы подключите Garmin Connect в настройках.</p>}
    <div className="actions">
      <Button onClick={() => edit(p)}>Редактировать</Button>
      <Button onClick={() => edit({ ...p, id: 0, date: data.today_date, title: `${p.title} — копия`.slice(0, 120),
        completed: false, completed_activity_id: undefined, coach_id: undefined, assignment_id: undefined })}>Дублировать</Button>
      {p.workout && <ActionButton action={() => downloadFit(p.id)}>Скачать FIT</ActionButton>}
      {p.workout && !data.status.demo && <FitMessage id={p.id} />}
      {p.completed ? <ActionButton action={async () => {
        await api(`plans/${p.id}/completion`, 'PUT', { completed: false, activity_id: '' }); await change();
      }}>Вернуть в планы</ActionButton> : <Button onClick={() => setCompletion(true)}>Отметить выполненной</Button>}
      {p.completed_activity_id && <ActionButton action={async () => {
        openActivity(await api<Activity>(`activities/${encodeURIComponent(p.completed_activity_id!)}`));
      }}>Статистика выполненной тренировки</ActionButton>}
      {published && data.watch_delivery.connected && <Confirm label="Удалить из Garmin"
        title="Локальный план останется. Загруженная на часы копия может потребовать ручного удаления."
        action={async () => {
          const result = await api<{ message: string }>(`plans/${p.id}/garmin`, 'DELETE');
          setNotice(result.message); await change();
        }} />}
      <Confirm label="Удалить план G-Sign" title={published ? 'Публикация останется в Garmin. Её можно удалить в разделе «Публикации Garmin».' : 'Удалить этот план из G-Sign?'}
        action={async () => { await deleteResource(`plans/${p.id}`); close(); await change(); }} />
    </div>
    {notice && <p role="status">{notice}</p>}
    {completion && <Completion plan={p} close={() => setCompletion(false)} change={change} />}
  </Modal>;
}
function Completion({ plan, close, change }: { plan: Plan; close: () => void; change: () => Promise<unknown> }) {
  const query = useResource<Activity[] | null>('activities?days=90');
  return <Modal title="План выполнен" description="Свяжите план с записью Garmin: её фактическое время поможет оценивать будущие тренировки." close={close}>
    <Result query={query}>{activities => <Form submit="Сохранить выполнение" onSubmit={async values => {
      await api(`plans/${plan.id}/completion`, 'PUT', { completed: true, activity_id: String(values.get('activity')) });
      close(); await change();
    }}>
      <Field label="Запись Garmin"><select name="activity" defaultValue={plan.completed_activity_id ?? ''}>
        <option value="">Не связывать с записью</option>{activities?.map(a => <option key={a.id} value={a.id}>{a.date} · {a.name || a.type}</option>)}
      </select></Field>
    </Form>}</Result>
  </Modal>;
}
