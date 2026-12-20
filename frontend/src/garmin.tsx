import { useEffect, useRef, useState } from 'react';
import { api, useResource, type ConnectState, type Dashboard, type Plan, type Profile, type Publication, type Resource } from './api';
import { ActionButton, Button, Card, Confirm, Empty, Field, Fold, Form, Result, Row } from './ui';

const keyURL = 'https://connect.garmin.com/app/settings/personalApiToken';
type Change = () => Promise<unknown>;

export function SettingsPage({ data, change, back, revision, mode }: { mode: Resource<{ profile: Profile }>; data: Dashboard; change: Change; back: () => void; revision: number }) {
  const [notice, setNotice] = useState('');
  const categories = ['Аккаунт', 'Уведомления', 'Garmin', 'История'];
  const [category, setCategory] = useState(0);
  const key = useRef<HTMLInputElement>(null);
  return <>
    <div><Button onClick={back}>← Профиль</Button></div>
    <div className="settings-categories" role="group" aria-label="Категории настроек">
      {categories.map((name, index) => <Button key={name} aria-pressed={category === index}
        onClick={() => { setCategory(index); setNotice(''); }}>{name}</Button>)}
    </div>
    <section hidden={category !== 0}>
      <Card title="Режим аккаунта"><Result query={mode}>{({ profile }) =>
        <Form submit="Сохранить режим" onSubmit={async values => {
          await api('profile/mode', 'PUT', { trainer: values.has('trainer') });
          setNotice('Режим аккаунта сохранён.');
          await change();
        }}>
          <label className="check"><input type="checkbox" name="trainer" defaultChecked={profile.trainer} />Я тренер · показывать моих спортсменов</label>
          <p className="muted text-sm">Переключение меняет вид раздела и не отзывает существующие разрешения.</p>
        </Form>}</Result>
      </Card>
    </section>
    <section hidden={category !== 2}>
      <Card title="Данные Garmin" extra={<span className="pill">{data.status.connected ? 'Подключён' : 'Не подключён'}</span>}>
        <div className="stack">
          <p className="muted">{data.status.demo ? 'В деморежиме ключи не принимаются.' : 'Войдите на сайте Garmin и создайте Personal API Key. Ключ проверяется и хранится в зашифрованном виде.'}</p>
          <Form disabled={data.status.demo || data.status.running} submit="Подключить Garmin" onSubmit={async values => {
            if (key.current) key.current.value = '';
            await api('garmin-key', 'PUT', { key: String(values.get('key')) });
            await change();
          }}>
            <Field label="Personal API Key"><input ref={key} type="password" name="key" autoComplete="off" maxLength={4096} required /></Field>
          </Form>
          <div className="actions"><a href={keyURL} target="_blank" rel="noreferrer">Получить ключ в Garmin Connect ↗</a>
            {data.status.connected && !data.status.running && !data.status.demo && <Confirm label="Отключить Garmin"
              title="Загруженная история будет удалена. Календарь тренировок сохранится."
              action={async () => { await api('garmin-key', 'DELETE'); await change(); }} />}</div>
          <p className="muted text-sm">Подключение загружает последние 90 дней. Замена ключа удаляет историю предыдущего подключения.</p>
        </div>
      </Card>
      <ConnectAccount initial={data.watch_delivery} demo={data.status.demo} revision={revision} change={change} />
    </section>
    <section hidden={category !== 1}>
      <Card title="Ваше расписание">
        <Form submit="Сохранить настройки" onSubmit={async values => {
          await api('settings', 'PUT', { timezone: String(values.get('timezone')), notifications: values.has('notifications') });
          await change();
          setNotice('Настройки сохранены.');
        }}>
          <Field label="Часовой пояс IANA"><input name="timezone" defaultValue={data.settings.timezone} maxLength={100} required /></Field>
          <label className="check"><input name="notifications" type="checkbox" defaultChecked={data.settings.notifications} />Присылать отчёты в Telegram</label>
        </Form>
        <div className="mt-4"><Row title="10:00" detail="Сон, восстановление и план дня" /><Row title="23:00" detail="Активность, тренировки и итоги" /></div>
        <p className="muted text-sm mt-4">Данные обновляются по расписанию даже при отключённых уведомлениях.</p>
      </Card>
    </section>
    <section hidden={category !== 3}>
      <Card title="Загрузить старую историю">
        <Form disabled={data.status.demo || data.status.running || !data.status.connected} submit="Загрузить историю с этой даты" onSubmit={async values => {
          await api('history', 'POST', { start_date: String(values.get('start')) });
          await change();
        }}>
          <p className="muted">Загрузка идёт по месяцам. При лимите Garmin прогресс сохраняется до следующей синхронизации.</p>
          <Field label="С какой даты вы пользуетесь Garmin?"><input type="date" name="start" min="2000-01-01" max={data.today_date} required /></Field>
        </Form>
      </Card>
    </section>
    {notice && <p className="notice" role="status">{notice}</p>}
  </>;
}

