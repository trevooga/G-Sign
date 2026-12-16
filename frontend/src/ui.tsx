import * as Dialog from '@radix-ui/react-dialog';
import * as Collapsible from '@radix-ui/react-collapsible';
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from 'motion/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { telegram, type Resource } from './api';

export function editable(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.matches(
    'textarea:not(:disabled,[readonly]), select:not(:disabled), [contenteditable=true], input:not(:disabled,[readonly],[type=hidden],[type=checkbox],[type=radio],[type=range],[type=button],[type=submit])',
  );
}

export function KeyboardTools() {
  const bar = useRef<HTMLDivElement>(null);
  const [field, setField] = useState<HTMLElement>();
  const reduced = useReducedMotion();
  useEffect(() => {
    let frame = 0;
    const update = () => {
      const active = document.activeElement;
      const scope = bar.current?.parentElement;
      if (editable(active) && scope?.contains(active)) setField(active);
      else if (!bar.current?.contains(active)) setField(undefined);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    update();
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
    };
  }, []);
  const scope = field?.closest('form') ?? bar.current?.parentElement;
  const fields = [...(scope?.querySelectorAll('input, textarea, select, [contenteditable=true]') ?? [])]
    .filter(node => editable(node) && node.getClientRects().length > 0) as HTMLElement[];
  const index = field ? fields.indexOf(field) : -1;
  function move(delta: number) {
    const next = fields[index + delta];
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
  }
  function dismiss() {
    field?.blur();
    const webApp = telegram();
    if (webApp?.isVersionAtLeast?.('9.1')) webApp.hideKeyboard?.();
    bar.current?.parentElement?.focus({ preventScroll: true });
    setField(undefined);
  }
  return <div ref={bar} className="keyboard-tools" hidden={!field} role="group" aria-label="Ввод данных"
    onPointerDown={event => event.preventDefault()}>
    <Button disabled={index <= 0} onClick={() => move(-1)}>← Назад</Button>
    <Button disabled={index < 0 || index >= fields.length - 1} onClick={() => move(1)}>Далее →</Button>
    <Button tone="primary" onClick={dismiss}>Готово</Button>
  </div>;
}

export function Button({ className = '', tone = '', type = 'button', ...props }: ComponentProps<'button'> & { tone?: string }) {
  return <button type={type} className={`button ${tone} ${className}`} {...props} />;
}
export function Card({ title, extra, children, className = '' }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>
    {(title || extra) && <div className="card-heading"><h2>{title}</h2>{extra}</div>}
    {children}
  </section>;
}
export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <label className="field">{label}{children}</label>;
}
export function Empty({ children = 'Пока нет данных' }: { children?: ReactNode }) {
  return <p className="empty">{children}</p>;
}
export function Result<T>({ query, children, pending }: { query: Resource<T>; children: (data: T) => ReactNode; pending?: ReactNode }) {
  return <>
    {query.error && <div className="stack"><p className="error" role="alert">{query.error}</p><Button onClick={query.reload}>Повторить</Button></div>}
    {query.data !== undefined ? children(query.data) : !query.error && (pending ?? <p className="muted" role="status">Загрузка…</p>)}
  </>;
}
export function Row({ title, detail, end, onClick, className = '' }: { title: ReactNode; detail?: ReactNode; end?: ReactNode; onClick?: () => void; className?: string }) {
  const content = <><span className="row-copy"><strong>{title}</strong>{detail && <span className="muted">{detail}</span>}</span>{end && <span className="row-end">{end}</span>}</>;
  return onClick ? <button type="button" className={`row row-button ${className}`} onClick={onClick}>{content}<ChevronRight size={17} aria-hidden /></button>
    : <div className={`row ${className}`}>{content}</div>;
}
export const ReturningTab = createContext(false);

/** Counts a number up to its real value, skipping the animation for reduced-motion users. */
export function useCountUp(target: number | null | undefined, duration = 700, delay = 0) {
  const reduced = useReducedMotion();
  const returning = useContext(ReturningTab);
  const [display, setDisplay] = useState<number | null>(() => target == null ? null : returning || reduced ? target : 0);
  const current = useRef(display ?? 0);
  useEffect(() => {
    if (target == null) {
      current.current = 0;
      setDisplay(null);
      return;
    }
    if (reduced || returning || current.current === target) {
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
  }, [target, reduced, duration, delay, returning]);
  return display;
}

function MetricNumber({ value }: { value: ReactNode }) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const duration = text.match(/^(\d+) ч (\d+) мин$/);
  const numeric = text.replace(/\s/g, '').replace(',', '.');
  const target = duration ? +duration[1] * 60 + +duration[2] : /^\d+(?:\.\d+)?$/.test(numeric) ? Number(numeric) : null;
  const count = useCountUp(target, 620);
  if (count == null || count === target) return <>{value}</>;
  const minutes = Math.round(count);
  return <>{duration ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
    : count.toLocaleString('ru-RU', { maximumFractionDigits: numeric.split('.')[1]?.length ?? 0 })}</>;
}

