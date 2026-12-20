import { useState } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Activity as Pulse, BarChart3, CheckCircle2, ChevronRight, Clock3, CloudOff, Copy, Download, MapPin, MoreHorizontal, Pencil, RotateCcw, Send, Trash2 } from 'lucide-react';
import { api, deleteResource, downloadFit, useResource, type Activity, type Dashboard, type Plan, type Resource, type Summary } from './api';
import { ActivityHistory, Sport, sportEmoji, sportKey, type OpenActivity } from './activity';
import { Calendar, type CalendarData } from './dashboard';
import { Publications, WatchDelivery } from './garmin';
import { dateText, fmt } from './format';
import { Forecast, PlanEditor, WorkoutPreview } from './plan-editor';
import { ActionButton, Button, Card, Empty, Field, Form, Metric, Modal, Pager, Result } from './ui';

export type EditPlan = (plan: Plan) => void;
export function Workouts({ data, revision, openPlan, openActivity, change, current, summary, history90 }: {
  history90: Resource<Activity[] | null>;
  current: Resource<CalendarData>; summary: Resource<Summary>;
  data: Dashboard; revision: number; openPlan: EditPlan; editPlan: EditPlan;
  openActivity: OpenActivity; change: () => Promise<unknown>;
}) {
  const month = data.today_date.slice(0, 7);
  const completed = current.data?.activities?.filter(a => a.date.startsWith(month)).length;
  const plans = [...(data.plans ?? [])].sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`) || a.id - b.id);
  const future = plans.filter(p => p.kind !== 'race' && !p.completed && p.date >= data.today_date);
  const races = plans.filter(p => p.kind === 'race' && !p.completed && p.date >= data.today_date);
  return <>
    <Result query={summary}>{s => <div className="metrics four">
      <Metric label="Тренировок" value={current.data ? fmt(completed ?? 0) : '—'} hint="В этом месяце" icon={<Pulse size={19} />} accent="mint" />
      <Metric label="Дистанция" value={fmt(s.distance / 1000, 1)} unit="км" icon={<MapPin size={19} />} />
      <Metric label="Длительность" value={fmt(s.training_seconds / 60)} unit="мин" icon={<Clock3 size={19} />} />
      <Metric label="Средняя ЧСС" value={fmt(s.training_hr)} unit="уд/мин" hint="Взвешена по длительности" accent="rose" />
    </div>}</Result>
    <div className="overview-columns">
      <Card title="Планировщик">
        <div className="stack"><h3>Предстоящие тренировки</h3><PlanList plans={future} open={openPlan} />
          <h3 className="mt-2">Соревнования</h3><PlanList plans={races} open={openPlan} />
        </div>
      </Card>
      <Calendar current={current} today={data.today_date} {...{ revision, openActivity, openPlan }} />
    </div>
    <ActivityHistory {...{ revision, openActivity, history90 }} plans={plans} />
    <Publications connected={data.watch_delivery.connected} {...{ change, revision }} />
  </>;
}

function PlanList({ plans, open }: { plans: Plan[]; open: (plan: Plan) => void }) {
  const [page, setPage] = useState(0);
  if (!plans.length) return <Empty>Здесь пока нет планов.</Empty>;
  const total = Math.ceil(plans.length / 10);
  const current = Math.min(page, total - 1);
  return <><div className="plan-list">{plans.slice(current * 10, current * 10 + 10).map(p =>
    <PlanCard key={p.id} plan={p} onOpen={() => open(p)} />)}</div>
    <Pager page={current} total={total} onChange={setPage} /></>;
}

function PlanCard({ plan, onOpen }: { plan: Plan; onOpen: () => void }) {
  const key = plan.kind === 'race' ? 'generic' : sportKey(plan.workout?.sport ?? '');
  return <button type="button" className={`plan-card${plan.kind === 'race' ? ' is-race' : ''}`} data-sport={key} onClick={onOpen}>
    <span className="plan-card-emoji" aria-hidden="true">{sportEmoji(plan.workout?.sport, plan.kind)}</span>
    <span className="plan-card-main">
      <span className="plan-card-title">{plan.title}</span>
      <span className="plan-card-meta">{dateText(plan.date)}{plan.time ? ` · ${plan.time}` : ''}{plan.completed ? ' · Выполнена' : ''}</span>
    </span>
    <Sport type={plan.workout?.sport} kind={plan.kind} />
    <ChevronRight className="plan-card-chevron" size={18} aria-hidden />
  </button>;
}

export function PlanEditorDialog({ initial, data, close, change }: { initial: Plan; data: Dashboard; close: () => void; change: () => Promise<unknown> }) {
  return <Modal title={initial.id ? 'Редактировать тренировку' : 'Новая тренировка'} close={close} wide>
    <PlanEditor initial={initial} today={data.today_date} timezone={data.settings.timezone} save={async plan => {
      await api(initial.id ? `plans/${initial.id}` : 'plans', initial.id ? 'PUT' : 'POST', { ...plan, version: initial.version ?? 0 });
      close();
      await change();
    }} />
  </Modal>;
}

export function PlanDialog({ plan, close, data, edit, openActivity, change }: {
  plan: Plan; close: () => void; data: Dashboard; edit: EditPlan; openActivity: OpenActivity; change: () => Promise<unknown>;
}) {
  const [completion, setCompletion] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [confirm, setConfirm] = useState<'garmin' | 'delete' | null>(null);
  const [notice, setNotice] = useState('');
  const p = data.plans?.find(item => item.id === plan.id) ?? plan;
  const published = data.published_plans?.[p.id];
  const state = data.publication_states?.[p.id];
  const label = state ? {
    unknown: 'Публикация в Garmin не подтверждена', outdated: 'В Garmin другая версия',
    published: 'В библиотеке Garmin', scheduled: 'В календаре Garmin', queued: 'Отправлено в очередь Garmin',
  }[state] : published ? 'В Garmin' : '';
  const run = async (action: () => Promise<unknown>) => {
    setNotice('');
    try { await action(); } catch (reason) { setNotice(reason instanceof Error ? reason.message : String(reason)); }
  };
  const duplicate = () => edit({ ...p, id: 0, date: data.today_date, title: `${p.title} — копия`.slice(0, 120),
    completed: false, completed_activity_id: undefined, coach_id: undefined, assignment_id: undefined });

  const actions = <div className="plan-fab-shell">
    {notice && <p className="plan-action-status" role="status">{notice}</p>}
    <Menu.Root modal={false}>
      <Menu.Trigger asChild><button type="button" className="plan-fab-button" aria-label="Действия с тренировкой">
        <MoreHorizontal size={23} aria-hidden /></button></Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="plan-actions-menu" side="top" align="end" sideOffset={10} collisionPadding={12}>
          <Menu.Item onSelect={() => edit(p)}><Pencil size={16} aria-hidden />Редактировать</Menu.Item>
          <Menu.Item onSelect={duplicate}><Copy size={16} aria-hidden />Дублировать</Menu.Item>
          {p.workout && <Menu.Item onSelect={() => void run(() => downloadFit(p.id))}><Download size={16} aria-hidden />Скачать FIT</Menu.Item>}
          {p.workout && !data.status.demo && <Menu.Item onSelect={() => void run(async () => {
            await api(`plans/${p.id}/fit-message`, 'POST', {}); setNotice('FIT отправлен в личный чат с ботом.');
          })}><Send size={16} aria-hidden />FIT в Telegram</Menu.Item>}
          {p.completed
            ? <Menu.Item onSelect={() => void run(async () => {
              await api(`plans/${p.id}/completion`, 'PUT', { completed: false, activity_id: '' }); await change(); setNotice('План возвращён в предстоящие.');
            })}><RotateCcw size={16} aria-hidden />Вернуть в планы</Menu.Item>
            : <Menu.Item onSelect={() => setCompletion(true)}><CheckCircle2 size={16} aria-hidden />Отметить выполненной</Menu.Item>}
          {p.completed_activity_id && <Menu.Item onSelect={() => void run(async () => {
            const activity = await api<Activity>(`activities/${encodeURIComponent(p.completed_activity_id!)}`);
            close(); openActivity(activity);
          })}><BarChart3 size={16} aria-hidden />Статистика выполненной тренировки</Menu.Item>}
          {p.workout && (data.watch_delivery.connected
            ? <Menu.Item onSelect={() => setDeliveryOpen(true)}><Send size={16} aria-hidden />Отправить на часы</Menu.Item>
            : <Menu.Item disabled><CloudOff size={16} aria-hidden />Отправить на часы<em className="fab-add-soon">нет Garmin</em></Menu.Item>)}
          <Menu.Separator />
          {published && data.watch_delivery.connected && <Menu.Item data-danger="true" onSelect={() => setConfirm('garmin')}><CloudOff size={16} aria-hidden />Удалить из Garmin</Menu.Item>}
          <Menu.Item data-danger="true" onSelect={() => setConfirm('delete')}><Trash2 size={16} aria-hidden />Удалить план G-Sign</Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  </div>;

  return <Modal title={p.title} description={`${dateText(p.date)}${p.time ? ` · ${p.time}` : ''}${p.minutes ? ` · ${p.minutes} мин` : ''}`} close={close} wide fab={actions}>
    <div className="actions"><Sport type={p.workout?.sport} kind={p.kind} />
      {p.coach_id && <span className="pill">Тренер · {data.coaches?.[p.coach_id] ?? p.coach_id}</span>}
      {p.completed && <span className="pill">✓ Выполнена</span>}
      {label && data.watch_delivery.connected && <span className="pill">{label}</span>}
    </div>
    {p.workout && <WorkoutPreview workout={p.workout} collapsible />}
    <Forecast plan={p} today={data.today_date} timezone={data.settings.timezone} />
    {p.notes && <p className="preserve-lines">{p.notes}</p>}
    {completion && <Completion plan={p} close={() => setCompletion(false)} change={change} />}
    {deliveryOpen && <Modal title="Отправить на часы" description="План будет добавлен в календарь Garmin и отправлен на выбранное устройство." close={() => setDeliveryOpen(false)}>
      <WatchDelivery plan={p} onPublished={change} initiallyOpen />
    </Modal>}
    {confirm === 'garmin' && <Modal title="Удалить из Garmin" description="Локальный план останется. Загруженная на часы копия может потребовать ручного удаления." close={() => setConfirm(null)}>
      <div className="actions"><Button onClick={() => setConfirm(null)}>Отмена</Button>
        <ActionButton tone="primary" action={async () => {
          const result = await api<{ message: string }>(`plans/${p.id}/garmin`, 'DELETE');
          setNotice(result.message); setConfirm(null); await change();
        }}>Подтвердить</ActionButton></div>
    </Modal>}
    {confirm === 'delete' && <Modal title="Удалить план G-Sign" description={published ? 'Публикация останется в Garmin. Её можно удалить в разделе «Публикации Garmin».' : 'Удалить этот план из G-Sign?'} close={() => setConfirm(null)}>
      <div className="actions"><Button onClick={() => setConfirm(null)}>Отмена</Button>
        <ActionButton tone="danger" action={async () => {
          await deleteResource(`plans/${p.id}`); setConfirm(null); close(); await change();
        }}>Подтвердить</ActionButton></div>
    </Modal>}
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