function ConnectAccount({ initial, demo, revision, change }: { initial: ConnectState; demo: boolean; revision: number; change: Change }) {
  const query = useResource<ConnectState>(demo ? undefined : 'connect/status', revision);
  const [local, setLocal] = useState<ConnectState>();
  const state = local ?? query.data ?? initial;
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  useEffect(() => { if (state.pending) code.current?.focus(); }, [state.pending]);
  async function login(body: object) {
    const result = await api<ConnectState>('connect/login', 'POST', body);
    setLocal(result);
    await change();
  }
  return <Card title="Отправка тренировок" extra={<span className="pill">{state.connected ? 'Подключена' : state.pending ? 'Подтверждение' : 'Не подключена'}</span>}>
    {demo ? <Empty>В деморежиме вход и отправка отключены.</Empty> : <div className="stack">
      <p className="muted">Сессия Garmin Connect нужна для публикации планов и доставки на часы. Пароль используется для одноразового входа; сессия хранится зашифрованной.</p>
      {query.error && <p className="error" role="alert">{query.error}</p>}
      {!state.available && state.reason && <p className="muted">{state.reason}</p>}
      {state.pending ? <Form submit="Подтвердить код" onSubmit={async values => {
        if (code.current) code.current.value = '';
        await login({ code: String(values.get('code')) });
      }}>
        <p className="notice">Garmin запросил код подтверждения. Введите его в течение 15 минут.</p>
        <Field label="Код Garmin"><input name="code" ref={code} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{4,12}" maxLength={12} required /></Field>
      </Form> : <Fold title="Альтернативное подключение Garmin Connect">
        <p className="muted text-sm">Для входа только на сайте Garmin нужен официальный OAuth-доступ приложения.</p>
        <Form submit="Войти в Garmin Connect" disabled={!state.available} onSubmit={async values => {
          if (password.current) password.current.value = '';
          await login({ email: String(values.get('email')), password: String(values.get('password')) });
        }}>
          <div className="form-grid">
            <Field label="Email Garmin"><input type="email" name="email" autoComplete="username" maxLength={320} required /></Field>
            <Field label="Пароль Garmin"><input type="password" name="password" ref={password} autoComplete="current-password" maxLength={1024} required /></Field>
          </div>
        </Form>
      </Fold>}
      {(state.connected || state.pending) && <div><Confirm label="Отключить отправку тренировок"
        title="Сохранённая сессия будет удалена. История, планы и опубликованные тренировки останутся."
        action={async () => { setLocal(await api<ConnectState>('connect/session', 'DELETE')); await change(); }} /></div>}
    </div>}
  </Card>;
}

export function WatchDelivery({ plan, onPublished, initiallyOpen = false }: { plan: Plan; onPublished: Change; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [notice, setNotice] = useState('');
  const devices = useResource<{ id: string; name: string }[] | null>(open ? 'connect/devices' : undefined);
  if (!open) return <div><Button onClick={() => setOpen(true)}>Выбрать часы</Button></div>;
  return <section className="forecast stack">
    <Result query={devices}>{items => !items?.length ? <Empty>В Garmin Connect нет доступных устройств.</Empty> :
      <Form submit="Сохранить в Garmin и отправить на часы" onSubmit={async values => {
        setNotice('');
        try {
          const result = await api<{ message: string }>(`plans/${plan.id}/send`, 'POST', { device_id: String(values.get('device')) });
          setNotice(result.message);
        } finally { await onPublished(); }
      }}>
        <Field label="Часы для тренировки"><select name="device">{items.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}</select></Field>
        <p className="muted text-sm">План будет добавлен в календарь Garmin на {plan.date}. Время суток в Garmin не передаётся.</p>
      </Form>}</Result>
    {notice && <p role="status">{notice}</p>}
  </section>;
}

export function Publications({ connected, change, revision }: { connected: boolean; change: Change; revision: number }) {
  return <Fold title="Публикации Garmin">{connected ? <PublicationList change={change} revision={revision} />
    : <Empty>Для просмотра и удаления публикаций подключите Garmin Connect в настройках.</Empty>}</Fold>;
}
function PublicationList({ change, revision }: { change: Change; revision: number }) {
  const query = useResource<Publication[] | null>('connect/publications', revision);
  const [notice, setNotice] = useState('');
  return <>
    <p className="muted">Здесь остаются тренировки, отправленные через G-Sign, даже после удаления локального плана.</p>
    <div><Button onClick={query.reload}>Обновить список</Button></div>
    <Result query={query}>{items => items?.length ? items.map(item =>
      <Row key={item.ref} title={item.title || 'Тренировка Garmin'}
        detail={`${item.date || 'Дата не назначена'} · ${item.local ? 'локальный план сохранён' : 'локальный план удалён'}${item.confirmed ? '' : ' · требуется проверка публикации'}`}
        end={<div className="stack"><ActionButton action={async () => {
          setNotice('');
          const result = await api<{ message: string }>(`connect/publications/${encodeURIComponent(item.ref)}/verify`, 'POST', {});
          setNotice(result.message);
          await change();
        }}>Проверить</ActionButton><Confirm label="Удалить из Garmin" title="Публикация будет удалена из календаря и библиотеки Garmin. Локальный план останется."
          action={async () => {
            const result = await api<{ message: string }>(`connect/publications/${encodeURIComponent(item.ref)}`, 'DELETE');
            setNotice(result.message);
            await change();
          }} /></div>} />) : <Empty>Нет сохранённых публикаций G-Sign.</Empty>}</Result>
    {notice && <p role="status">{notice}</p>}
  </>;
}

export function FitMessage({ id }: { id: number }) {
  const [notice, setNotice] = useState(false);
  return <><ActionButton action={async () => { await api(`plans/${id}/fit-message`, 'POST', {}); setNotice(true); }}>FIT в Telegram</ActionButton>
    {notice && <span role="status">FIT отправлен в личный чат с ботом.</span>}</>;
}
