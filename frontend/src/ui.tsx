import * as Dialog from '@radix-ui/react-dialog';
import * as Collapsible from '@radix-ui/react-collapsible';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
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
export function Result<T>({ query, children }: { query: Resource<T>; children: (data: T) => ReactNode }) {
  return <>
    {query.error && <div className="stack"><p className="error" role="alert">{query.error}</p><Button onClick={query.reload}>Повторить</Button></div>}
    {query.data !== undefined ? children(query.data) : !query.error && <p className="muted" role="status">Загрузка…</p>}
  </>;
}
export function Row({ title, detail, end, onClick, className = '' }: { title: ReactNode; detail?: ReactNode; end?: ReactNode; onClick?: () => void; className?: string }) {
  const content = <><span className="row-copy"><strong>{title}</strong>{detail && <span className="muted">{detail}</span>}</span>{end && <span className="row-end">{end}</span>}</>;
  return onClick ? <button type="button" className={`row row-button ${className}`} onClick={onClick}>{content}<ChevronRight size={17} aria-hidden /></button>
    : <div className={`row ${className}`}>{content}</div>;
}
export function Metric({ label, value, unit, hint, icon, onClick, accent = '' }: { label: string; value: ReactNode; unit?: string; hint?: string; icon?: ReactNode; onClick?: () => void; accent?: string }) {
  const content = <><span className="metric-label">{icon && <span className="metric-icon">{icon}</span>}{label}{onClick && <ChevronRight className="metric-arrow" size={16} aria-hidden />}</span>
    <span className="metric-value">{value}{unit && <small>{unit}</small>}</span>{hint && <span className="muted text-sm">{hint}</span>}</>;
  return onClick ? <button type="button" className={`card metric ${accent}`} onClick={onClick}>{content}</button>
    : <div className={`card metric ${accent}`}>{content}</div>;
}

export function Fold({ title, children }: { title: string; children: ReactNode }) {
  return <Collapsible.Root className="card fold">
    <Collapsible.Trigger className="fold-trigger"><span>{title}</span><ChevronDown size={20} aria-hidden /></Collapsible.Trigger>
    <Collapsible.Content className="fold-content"><div className="stack">{children}</div></Collapsible.Content>
  </Collapsible.Root>;
}

export function Modal({ title, description, children, close, wide = false }: { title: string; description?: string; children: ReactNode; close: () => void; wide?: boolean }) {
  const reduced = useReducedMotion();
  const returnTo = useRef(document.activeElement);
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(true);
  return <Dialog.Root open={open} onOpenChange={value => { if (!value) setOpen(false); }}>
    <AnimatePresence onExitComplete={close}>
      {open && <Dialog.Portal forceMount key="modal">
        <div className="dialog-layer">
        <Dialog.Overlay asChild forceMount><motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : .18 }} /></Dialog.Overlay>
        <Dialog.Content asChild forceMount
          onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (returnTo.current instanceof HTMLElement) returnTo.current.focus({ preventScroll: true }); }}>
          <motion.div className={`dialog ${wide ? 'dialog-wide' : ''}`} initial={{ opacity: 0, scale: reduced ? 1 : .98 }}
            animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: reduced ? 1 : .98 }} transition={{ duration: reduced ? 0 : .18 }}>
            <header className="dialog-heading"><div><Dialog.Title tabIndex={-1} ref={heading}>{title}</Dialog.Title>
              <Dialog.Description className={description ? 'muted' : 'sr-only'}>{description || title}</Dialog.Description></div>
              <Dialog.Close asChild><Button className="icon-button" aria-label="Закрыть"><X size={20} aria-hidden /></Button></Dialog.Close>
            </header>
            <div className="dialog-body stack">{children}</div>
            <KeyboardTools />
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