export function Metric({ label, value, unit, hint, icon, onClick, accent = '' }: { label: string; value: ReactNode; unit?: string; hint?: string; icon?: ReactNode; onClick?: () => void; accent?: string }) {
  const content = <><span className="metric-label">{icon && <span className="metric-icon">{icon}</span>}{label}{onClick && <ChevronRight className="metric-arrow" size={16} aria-hidden />}</span>
    <span className="metric-value"><MetricNumber value={value} />{unit && <small>{unit}</small>}</span>{hint && <span className="muted text-sm">{hint}</span>}</>;
  return onClick ? <button type="button" className={`card metric ${accent}`} onClick={onClick}>{content}</button>
    : <div className={`card metric ${accent}`}>{content}</div>;
}

export function Fold({ title, children }: { title: string; children: ReactNode }) {
  return <Collapsible.Root className="card fold">
    <Collapsible.Trigger className="fold-trigger"><span>{title}</span><ChevronDown size={20} aria-hidden /></Collapsible.Trigger>
    <Collapsible.Content className="fold-content"><div className="stack">{children}</div></Collapsible.Content>
  </Collapsible.Root>;
}

const SHEET_CLOSE_DISTANCE = 90;
const SHEET_CLOSE_VELOCITY = 0.45;
const SHEET_NO_DRAG = 'button, a, input, textarea, select, label, summary, [contenteditable="true"], [role="button"], [role="link"], [role="slider"], [data-sheet-no-drag]';

type SheetDrag = { pointerId: number; startY: number; samples: { y: number; time: number }[] };

