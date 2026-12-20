import { useEffect, useState, type ReactNode } from 'react';
import { api, useResource, type Activity, type Assignment, type CoachingData, type Resource, type Dashboard, type Feedback,
  type Plan, type Profile, type Restrictions, type Relationship } from './api';
import { ActivityRow, Sport, type OpenActivity } from './activity';
import { Identity } from './dashboard';
import { dateText } from './format';
import { PlanEditor, WorkoutPreview } from './plan-editor';
import { ActionButton, Button, Card, Confirm, Empty, Field, Fold, Form, Modal, Result, Row } from './ui';
import { newPlan } from './workout-model';

type CoachDialog = { kind: 'invite' | 'choose' } | { kind: 'person'; relation: Relationship }
  | { kind: 'offer'; relation: Relationship; plan?: Plan };

function Sharing({ relation, save }: { relation: Relationship; save: (value: Restrictions) => Promise<void> }) {
  const options = [
    ['hide_history', 'История активностей и показатели'],
    ['hide_routes', 'GPS-маршруты активностей'],
    ['hide_feedback', 'Комментарии и оценки нагрузки'],
    ['hide_plans', 'Календарь планов'],
  ] as const;
  return <Form submit={relation.status === 'pending' ? 'Принять приглашение' : 'Сохранить доступ'}
    onSubmit={async values => save({
      hide_history: !values.has('hide_history'), hide_routes: !values.has('hide_routes'),
      hide_feedback: !values.has('hide_feedback'), hide_plans: !values.has('hide_plans'),
    })}>
    <p>Что увидит тренер</p>
    {options.map(([key, title]) => <label key={key} className="check"><input type="checkbox" name={key}
      defaultChecked={relation.status === 'active' && relation.restrictions ? !relation.restrictions[key] : key !== 'hide_routes'} />{title}</label>)}
    <p className="muted text-sm">Маршруты и отзывы доступны только вместе с историей. Общие назначения и их статусы остаются видны.</p>
  </Form>;
}

