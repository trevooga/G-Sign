import { useState } from 'react';
import { Activity as Pulse, Bike, ChevronRight, Dumbbell, Footprints, Waves } from 'lucide-react';
import { api, useResource, type Activity, type Detail, type Feedback, type Plan, type Resource, type Workout } from './api';
import { DetailContent } from './charts';
import { dateText, fmt, hours } from './format';
import { Button, Empty, Field, Fold, Form, Metric, Modal, Pager, Result } from './ui';
import { WorkoutBar } from './workout-bar';

export type OpenActivity = (activity: Activity, path?: string) => void;
export const sportNames: Record<string, string> = { running: 'Бег', cycling: 'Велосипед', swimming: 'Плавание', training: 'Силовая', walking: 'Ходьба', generic: 'Другая' };
export const sportEmojis: Record<string, string> = { running: '🏃', cycling: '🚴', swimming: '🏊', training: '🏋️', walking: '🚶', generic: '🏅' };
export function sportKey(type = '') {
  const key = type.toLowerCase();
  if (/swim/.test(key)) return 'swimming';
  if (/bik|cycl/.test(key)) return 'cycling';
  if (/walk|hik/.test(key)) return 'walking';
  if (/run|treadmill/.test(key)) return 'running';
  if (/strength|train|fitness/.test(key)) return 'training';
  return 'generic';
}
export function sportEmoji(type?: string, kind?: string) {
  return kind === 'race' ? '🏅' : sportEmojis[sportKey(type)] ?? '🏅';
}
const icons = { running: Pulse, cycling: Bike, swimming: Waves, training: Dumbbell, walking: Footprints, generic: Pulse };
export function Sport({ type, kind }: { type?: string; kind?: string }) {
  const key = sportKey(type);
  const Icon = icons[key];
  return <span className={`sport sport-${key}`}><Icon size={15} aria-hidden />{kind === 'race' ? 'Соревнование' : sportNames[key]}</span>;
}

export function ActivityRow({ activity, onOpen, detail, gSign = false, index = 0 }: { index?: number; activity: Activity; onOpen: () => void; detail?: string; gSign?: boolean }) {
  const key = sportKey(activity.type);
  return <button type="button" className="activity-card" style={{ animationDelay: `${index * 55}ms` }} data-sport={key} onClick={onOpen}>
    <span className="activity-emoji" aria-hidden="true">{sportEmoji(activity.type)}</span>
    <span className="activity-main">
      <span className="activity-title-line"><strong>{activity.name || activity.type || 'Тренировка'}</strong>
        {gSign && <span className="g-sign-mark">G-Sign</span>}<Sport type={activity.type} /></span>
      <span className="activity-meta">{dateText(activity.date)} · ЧСС {fmt(activity.average_hr)} уд/мин{detail ? ` · ${detail}` : ''}</span>
    </span>
    <span className="activity-stats"><strong>{fmt(activity.meters / 1000, 1)} км</strong><span>{fmt(activity.seconds / 60)} мин</span></span>
    <ChevronRight className="activity-card-chevron" size={18} aria-hidden />
  </button>;
}

export function ActivityHistory({ openActivity, revision, plans = [], history90 }: { history90: Resource<Activity[] | null>; openActivity: OpenActivity; revision: number; plans?: Plan[] }) {
  const [range, setRange] = useState('90');
  const [page, setPage] = useState(0);
  const other = useResource<Activity[] | null>(range === '90' ? undefined : `activities?days=${range}`, revision);
  const query = range === '90' ? history90 : other;
  return <Fold title="История тренировок">
    <div className="split"><p className="muted">Записанные активности Garmin</p>
      <Field label="Период истории"><select value={range} onChange={event => { setRange(event.target.value); setPage(0); }}>
        <option value="30">За 30 дней</option><option value="90">За 90 дней</option><option value="all">Вся загруженная история</option>
      </select></Field></div>
    <Result query={query}>{result => {
      const entries = result ?? [];
      const total = Math.ceil(entries.length / 10);
      const current = Math.min(page, Math.max(0, total - 1));
      return entries.length ? <><div className="activity-list">{entries.slice(current * 10, current * 10 + 10).map((a, index) =>
        <ActivityRow index={index} key={a.id} activity={a} gSign={plans.some(plan => plan.completed_activity_id === a.id)}
          onOpen={() => openActivity(a)} />)}</div>
        <Pager page={current} total={total} onChange={setPage} /></> : <Empty>За этот период записанных тренировок нет.</Empty>;
    }}</Result>
  </Fold>;
}