export function Modal({ title, description, children, close, wide = false, fab }: { title: string; description?: string; children: ReactNode; close: () => void; wide?: boolean; fab?: ReactNode }) {
  const reduced = useReducedMotion();
  const returnTo = useRef(document.activeElement);
  const heading = useRef<HTMLHeadingElement>(null);
  const drag = useRef<SheetDrag | null>(null);
  const closingRef = useRef(false);
  const [open, setOpen] = useState(true);
  const [mobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches);
  const [dragging, setDragging] = useState(false);
  const [armed, setArmed] = useState(false);
  const [closing, setClosing] = useState(false);
  const y = useMotionValue(reduced ? 0 : mobile ? 72 : 16);

  useEffect(() => {
    if (reduced) { y.set(0); return; }
    const controls = animate(y, 0, { type: 'spring', stiffness: 300, damping: 30, mass: .9 });
    return () => controls.stop();
  }, [reduced, y]);

  function beginClose() {
    if (closingRef.current) return;
    closingRef.current = true;
    drag.current = null;
    setClosing(true);
    setDragging(false);
    setArmed(false);
    setOpen(false);
    const offscreen = Math.max(window.innerHeight, 480) + 32;
    if (reduced) y.set(offscreen);
    else animate(y, offscreen, { duration: .3, ease: [0.22, 1, 0.36, 1] });
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (closingRef.current || drag.current || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest(SHEET_NO_DRAG)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startY: event.clientY, samples: [{ y: event.clientY, time: event.timeStamp || performance.now() }] };
    setDragging(true);
    setArmed(false);
    event.preventDefault();
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    state.samples.push({ y: event.clientY, time: event.timeStamp || performance.now() });
    if (state.samples.length > 12) state.samples.shift();
    const dy = event.clientY - state.startY;
    const offset = dy > 0 ? dy : Math.max(dy * .2, -28);
    y.set(offset);
    const nextArmed = offset >= SHEET_CLOSE_DISTANCE;
    if (nextArmed !== armed) setArmed(nextArmed);
    event.preventDefault();
  }

  function finishDrag(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    setArmed(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* the capture is already gone */ }
    }
    const time = event.timeStamp || performance.now();
    state.samples.push({ y: event.clientY, time });
    const recent = state.samples.filter(sample => time - sample.time <= 140);
    let downwardVelocity = 0;
    if (recent.length > 1) {
      const first = recent[0];
      const elapsed = time - first.time;
      if (elapsed > 0) downwardVelocity = (event.clientY - first.y) / elapsed;
    } else if (state.samples.length > 1) {
      // Very sparse pointer events (busy main thread): fall back to the gesture average.
      const first = state.samples[0];
      const elapsed = time - first.time;
      if (elapsed > 0) downwardVelocity = (event.clientY - first.y) / elapsed;
    }
    const offset = y.get();
    const shouldClose = !cancelled && (offset >= SHEET_CLOSE_DISTANCE || (offset > 0 && downwardVelocity > SHEET_CLOSE_VELOCITY));
    if (shouldClose) { beginClose(); return; }
    if (reduced) y.set(0);
    else animate(y, 0, { type: 'spring', stiffness: 460, damping: 36, mass: .9 });
  }

  return <Dialog.Root open={open} onOpenChange={value => { if (!value) beginClose(); }}>
    <AnimatePresence onExitComplete={close}>
      {open && <Dialog.Portal forceMount key="modal">
        <div className="dialog-layer">
        <Dialog.Overlay asChild forceMount><motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : .3, ease: [0.22, 1, 0.36, 1] }} /></Dialog.Overlay>
        <Dialog.Content asChild forceMount
          onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (returnTo.current instanceof HTMLElement) returnTo.current.focus({ preventScroll: true }); }}>
          <motion.div className={`dialog ${wide ? 'dialog-wide' : ''} ${fab ? 'has-fab' : ''} ${dragging ? 'sheet-dragging' : ''} ${armed ? 'sheet-armed' : ''} ${closing ? 'sheet-closing' : ''}`}
            style={{ y }} initial={{ opacity: 0, scale: reduced ? 1 : .97 }} animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: reduced ? 0 : .3, ease: [0.22, 1, 0.36, 1] } }}
            transition={{ duration: reduced ? 0 : .3, ease: [0.22, 1, 0.36, 1] }}>
            <div className="sheet-top" onPointerDown={startDrag} onPointerMove={moveDrag}
              onPointerUp={event => finishDrag(event, false)} onPointerCancel={event => finishDrag(event, true)}
              onLostPointerCapture={event => finishDrag(event, true)}>
              <div className="sheet-chrome">
                <span className="sheet-grabber" aria-hidden="true" />
                <span className="sheet-dismiss-hint">Потяните вниз, чтобы закрыть</span>
              </div>
              <header className="dialog-heading"><div><Dialog.Title tabIndex={-1} ref={heading}>{title}</Dialog.Title>
                <Dialog.Description className={description ? 'muted' : 'sr-only'}>{description || title}</Dialog.Description></div>
              </header>
            </div>
            <div className="dialog-body stack">{children}</div>
            <KeyboardTools />
            {fab && <div className="dialog-fab">{fab}</div>}
          </motion.div>
        </Dialog.Content>
        </div>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>;
}

export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const run = async (action: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { busy.current = false; setPending(false); }
  };
  return { pending, run, error, message: error ? <p role="alert" className="error">{error}</p> : null };
}

export function ActionButton({ action, children, ...props }: ComponentProps<typeof Button> & { action: () => Promise<unknown> }) {
  const task = useAction();
  return <span className="action-button"><Button {...props} disabled={props.disabled || task.pending} aria-busy={task.pending}
    onClick={() => void task.run(action)}>{task.pending ? 'Подождите…' : children}</Button>{task.message}</span>;
}

export function Form({ children, submit, onSubmit, disabled = false, secondary }: { children: ReactNode; submit: string; onSubmit: (data: FormData) => Promise<unknown>; disabled?: boolean; secondary?: ReactNode }) {
  const task = useAction();
  function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void task.run(() => onSubmit(values));
  }
  return <form className="stack" onSubmit={handle}>
    <fieldset disabled={disabled || task.pending} className="stack">{children}
      <div className="actions"><Button tone="primary" type="submit">{task.pending ? 'Подождите…' : submit}</Button>{secondary}</div>
    </fieldset>{task.message}
  </form>;
}

export function Confirm({ label, title, action }: { label: string; title: string; action: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  return <><Button tone="danger" onClick={() => setOpen(true)}>{label}</Button>
    {open && <Modal title={label} description={title} close={() => setOpen(false)}>
      <div className="actions"><Button onClick={() => setOpen(false)}>Отмена</Button>
        <ActionButton tone="danger" action={async () => { await action(); setOpen(false); }}>Подтвердить</ActionButton></div>
    </Modal>}</>;
}

export function Pager({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  return total > 1 && <div className="pager"><Button disabled={page === 0} onClick={() => onChange(page - 1)}>← Назад</Button>
    <span>{page + 1} / {total}</span><Button disabled={page + 1 >= total} onClick={() => onChange(page + 1)}>Вперёд →</Button></div>;
}