export function Coaching({ data, query, change, openActivity, workouts }: { data: Dashboard; query: Resource<CoachingData>;
  change: () => Promise<unknown>; openActivity: OpenActivity; workouts: () => void }) {
  const [dialog, setDialog] = useState<CoachDialog>();
  const [notice, setNotice] = useState('');
  const reload = query.reload;
  const close = () => setDialog(undefined);
  const update = change;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden && !document.querySelector('[role="dialog"]')) reload();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [reload]);
  return <Result query={query}>{result => {
    const me = result.profile;
    const relationships = result.relationships ?? [];
    const list = relationships.filter(r => (me.trainer ? r.coach.id : r.athlete.id) === me.id && ['pending', 'active'].includes(r.status));
    const incoming = relationships.filter(r => r.athlete.id === me.id && r.status === 'pending');
    const eligible = relationships.filter(r => r.coach.id === me.id && r.status === 'active');
    const byID = new Map(relationships.map(rel => [rel.id, rel]));
    const assignments = (result.assignments ?? []).filter(item => {
      const rel = byID.get(item.relation_id);
      if (!rel) return false;
      if (rel.coach.id === me.id) return !item.from_coach && item.status === 'pending';
      return !['assigned', 'accepted'].includes(item.status);
    }).sort((a, b) =>
      `${a.plan.date}${a.plan.time ?? ''}`.localeCompare(`${b.plan.date}${b.plan.time ?? ''}`) || a.id - b.id);
    const decision = async (id: number, accept: boolean, restrictions?: Restrictions) => {
      await api(`coaching/invitations/${id}`, 'PUT', { accept, restrictions });
      await update();
    };
    const offer = (relation: Relationship, plan?: Plan) => setDialog({ kind: 'offer', relation, plan });
    return <>
      <Card title={me.trainer ? 'Мои спортсмены' : 'Мои тренеры'} extra={<span className="pill">{me.trainer ? 'Режим тренера' : 'Режим спортсмена'}</span>}>
        <div className="stack">
          <div className="split"><p className="muted">Ваш ID · <code>{me.id}</code></p>{me.trainer && <div className="actions">
            <Button tone="primary" onClick={() => setDialog({ kind: 'invite' })}>Добавить спортсмена</Button>
            <Button onClick={() => setDialog({ kind: 'choose' })}>Назначить тренировку</Button>
          </div>}</div>
          {incoming.map(rel => <div className="relation stack" key={rel.id}>
            <Identity profile={rel.coach} />
            <p>Каждое назначение нужно принять отдельно. Отправка на часы доступна только вам. Доступ можно отозвать в любой момент.</p>
            <Sharing relation={rel} save={value => decision(rel.id, true, value)} />
            <div className="actions">
              <ActionButton action={() => decision(rel.id, false)}>Отклонить</ActionButton>
            </div>
          </div>)}
          {!list.length && !incoming.length && <Empty>{me.trainer ? 'Добавьте спортсмена по ID и дождитесь его согласия.' : 'Передайте ID из профиля своему тренеру. Здесь появится его приглашение.'}</Empty>}
          {list.filter(rel => !incoming.some(r => r.id === rel.id)).map(rel => <div className="relation stack" key={rel.id}>
            <Identity profile={me.trainer ? rel.athlete : rel.coach} />
            {rel.status === 'pending' && <p className="muted">Ожидаем принятия приглашения</p>}
            {rel.status === 'active' && !me.trainer && <Fold title="Доступ тренера">
              <Sharing relation={rel} save={async value => {
                await api(`coaching/relationships/${rel.id}/access`, 'PUT', value);
                await reload(); setNotice('Доступ тренера обновлён.');
              }} />
            </Fold>}
            <div className="actions">
              {rel.status === 'active' && <Button onClick={() => setDialog({ kind: 'person', relation: rel })}>{me.trainer ? 'Тренировки и записи' : 'О тренере'}</Button>}
              {rel.status === 'active' && !me.trainer && <Button onClick={() => offer(rel)}>Предложить тренировку</Button>}
              <Confirm label={rel.status === 'pending' ? 'Отозвать приглашение' : 'Завершить сотрудничество'}
                title="Доступ к тренировкам и новые назначения будут закрыты. Уже принятые планы останутся в календаре."
                action={() => decision(rel.id, false)} />
            </div>
          </div>)}
        </div>
      </Card>
      {notice && <p role="status" className="notice">{notice}</p>}
      {(!me.trainer || assignments.length > 0) && <section className="stack"><h2>{me.trainer ? 'Входящие предложения' : 'Назначения и предложения'}</h2>
        {!assignments.length && <Card><Empty>Пока нет назначений и предложений.</Empty></Card>}
        {assignments.map(item => {
          const rel = byID.get(item.relation_id);
          return rel && <AssignmentCard key={item.id} {...{ item, rel, me, update, workouts, setNotice }} timezone={data.settings.timezone} />;
        })}
      </section>}
      {dialog?.kind === 'invite' && <Modal title="Добавить спортсмена" close={close}>
        <Form submit="Отправить приглашение" onSubmit={async values => {
          await api('coaching/invitations', 'POST', { id: String(values.get('id')).trim() }); close(); await reload();
        }}><Field label="ID из профиля спортсмена"><input name="id" required maxLength={32} /></Field></Form>
      </Modal>}
      {dialog?.kind === 'choose' && <Modal title="Кому назначить тренировку?" close={close}>
        {eligible.length ? eligible.map(rel => <Row key={rel.id} title={rel.athlete.name || rel.athlete.username || rel.athlete.id} onClick={() => offer(rel)} />)
          : <Empty>Сначала добавьте спортсмена и дождитесь его согласия.</Empty>}
      </Modal>}
      {dialog?.kind === 'offer' && <Modal title={dialog.plan ? 'Предложить изменение' : me.trainer ? 'Назначить тренировку' : 'Предложить тренировку'} close={close} wide>
        <PlanEditor coaching initial={dialog.plan ?? newPlan(data.today_date)} today={data.today_date} timezone={data.settings.timezone}
          save={async plan => {
            await api(`coaching/relationships/${dialog.relation.id}/assignments`, 'POST', { plan: {
              ...plan, id: 0, completed: false, completed_activity_id: undefined, coach_id: undefined, assignment_id: undefined,
            }, base_version: dialog.plan?.version, replaces_plan_id: dialog.plan?.id ?? 0 });
            close(); await reload(); setNotice('Предложение отправлено.');
          }} />
      </Modal>}
      {dialog?.kind === 'person' && <Person plans={data.plans ?? []} key={dialog.relation.id} relation={dialog.relation} coach={me.id === dialog.relation.coach.id}
        sent={(result.assignments ?? []).filter(item => item.from_coach && item.relation_id === dialog.relation.id)
          .sort((a, b) => b.id - a.id).map(item =>
            <Fold key={item.id} title={`${dateText(item.plan.date)} · ${item.plan.title}`}>
              <AssignmentCard {...{ item, me, update, workouts, setNotice }} rel={dialog.relation} timezone={data.settings.timezone} />
            </Fold>)}
        close={close} offer={offer} openActivity={openActivity} today={data.today_date} />}
    </>;
  }}</Result>;
}

