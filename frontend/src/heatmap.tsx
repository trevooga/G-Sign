import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useResource, type ProfileStats } from './api';
import { activityLevel, dateText, fmt, shiftDate } from './format';
import { Card, Result } from './ui';

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;
const LEVEL_TITLES = [
  'Нет данных',
  '0–2 999 шагов',
  '3 000–6 999 шагов',
  '7 000–9 999 шагов',
  '10 000+ шагов',
] as const;
const MS_DAY = 86_400_000;
const weekdayIndex = (date: string) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / MS_DAY);
const dayFormat = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});
const longDate = (date: string) => dayFormat.format(new Date(`${date}T12:00:00Z`));
const shortMonth = (date: string) => dateText(date, { month: 'short' }).replace('.', '').replace(/^./, letter => letter.toUpperCase());

type ActiveDay = { date: string; source: 'hover' | 'focus' | 'press'; x?: number; y?: number };
type GridDay = { date: string; inYear: boolean; label: string; level: number };

export function Heatmap({ initial, revision, today }: { initial: ProfileStats; revision: number; today: string }) {
  const [year, setYear] = useState(initial.year);
  const [active, setActive] = useState<ActiveDay | null>(null);
  const [focusDate, setFocusDate] = useState('');
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null);
  const [tick, setTick] = useState(0);
  const [scrolled, setScrolled] = useState(false);

  const query = useResource<ProfileStats>(year === initial.year ? undefined : `profile?year=${year}`, revision);
  const data = year === initial.year ? initial : query.data;
  const resource = year === initial.year ? { data: initial, reload: query.reload } : query;
  const steps = useMemo(() => new Map((data?.days ?? []).map(day => [day.date, day.steps])), [data]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const alignedFor = useRef<number | null>(null);
  const pointerType = useRef('');
  const touchAt = useRef(0);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    // Decide before native scrolling starts. A deliberate hold locks inspection.
    let started = 0;
    const start = () => { started = performance.now(); };
    const move = (event: TouchEvent) => {
      if (event.touches.length === 1 && event.cancelable && performance.now() - started >= 150) {
        event.preventDefault();
      }
    };
    grid.addEventListener('touchstart', start, { passive: true });
    grid.addEventListener('touchmove', move, { passive: false });
    return () => {
      grid.removeEventListener('touchstart', start);
      grid.removeEventListener('touchmove', move);
    };
  }, [year, data]);
  const hideTimer = useRef<number | undefined>(undefined);

  const calendar = useMemo(() => {
    const first = `${year}-01-01`;
    const last = `${year}-12-31`;
    const gridStart = shiftDate(first, -weekdayIndex(first));
    const total = daysBetween(gridStart, last) + 1;
    // GitHub's graph is 53 columns; a 52-week year gets a trailing empty week so the
    // rhythm stays identical. A leap year starting on Sunday needs 54 columns to keep
    // every date (only 2012 in the selectable range).
    const weekCount = Math.max(53, Math.ceil(total / 7));
    const weeks: { key: string; days: GridDay[] }[] = [];
    for (let w = 0; w < weekCount; w++) {
      const days: GridDay[] = [];
      for (let d = 0; d < 7; d++) {
        const date = shiftDate(gridStart, w * 7 + d);
        const value = steps.get(date);
        const label = `${longDate(date)}: ${value == null ? 'нет данных' : `${fmt(value)} шагов`}`;
        days.push({ date, inYear: date >= first && date <= last, label, level: activityLevel(value) });
      }
      weeks.push({ key: days[0].date, days });
    }
    const months = Array.from({ length: 12 }, (_, i) => {
      const date = `${year}-${String(i + 1).padStart(2, '0')}-01`;
      return { key: date, label: shortMonth(date), week: Math.floor(daysBetween(gridStart, date) / 7) };
    });
    return { weeks, months, first, last };
  }, [year, steps]);

  const tabDate = focusDate >= calendar.first && focusDate <= calendar.last
    ? focusDate
    : today >= calendar.first && today <= calendar.last ? today : calendar.first;

  // Keep only one tab stop in the grid, and scroll to today (or to the end of a past year).
  useLayoutEffect(() => {
    if (!data?.days?.length) {
      alignedFor.current = null;
      return;
    }
    const container = scrollRef.current;
    if (!container) return;
    if (alignedFor.current === year) return;
    alignedFor.current = year;
    const max = Math.max(0, container.scrollWidth - container.clientWidth);
    const target = year === initial.year ? container.querySelector<HTMLElement>(`[data-date="${today}"]`) : null;
    if (target) {
      const box = container.getBoundingClientRect();
      const cell = target.getBoundingClientRect();
      container.scrollLeft = Math.min(max, Math.max(0, container.scrollLeft + cell.left - box.left - container.clientWidth * 0.7));
    } else {
      container.scrollLeft = max;
    }
    setScrolled(container.scrollLeft > 2);
  }, [year, data, initial.year, today]);

  // Anchor the floating tooltip to the active cell (or to the finger on touch) and
  // clamp it to the visible viewport. It is portalled to <body>, so the scroller and
  // the card can never clip it.
  useLayoutEffect(() => {
    if (!active) {
      setTipPos(null);
      return;
    }
    const tip = tooltipRef.current;
    const cell = gridRef.current?.querySelector<HTMLElement>(`[data-date="${active.date}"]`);
    if (!tip || !cell) {
      setActive(null);
      return;
    }
    const box = cell.getBoundingClientRect();
    const tipBox = tip.getBoundingClientRect();
    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const edge = 8;
    let anchorX = box.left + box.width / 2;
    let anchorTop = box.top;
    let anchorBottom = box.bottom;
    if (active.source === 'press' && active.x != null && active.y != null) {
      anchorX = active.x;
      anchorTop = active.y - 10;
      anchorBottom = active.y + 18;
    }
    let left = anchorX - tipBox.width / 2;
    left = Math.min(Math.max(edge, left), Math.max(edge, vw - tipBox.width - edge));
    let top = anchorTop - tipBox.height - 10;
    if (top < edge) top = anchorBottom + 8;
    top = Math.min(Math.max(edge, top), Math.max(edge, vh - tipBox.height - edge));
    setTipPos({ left, top });
  }, [active, tick, year, data]);

  // While anything scrolls, keep the tooltip glued to its cell; close it as soon as
  // the cell leaves the grid viewport so it never floats over unrelated content.
  useEffect(() => {
    if (!active) return;
    const onScroll = () => {
      const container = scrollRef.current;
      const cell = gridRef.current?.querySelector<HTMLElement>(`[data-date="${active.date}"]`);
      if (!container || !cell) {
        setActive(null);
        return;
      }
      const box = container.getBoundingClientRect();
      const rect = cell.getBoundingClientRect();
      const inScroller = rect.right > box.left + 1 && rect.left < box.right - 1
        && rect.bottom > box.top + 1 && rect.top < box.bottom - 1;
      const inViewport = rect.bottom > 0 && rect.top < window.innerHeight
        && rect.right > 0 && rect.left < window.innerWidth;
      if (inScroller && inViewport) setTick(value => value + 1);
      else setActive(null);
    };
    const onResize = () => setTick(value => value + 1);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [active]);

  // Escape closes the tooltip even when focus has wandered outside the grid.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActive(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active]);

  // A touch tooltip closes when the finger lands somewhere else.
  useEffect(() => {
    if (active?.source !== 'press') return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && scrollRef.current?.contains(target)) return;
      window.clearTimeout(hideTimer.current);
      setActive(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [active]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const armAutoHide = (delay = 4200) => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      setActive(current => current?.source === 'press' ? null : current);
    }, delay);
  };

  const changeYear = (next: number) => {
    if (next === year) return;
    window.clearTimeout(hideTimer.current);
    alignedFor.current = null;
    setActive(null);
    setFocusDate('');
    setTipPos(null);
    setYear(next);
  };

  const focusCell = (date: string) => {
    pointerType.current = 'keyboard';
    setFocusDate(date);
    setActive({ date, source: 'focus' });
    const container = scrollRef.current;
    const cell = gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${date}"]`);
    if (!cell) return;
    cell.focus({ preventScroll: true });
    if (!container) return;
    const box = container.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    const leftEdge = box.left + 50;
    const rightEdge = box.right - 8;
    if (rect.left < leftEdge) container.scrollLeft -= leftEdge - rect.left + 8;
    else if (rect.right > rightEdge) container.scrollLeft += rect.right - rightEdge + 8;
  };

  const handleFocus = (event: ReactFocusEvent<HTMLDivElement>) => {
    const date = (event.target as Element).closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!date) return;
    setFocusDate(date);
    // A tap gives focus too; its tooltip is owned by the press timer instead.
    // Only recent touch focus is ignored, so keyboard focus keeps working after a tap.
    if (pointerType.current === 'touch' && performance.now() - touchAt.current < 800) return;
    setActive({ date, source: 'focus' });
  };

  const handleBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setActive(current => current?.source === 'focus' ? null : current);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const date = (event.target as Element).closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!date) return;
    let next = '';
    switch (event.key) {
      case 'ArrowLeft': next = shiftDate(date, -1); break;
      case 'ArrowRight': next = shiftDate(date, 1); break;
      case 'ArrowUp': next = shiftDate(date, -7); break;
      case 'ArrowDown': next = shiftDate(date, 7); break;
      case 'Home': next = calendar.first; break;
      case 'End': next = calendar.last; break;
      case 'Escape':
        event.preventDefault();
        setActive(null);
        return;
      default: return;
    }
    event.preventDefault();
    if (next < calendar.first) next = calendar.first;
    else if (next > calendar.last) next = calendar.last;
    focusCell(next);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') {
      const date = (event.target as Element).closest<HTMLElement>('[data-date]')?.dataset.date;
      setActive(current => {
        if (!date) return current?.source === 'hover' ? null : current;
        if (current?.source === 'hover' && current.date === date) return current;
        return { date, source: 'hover' };
      });
      return;
    }
    if (!event.buttons) return;
    // Touch drag across the grid: follow the finger from cell to cell.
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const date = under?.closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!date) return;
    pointerType.current = event.pointerType;
    setActive(current => current?.source === 'press' && current.date === date
      ? current : { date, source: 'press', x: event.clientX, y: event.clientY });
    armAutoHide();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointerType.current = event.pointerType;
    if (event.pointerType !== 'mouse') touchAt.current = performance.now();
    if (event.pointerType === 'mouse') return;
    const date = (event.target as Element).closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!date) return;
    setActive({ date, source: 'press', x: event.clientX, y: event.clientY });
    armAutoHide();
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') return;
    if (active?.source === 'press') armAutoHide(2800);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse') return;
    window.clearTimeout(hideTimer.current);
    setActive(current => current?.source === 'press' ? null : current);
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    setActive(current => current?.source === 'hover' ? null : current);
  };

  // Keyboard activation (Enter/Space) of a cell that was closed with Escape.
  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.detail !== 0) return;
    const date = (event.target as Element).closest<HTMLElement>('[data-date]')?.dataset.date;
    if (!date) return;
    pointerType.current = 'keyboard';
    setActive({ date, source: 'focus' });
  };

  const activeValue = active ? steps.get(active.date) : undefined;
  const tooltip = active ? createPortal(
    <div
      id="heat-tooltip"
      ref={tooltipRef}
      role="tooltip"
      className="heat-tooltip"
      style={{ left: tipPos?.left ?? 0, top: tipPos?.top ?? 0, visibility: tipPos ? 'visible' : 'hidden' }}
    >
      <span className="heat-tooltip-date">{longDate(active.date)}</span>
      <span className="heat-tooltip-value">
        <i className={`heat-tooltip-dot heat-${activityLevel(activeValue)}`} aria-hidden="true" />
        {activeValue == null ? 'Нет данных' : `${fmt(activeValue)} шагов`}
      </span>
    </div>,
    document.body,
  ) : null;

  return <Card
    className="heat-card"
    title="Активность по дням"
    extra={<div className="heat-year">
      <select aria-label="Год активности" value={year} onChange={event => changeYear(Number(event.target.value))}>
        {Array.from({ length: initial.year - 1999 }, (_, i) => initial.year - i).map(value =>
          <option key={value} value={value}>{value}</option>)}
      </select>
    </div>}
  >
    <Result query={resource}>{stats => {
      const days = stats.days ?? [];
      if (!days.length) {
        return <div className="heat-empty" role="status">
          <p>За этот год пока нет данных</p>
          <span className="muted">Выберите другой год, чтобы посмотреть активность.</span>
        </div>;
      }
      return <>
        <div
          className={`heat-scroll${scrolled ? ' is-scrolled' : ''}`}
          ref={scrollRef}
          onScroll={event => setScrolled(event.currentTarget.scrollLeft > 2)}
        >
          <div className="heat-inner">
            <div className="heat-days" aria-hidden="true">
              {WEEKDAYS.map(day => <span key={day}>{day}</span>)}
            </div>
            <div className="heat-calendar">
              <div className="heat-months" aria-hidden="true">
                {calendar.months.map(month => <span
                  key={month.key}
                  className="heat-month"
                  style={{ left: `calc(${month.week} * (var(--cell) + var(--gap)))` }}
                >{month.label}</span>)}
              </div>
              <div
                className="heat-weeks"
                ref={gridRef}
                role="group"
                aria-label={`Дневные значения шагов за ${year} год`}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
                onClick={handleClick}
                onPointerMove={handlePointerMove}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                onPointerLeave={handlePointerLeave}
              >
                {calendar.weeks.map((week, column) => <div className="heat-week" key={week.key}>
                  {week.days.map((day, row) => {
                    if (!day.inYear) {
                      return <span key={day.date} className="heat-square heat-pad" aria-hidden="true" />;
                    }
                    const { label, level } = day;
                    const isActive = active?.date === day.date;
                    return <button
                      key={day.date}
                      type="button"
                      style={{ animationDelay: `${column * 7 + row * 19}ms` }}
                      data-date={day.date}
                      className={`heat-square heat-${level}${isActive ? ' is-active' : ''}`}
                      aria-label={label}
                      aria-current={day.date === today ? 'date' : undefined}
                      aria-describedby={isActive ? 'heat-tooltip' : undefined}
                      tabIndex={day.date === tabDate ? 0 : -1}
                    />;
                  })}
                </div>)}
              </div>
            </div>
          </div>
        </div>
        <div className="heat-footer">
          <div className="heat-legend" role="group" aria-label="Легенда активности">
            <span className="heat-legend-word">Меньше</span>
            {LEVEL_TITLES.map((title, level) => <i
              key={title}
              className={`heat-square heat-${level}`}
              role="img"
              aria-label={title}
              title={title}
            />)}
            <span className="heat-legend-word">Больше</span>
          </div>
          <span className="heat-legend-note">0–2 999 · 3 000–6 999 · 7 000–9 999 · 10 000+ шагов</span>
        </div>
      </>;
    }}</Result>
    {tooltip}
  </Card>;
}