function wholeActivityWorkout(activity: Activity): Workout {
  return {
    sport: sportKey(activity.type),
    steps: [{
      kind: 'active', name: activity.name || 'Тренировка Garmin',
      duration: { type: 'time', value: Math.max(1, Math.round(activity.seconds)) },
      target: { type: 'open' }, repeat: { type: '' },
    }],
  };
}

export function ActivityDialog({ activity, path, timezone, demo, light, close, plans = [] }: {
  activity: Activity; path?: string; timezone: string; demo: boolean; light: boolean; close: () => void; plans?: Plan[];
}) {
  const query = useResource<Detail>(path ?? `activities/${encodeURIComponent(activity.id)}/detail`);
  const linkedPlan = plans.find(plan => plan.completed_activity_id === activity.id);
  const stages = linkedPlan?.workout ?? wholeActivityWorkout(activity);
  const pace = sportKey(activity.type) === 'running' && activity.meters > 0 && activity.seconds > 0
    ? Math.round(activity.seconds / (activity.meters / 1000)) : null;
  return <Modal title={activity.name || 'Тренировка'} description={`${dateText(activity.date, { day: 'numeric', month: 'long', year: 'numeric' })} · время графика включает паузы записи`} close={close} wide>
    <div className="actions"><Sport type={activity.type} />
      {pace !== null && <span className="pill">{Math.floor(pace / 60)}:{String(pace % 60).padStart(2, '0')} мин/км</span>}
      {linkedPlan && <span className="g-sign-mark">G-Sign · {linkedPlan.title}</span>}</div>
    <div className="metrics four compact">
      <Metric label="Дистанция" value={fmt(activity.meters / 1000, 2)} unit="км" />
      <Metric label="Длительность" value={hours(activity.seconds)} />
      <Metric label="Средняя ЧСС" value={fmt(activity.average_hr)} unit="уд/мин" />
      <Metric label="Пиковая ЧСС" value={fmt(activity.max_hr)} unit="уд/мин" />
    </div>
    <section className="activity-stages" aria-label="Этапы тренировки">
      <div className="activity-stages-head"><h3>Этапы тренировки</h3>
        {linkedPlan && <span className="g-sign-mark">G-Sign</span>}</div>
      <WorkoutBar workout={stages} showLegend />
      {!linkedPlan && <p className="activity-stage-note">Это запись Garmin без разбивки по этапам — показан весь объём тренировки. Тренировки, созданные в G-Sign, отмечаются в истории и раскладываются на отрезки.</p>}
    </section>
    <section className="stack"><h3>Динамика тренировки</h3><Result query={query}>{detail =>
      <DetailContent detail={detail} timezone={timezone} light={light} />}</Result></section>
    {!demo && /^\d+$/.test(activity.id) && <a className="button link-button" href={`https://connect.garmin.com/modern/activity/${activity.id}`} target="_blank" rel="noreferrer">Запись и фото в Garmin Connect ↗</a>}
    {!path && <Fold title="Отзыв о тренировке"><FeedbackEditor activity={activity} /></Fold>}
  </Modal>;
}

function FeedbackEditor({ activity }: { activity: Activity }) {
  const query = useResource<Feedback[] | null>('feedback');
  return <Result query={query}>{items => <FeedbackForm activity={activity} saved={items?.find(f => f.activity_id === activity.id)} />}</Result>;
}
function FeedbackForm({ activity, saved }: { activity: Activity; saved?: Feedback }) {
  const [effort, setEffort] = useState(saved?.effort ?? 5);
  const [notice, setNotice] = useState('');
  return <Form submit="Сохранить отзыв" onSubmit={async values => {
    await api(`activities/${encodeURIComponent(activity.id)}/feedback`, 'PUT', {
      activity_id: activity.id, comment: String(values.get('comment') ?? ''), effort,
    });
    setNotice('Отзыв сохранён.');
  }}>
    <Field label="Как прошла тренировка? Комментарий увидят ваши тренеры"><textarea name="comment" defaultValue={saved?.comment} maxLength={2000} rows={3} /></Field>
    <fieldset className="stack"><legend>Нагрузка · от лёгкой до максимальной</legend><div className="chips">
      {Array.from({ length: 10 }, (_, i) => <Button key={i} aria-label={`Нагрузка ${i + 1} из 10`} aria-pressed={i + 1 === effort} onClick={() => setEffort(i + 1)}>{i + 1}</Button>)}
    </div></fieldset>
    {notice && <p role="status">{notice}</p>}
  </Form>;
}