function AssignmentCard({ item, rel, me, update, workouts, timezone, setNotice }: { item: Assignment; rel: Relationship; me: Profile;
  update: () => Promise<unknown>; workouts: () => void; timezone: string;
  setNotice: (message: string) => void }) {
  const coach = rel.coach.id === me.id;
  const clientChange = ({ modified: 'План изменён спортсменом', deleted: 'План удалён спортсменом', replaced: 'Заменена другим назначением' } as Record<string, string>)[item.client_state ?? ''];
  const formatter = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: timezone });
  const status = item.status === 'pending' ? item.from_coach ? 'Ожидает решения спортсмена' : 'Ожидает ответа тренера'
    : item.status === 'assigned' || (item.from_coach && item.status === 'accepted') ? 'Назначена'
      : item.status === 'accepted' ? 'Согласовано' : item.status === 'cancelled' ? 'Отменено' : 'Отклонено';
  return <Card title={item.plan.title} extra={<Sport type={item.plan.workout?.sport} kind={item.plan.kind} />}>
    <div className="stack">
      <p className="muted">{dateText(item.plan.date)}{item.plan.time && ` · ${item.plan.time}`} · {status}</p>
      <p className="muted text-sm">{coach ? `Спортсмен · ${rel.athlete.name || rel.athlete.username || rel.athlete.id}` : `Тренер · ${rel.coach.name || rel.coach.username || rel.coach.id}`}</p>
      {item.replaces_plan_id ? <p className="pill">Изменение плана №{item.replaces_plan_id}</p> : null}
      {item.original && <Fold title={`Исходный план · ${item.original.title}`}>
        <p>{dateText(item.original.date)} {item.original.time} · {item.original.minutes} мин</p>
        {item.original.workout && <WorkoutPreview workout={item.original.workout} />}
        {item.original.notes && <p className="preserve-lines">{item.original.notes}</p>}
      </Fold>}
      {item.plan.workout && <WorkoutPreview workout={item.plan.workout} />}
      {item.plan.notes && <p className="preserve-lines">{item.plan.notes}</p>}
      {clientChange && <p>{clientChange}</p>}
      {!clientChange && item.client_change && <p className="muted">Спортсмен ранее {item.client_change === 'deleted' ? 'удалял' : 'изменял'} тренировку.</p>}
      {item.client_changed_at && <p className="muted text-sm">{formatter.format(new Date(item.client_changed_at))}</p>}
      {item.delivery?.queued_at && <p className="notice">В очереди Garmin · {formatter.format(new Date(item.delivery.queued_at))}</p>}
      {item.delivery?.error && <p className="error">{item.delivery.error}</p>}
      {item.completed && <p>✓ Выполнена</p>}
      {rel.status === 'active' && <div className="actions">
        {item.status === 'pending' && item.from_coach && !coach && !!item.replaces_plan_id &&
          <ActionButton action={async () => {
            await api(`coaching/assignments/${item.id}`, 'PUT', { accept: true, as_copy: true });
            await update(); workouts();
          }}>Сохранить отдельно</ActionButton>}
        {item.status === 'pending' && (item.from_coach ? !coach : coach) && (!coach || me.trainer) &&
          [true, false].map(accept => <ActionButton key={String(accept)} tone={accept ? 'primary' : undefined}
            action={async () => { await api(`coaching/assignments/${item.id}`, 'PUT', { accept });
              await update();
              if (accept && !coach) workouts();
              else setNotice(accept ? 'Предложение отправлено спортсмену на подтверждение.' : 'Предложение отклонено.'); }}>
            {accept ? (coach ? 'Согласовать тренировку' : 'Принять тренировку') : 'Отклонить'}
          </ActionButton>)}
      </div>}
    </div>
  </Card>;
}

function Person({ relation, coach, close, offer, openActivity, today, plans, sent }: { sent: ReactNode[]; plans: Plan[]; relation: Relationship; coach: boolean; close: () => void;
  offer: (relationship: Relationship, plan?: Plan) => void; openActivity: OpenActivity; today: string }) {
  const person = coach ? relation.athlete : relation.coach;
  const base = `coaching/relationships/${relation.id}`;
  const notes = useResource<{ body: string }>(`${base}/notes`);
  type HistoryPage = { activities: Activity[] | null; plans?: Plan[] | null; feedback: Feedback[] | null; more?: boolean };
  const [extra, setExtra] = useState<HistoryPage[]>([]);
  const athlete = useResource<HistoryPage>(coach ? `${base}/athlete` : undefined);
  const [saved, setSaved] = useState(false);
  return <Modal title={coach ? 'Спортсмен' : 'Тренер'} close={close} wide>
    <Identity profile={person} />
    {person.username ? <a href={`https://t.me/${encodeURIComponent(person.username)}`} target="_blank" rel="noreferrer">Открыть личный чат Telegram ↗</a>
      : <p className="muted">У пользователя нет публичного Telegram-ника.</p>}
    <Result query={notes}>{note => <Form submit="Сохранить личные заметки" onSubmit={async values => {
      await api(`${base}/notes`, 'PUT', { body: String(values.get('notes')) }); setSaved(true);
    }}>
      <Field label="Личные заметки · видны только вам"><textarea name="notes" rows={4} maxLength={10000} defaultValue={note.body} /></Field>
      {saved && <p role="status">Заметки сохранены.</p>}
    </Form>}</Result>
    <div><Button onClick={() => offer(relation)}>{coach ? 'Назначить тренировку' : 'Предложить тренировку'}</Button></div>
    {!coach && plans.filter(plan => plan.coach_id === relation.coach.id && !plan.completed).map(plan =>
      <Row key={plan.id} title={plan.title} detail={dateText(plan.date)}
        end={<Button onClick={() => offer(relation, plan)}>Предложить изменение</Button>} />)}
    {coach && <Fold title={`Отправленные тренировки · ${sent.length}`}>
      {sent.length ? sent : <Empty>Пока нет отправленных тренировок.</Empty>}
    </Fold>}
    {coach && <Result query={athlete}>{data => {
      const plans = data.plans ?? [];
      const pages = [data, ...extra];
      const activities = pages.flatMap(page => page.activities ?? []);
      const feedbackByID = new Map(pages.flatMap(page => page.feedback ?? []).map(f => [f.activity_id, f]));
      const last = activities.at(-1);
      return <>
        <Fold title="Предстоящие тренировки">
          {plans.filter(p => !p.completed && p.date >= today).map(p => <Row key={p.id} title={p.title} detail={dateText(p.date)}
            end={p.workout && <Button onClick={() => offer(relation, p)}>Предложить изменение</Button>} />)}
          {!plans.some(p => !p.completed && p.date >= today) && <Empty />}
        </Fold>
        <Fold title="История спортсмена">
          {!activities.length && <Empty>Нет записанных тренировок.</Empty>}
          {activities.map(a => {
            const feedback = feedbackByID.get(a.id);
            return <ActivityRow key={a.id} activity={a} detail={feedback ? `Нагрузка ${feedback.effort}/10 · ${feedback.comment}` : 'Без отзыва'}
              onOpen={() => openActivity(a, `${base}/activities/${encodeURIComponent(a.id)}/detail`)} />;
          })}
          {last && pages.at(-1)?.more && <ActionButton action={async () => {
            const cursor = new URLSearchParams({ before: last.date, id: last.id });
            const next = await api<HistoryPage>(`${base}/athlete?${cursor}`);
            setExtra(previous => [...previous, next]);
          }}>Показать ещё</ActionButton>}
          {plans.filter(p => p.completed || p.date < today).map(p =>
            <Row key={p.id} title={p.title} detail={`${dateText(p.date)} · ${p.completed ? 'Выполнена' : 'Прошедший план'}`} />)}
        </Fold>
      </>;
    }}</Result>}
  </Modal>;
}
