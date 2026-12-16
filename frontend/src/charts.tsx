import * as Dialog from '@radix-ui/react-dialog';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useReducedMotion } from 'motion/react';
import type { Detail, GeoPoint, Series } from './api';
import { measurementAt, plotPoints, visiblePoints, windowRange } from './chart-data';
import { clock, dateText, fmt } from './format';
import { Button, Card, Empty, Row } from './ui';

echarts.use([LineChart, BarChart, GridComponent, CanvasRenderer]);

// Светлая — прежняя спокойная зелёная гамма; тёмная — строгая графитовая:
// приглушённые серо-зелёные/голубые/розовые ряда и один песочный акцент.
const palette = {
  light: {
    ink: '#4b566a',
    axis: 'rgba(24, 28, 34,.22)',
    grid: 'rgba(24, 28, 34,.09)',
    series: ['#b96e31', '#1d8f8b', '#b85c68', '#4c78c9', '#a86a1f', '#7a65bd'],
    bar: '#f1dcca',
    barActive: '#b96e31',
    band: 'rgba(185, 110, 49,.1)',
  },
  dark: {
    ink: '#d2d6df',
    axis: 'rgba(255,255,255,.16)',
    grid: 'rgba(255,255,255,.08)',
    series: ['#e0b18a', '#7f9aa3', '#b08c94', '#8799b3', '#a99c7c', '#9a8fae'],
    bar: '#e1ae89',
    barActive: '#ffe0b9',
    band: 'rgba(224, 177, 138,.13)',
  },
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const shortDate = (date: string) => `${date.slice(8)}.${date.slice(5, 7)}`;

type Pointers = Map<number, { x: number; y: number }>;
type PinchGesture = { range: [number, number]; midpoint: number; distance: number; left: number; width: number };

// Краткое удержание последнего значения, чтобы подсказка успела плавно растаять
// после отпускания, а затем её содержимое очищалось.
function useHeld<T>(active: T | null, delay = 220): T | null {
  const [held, setHeld] = useState<T | null>(active);
  const last = useRef<T | null>(active);
  const holding = useRef(active !== null);
  if (active !== null) last.current = active;
  useLayoutEffect(() => {
    if (active !== null) { holding.current = true; return; }
    if (!holding.current) return;
    holding.current = false;
    setHeld(last.current);
    const timer = window.setTimeout(() => setHeld(null), delay);
    return () => window.clearTimeout(timer);
  }, [active, delay]);
  return active ?? held;
}

// Плавающая стеклянная подсказка: абсолютная внутри области графика, позиция
// пересчитывается по фактическому размеру текста и ограничивается контейнером.
function ChartTip({ anchor, plot, light, children }: {
  anchor: { x: number; y: number } | null;
  plot: HTMLDivElement | null;
  light: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip || !plot || !anchor) return;
    const box = plot.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const width = Math.max(1, box.width);
    const height = Math.max(1, box.height);
    const pad = 8;
    const gap = 14;
    let left = anchor.x + gap;
    if (left + size.width > width - pad) left = anchor.x - size.width - gap;
    left = clamp(left, pad, Math.max(pad, width - size.width - pad));
    let top = anchor.y - size.height - gap;
    if (top < pad) top = anchor.y + gap + 6;
    top = clamp(top, pad, Math.max(pad, height - size.height - pad));
    // Если после прижатия к краю подсказка всё ещё накрыла бы точку/палец — сдвигаем вбок.
    if (left <= anchor.x && anchor.x <= left + size.width && top <= anchor.y && anchor.y <= top + size.height) {
      if (anchor.x + gap + size.width <= width - pad) left = anchor.x + gap;
      else if (anchor.x - gap - size.width >= pad) left = anchor.x - gap - size.width;
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  });
  return <div ref={ref} className={`chart-tooltip${anchor ? ' is-visible' : ''}`} data-testid="chart-tooltip"
    data-tone={light ? 'light' : 'dark'} aria-hidden={anchor ? undefined : true}>{children}</div>;
}

// A departing portal can detach after the inline canvas has already mounted.
function usePlotNode() {
  const [plot, setPlot] = useState<HTMLDivElement | null>(null);
  const bind = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    setPlot(node);
    return () => setPlot(current => current === node ? null : current);
  }, []);
  return [plot, bind] as const;
}

// The canvas remounts in the portal. Keep the data drawn during the size transition.
function useChartMode() {
  const [expanded, setMode] = useState(false);
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    if (!resizing) return;
    const timer = window.setTimeout(() => setResizing(false), 450);
    return () => window.clearTimeout(timer);
  }, [expanded, resizing]);
  return { expanded, resizing, setExpanded: (open: boolean) => { setResizing(true); setMode(open); } };
}

function ChartView({ children, title, expanded, setExpanded }: {
  children: ReactNode; title: string; expanded: boolean; setExpanded: (value: boolean) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const origin = useRef({ height: 0, offset: 0, plotHeight: 0 });
  const closing = useRef(false);
  const reduced = useReducedMotion();

  function transition(open: boolean) {
    const panel = screen.current;
    const backdrop = veil.current;
    if (!panel || !backdrop || !frame.current || reduced || !panel.animate) {
      if (!open) setExpanded(false);
      return;
    }
    // Measure the placeholder again on close, including after a device rotation.
    const rect = frame.current.getBoundingClientRect();
    const target = panel.querySelector<HTMLElement>('.chart-plot, .bar-chart');
    const start = origin.current;
    const sx = rect.width / (target?.offsetWidth || panel.offsetWidth);
    const left = rect.left - (target?.offsetLeft ?? 0) * sx;
    const sy = target && start.plotHeight ? start.plotHeight / target.offsetHeight : rect.height / panel.offsetHeight;
    const top = rect.top + start.offset - (target?.offsetTop ?? 0) * sy;
    const compact = `translate3d(${left}px, ${top}px, 0) scale(${sx}, ${sy})`;
    const timing: KeyframeAnimationOptions = { fill: open ? 'none' : 'forwards', duration: open ? 420 : 330, easing: 'cubic-bezier(.22,.75,.22,1)' };
    const current = getComputedStyle(panel);
    const animation = panel.animate([
      { transform: open ? compact : current.transform, opacity: open ? .85 : current.opacity },
      { transform: open ? 'none' : compact, opacity: open ? 1 : .85 },
    ], timing);
    backdrop.animate([{ opacity: open ? 0 : getComputedStyle(backdrop).opacity }, { opacity: open ? 1 : 0 }], timing);
    if (!open) animation.onfinish = () => setExpanded(false);
  }

  function change(open: boolean) {
    if (open) {
      const container = frame.current!;
      const plot = container.querySelector<HTMLElement>('.chart-plot, .bar-chart');
      origin.current = { height: container.offsetHeight, offset: plot?.offsetTop ?? 0, plotHeight: plot?.offsetHeight ?? 0 };
      closing.current = false;
      setExpanded(true);
    } else if (!closing.current) {
      closing.current = true;
      transition(false);
    }
  }

  return <Dialog.Root open={expanded} onOpenChange={change}>
    <div className="chart-frame" ref={frame} style={expanded ? { height: origin.current.height } : undefined}>
      {!expanded && children}
      <Dialog.Trigger className="chart-expand" aria-label="Развернуть график">
        <Maximize2 size={17} aria-hidden />
      </Dialog.Trigger>
    </div>
    <Dialog.Portal>
      <Dialog.Overlay ref={veil} className="chart-veil" />
      <Dialog.Content ref={screen} onOpenAutoFocus={() => transition(true)} className="chart-screen" aria-describedby={undefined}>
        <header><Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close aria-label="Свернуть график"><Minimize2 size={20} aria-hidden /></Dialog.Close>
        </header>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function Timeline({ detail, timezone, light = false }: { detail: Detail; timezone: string; light?: boolean }) {
  const reduced = useReducedMotion();
  const tone = palette[light ? 'light' : 'dark'];
  const { expanded, setExpanded, resizing } = useChartMode();
  const [plot, bindPlot] = usePlotNode();
  const pointers = useRef<Pointers>(new Map());
  const pointer = useRef<number | null>(null);
  const gesture = useRef<PinchGesture | null>(null);
  const [active, setActive] = useState<{ x: number; px: number; py: number; mode: 'pointer' | 'keyboard' } | null>(null);
  const shown = useHeld(active);
  const series = useMemo(() => (detail.series ?? []).filter(s => s.points?.length)
    .map((s, index) => ({ ...s, color: tone.series[index % tone.series.length], data: plotPoints(s, detail.kind) })), [detail, light]);
  const total = Math.max(1, detail.duration, ...series.map(s => s.data.at(-1)?.[0] ?? 0));
  const [range, setRange] = useState<[number, number]>([0, total]);
  const [selected, setSelected] = useState(() => series.slice(0, 2).map(s => s.id));
  useLayoutEffect(() => {
    const ids = series.map(s => s.id);
    setSelected(current => current.length && current.every(id => ids.includes(id)) ? current : ids.slice(0, 2));
  }, [series]);
  const detailRef = useRef(detail);
  const totalRef = useRef(total);
  useLayoutEffect(() => {
    if (detailRef.current === detail && totalRef.current === total) return;
    detailRef.current = detail;
    totalRef.current = total;
    setRange([0, total]);
    setActive(null);
  }, [detail, total]);
  const visible = useMemo(() => series.filter(s => selected.includes(s.id)).map(s => ({
    ...s, plot: visiblePoints(s.data, range, s.step),
  })), [series, selected, range]);
  const leftPad = visible[0]?.value_labels ? 84 : 56;
  const rightPad = visible.length > 1 ? 56 : 18;
  const span = Math.max(1e-6, range[1] - range[0]);
  // У дневных трендов нет смысла приближаться ниже пары суток — иначе график пустеет.
  const minSpan = Math.min(total, detail.kind === 'trend' ? 2 * 86400 : 5);
  const fitSpan = (desired: number) => Math.min(total, Math.max(minSpan, desired));
  const dateFormat = useMemo(() => new Intl.DateTimeFormat('ru-RU', detail.kind === 'trend'
    ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' }
    : { hour: '2-digit', minute: '2-digit', timeZone: timezone }), [detail.kind, timezone]);
  const tipFormat = useMemo(() => new Intl.DateTimeFormat('ru-RU', detail.kind === 'trend'
    ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' }
    : detail.kind === 'activity' ? { hour: '2-digit', minute: '2-digit', timeZone: timezone }
      : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: timezone }), [detail.kind, timezone]);
  const xLabel = useMemo(() => (x: number) => detail.kind === 'activity' || !detail.start
    ? clock(x) : dateFormat.format(new Date((detail.start + x) * 1000)), [detail.kind, detail.start, dateFormat]);
  const tipLabel = (x: number) => detail.kind === 'activity' || !detail.start ? clock(x) : tipFormat.format(new Date((detail.start + x) * 1000));

  const option = useMemo(() => ({
    animation: !reduced && !resizing, animationDuration: 510, animationEasing: 'cubicOut', animationDurationUpdate: 0,
    grid: { left: leftPad, right: rightPad, top: 16, bottom: 30 },
    xAxis: { type: 'value', min: range[0], max: range[1], splitNumber: 4,
      axisLabel: { color: tone.ink, formatter: xLabel, hideOverlap: true, margin: 10 },
      axisTick: { show: false }, splitLine: { show: false }, axisLine: { lineStyle: { color: tone.axis } } },
    yAxis: visible.map((s, i) => ({
      type: 'value', show: i < 2, position: i === 0 ? 'left' : 'right', scale: true, splitNumber: 4, minInterval: s.value_labels ? 1 : 0,
      min: s.value_labels ? Math.min(...Object.keys(s.value_labels).map(Number)) : undefined,
      max: s.value_labels ? Math.max(...Object.keys(s.value_labels).map(Number)) : undefined,
      axisLabel: { color: tone.ink, formatter: (v: number) => s.value_labels ? s.value_labels[v] ?? '' : fmt(v, 2), margin: 8 },
      axisLine: { show: false }, axisTick: { show: false },
      interval: s.value_labels ? 1 : undefined,
      splitLine: { show: i === 0, lineStyle: { color: tone.grid } },
    })),
    series: visible.map((s, i) => ({ id: s.id, name: s.name, type: 'line', yAxisIndex: i,
      data: s.plot, step: s.step ? 'end' : false, connectNulls: false, showSymbol: !s.step && s.plot.length < 36,
      symbolSize: 5, color: s.color, lineStyle: { width: i === 0 ? 2.2 : 2 }, clip: true,
      areaStyle: i === 0 && !s.step ? { opacity: light ? .1 : .13 } : undefined,
      silent: true, emphasis: { disabled: true }, z: 2,
    })),
  }), [visible, range, reduced, resizing, light, leftPad, rightPad, dateFormat, tone, xLabel]);

  const scrubAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const track = Math.max(1, rect.width - leftPad - rightPad);
    const ratio = clamp((event.clientX - rect.left - leftPad) / track, 0, 1);
    return { x: range[0] + ratio * span, px: clamp(event.clientX - rect.left, 0, rect.width),
      py: clamp(event.clientY - rect.top, 0, rect.height), mode: 'pointer' as const };
  };
  const finishPointer = (event: PointerEvent<HTMLDivElement>, releaseCapture: boolean) => {
    const id = event.pointerId;
    if (!pointers.current.delete(id)) return;
    if (pointers.current.size < 2) gesture.current = null;
    if (pointer.current === id) pointer.current = null;
    setActive(null);
    if (releaseCapture && event.currentTarget.hasPointerCapture?.(id)) {
      try { event.currentTarget.releasePointerCapture(id); } catch { /* pointer already released */ }
    }
  };
  const applyPinch = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    const [a, b] = [...pointers.current.values()];
    if (!g || !a || !b) return;
    const midpoint = (a.x + b.x) / 2;
    const distance = Math.max(10, Math.abs(a.x - b.x));
    const originalSpan = g.range[1] - g.range[0];
    const size = fitSpan(originalSpan * g.distance / distance);
    const originalRatio = clamp((g.midpoint - g.left) / g.width, 0, 1);
    const anchor = g.range[0] + originalRatio * originalSpan;
    setActive(null);
    setRange(windowRange(anchor - clamp((midpoint - g.left) / g.width, 0, 1) * size, size, total));
  };

  // Ctrl/⌘ + колесо (в т.ч. pinch-жест тачпада) масштабирует вокруг курсора.
  // Обычное колесо не перехватываем — вертикальный скролл страницы остаётся рабочим.
  const hasPlot = visible.length > 0;
  useLayoutEffect(() => {
    const node = plot;
    if (!node || !hasPlot) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const track = Math.max(1, rect.width - leftPad - rightPad);
      const ratio = clamp((event.clientX - rect.left - leftPad) / track, 0, 1);
      const factor = Math.exp(clamp(event.deltaY, -120, 120) * 0.006);
      setActive(null);
      setRange(([start, end]) => {
        const size = fitSpan((end - start) * factor);
        const anchor = start + ratio * (end - start);
        return windowRange(anchor - ratio * size, size, total);
      });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [plot, hasPlot, leftPad, rightPad, total, minSpan]);
  useEffect(() => {
    const cancel = () => { pointers.current.clear(); pointer.current = null; gesture.current = null; setActive(null); };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  function toggleSeries(id: string) {
    const canvas = plot?.querySelector('canvas');
    // Fade the previous frame over the new axes. Zoom and cursor updates stay immediate.
    if (!reduced && plot && canvas && selected.includes(id) && selected.length > 1) {
      plot.querySelector('.chart-fade')?.remove();
      const previous = document.createElement('canvas');
      previous.width = canvas.width;
      previous.height = canvas.height;
      previous.className = 'chart-fade';
      previous.setAttribute('aria-hidden', 'true');
      previous.getContext('2d')?.drawImage(canvas, 0, 0);
      plot.appendChild(previous);
      const fade = previous.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-out' });
      fade.onfinish = () => previous.remove();
    }
    setActive(null);
    setSelected(ids => ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id]);
  }

  if (!series.length) return <><Empty>Для этой записи нет доступных временных рядов.</Empty><Notes notes={detail.notes} /></>;
  return <ChartView title={detail.title} expanded={expanded} setExpanded={setExpanded}>
    <div className="chart-section stack" data-testid="timeline-section" data-tone={light ? 'light' : 'dark'}>
    <div className="chart-toolbar">
      {series.length > 1 && <div className="chips" role="group" aria-label="Ряды измерений">{series.map(s => <Button key={s.id} aria-pressed={selected.includes(s.id)}
        onClick={() => toggleSeries(s.id)}>
        <span className="series-dot" style={{ backgroundColor: s.color }} />{s.name}{s.unit && ` · ${s.unit}`}
      </Button>)}</div>}
      <span className="chart-range-label" data-testid="chart-range-label">{`${xLabel(range[0])} — ${xLabel(range[1])}`}</span>
    </div>
    {visible.length ? <>
      <div className="chart-plot" ref={bindPlot} data-testid="timeline" data-tone={light ? 'light' : 'dark'} role="group" tabIndex={0}
        aria-label={`${detail.title}: временные ряды. Нажмите и удерживайте график или используйте стрелки влево и вправо, чтобы увидеть значения.`}
        onPointerDown={event => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          if (pointers.current.size >= 2 || pointers.current.has(event.pointerId)) return;
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
          if (pointers.current.size === 1) {
            pointer.current = event.pointerId;
            gesture.current = null;
            setActive(scrubAt(event));
          } else {
            pointer.current = null;
            setActive(null);
            const rect = event.currentTarget.getBoundingClientRect();
            const [a, b] = [...pointers.current.values()];
            gesture.current = { range, midpoint: (a.x + b.x) / 2, distance: Math.max(10, Math.abs(a.x - b.x)),
              left: rect.left + leftPad, width: Math.max(1, rect.width - leftPad - rightPad) };
          }
        }}
        onPointerMove={event => {
          const tracked = pointers.current.get(event.pointerId);
          if (!tracked) return;
          if (event.pointerType === 'mouse' && event.buttons === 0) { finishPointer(event, true); return; }
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (gesture.current && pointers.current.size >= 2) { applyPinch(event); return; }
          if (pointer.current !== event.pointerId) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            setActive(null);
            return;
          }
          setActive(scrubAt(event));
        }}
        onPointerUp={event => finishPointer(event, true)}
        onPointerCancel={event => finishPointer(event, true)}
        onLostPointerCapture={event => finishPointer(event, false)}
        onPointerLeave={event => { if (!gesture.current && pointer.current === event.pointerId) setActive(null); }}
        onContextMenu={event => event.preventDefault()}
        onBlur={() => { if (active?.mode === 'keyboard') setActive(null); }}
        onKeyDown={event => {
          if (event.key === 'Escape') { if (active) { setActive(null); event.preventDefault(); } return; }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const track = Math.max(1, rect.width - leftPad - rightPad);
          const step = Math.max(1, span / 60);
          const from = active?.mode === 'keyboard' ? active.x : range[0] + span / 2;
          const x = event.key === 'Home' ? range[0] : event.key === 'End' ? range[1]
            : clamp(from + (event.key === 'ArrowLeft' ? -step : step), range[0], range[1]);
          setActive({ x, px: leftPad + ((x - range[0]) / span) * track, py: Math.round(rect.height * 0.4), mode: 'keyboard' });
        }}>
        <ReactEChartsCore echarts={echarts} option={option} replaceMerge={['yAxis', 'series']} lazyUpdate style={{ height: expanded ? '100%' : 'clamp(195px, 25dvh, 255px)' }} />
        <div className="chart-layer" aria-hidden="true" style={{ left: leftPad, right: rightPad, top: 16, bottom: 30 }}>
          <span className={`chart-cursor${active ? ' is-visible' : ''}`}
            style={{ left: `${clamp((shown ? shown.x : range[0]) - range[0], 0, span) / span * 100}%` }} />
        </div>
        <div className="chart-hit" data-testid="chart-hover-zone" aria-hidden="true" />
        <ChartTip anchor={active ? { x: active.px, y: active.py } : null} plot={plot} light={light}>
          {shown && <>
            <div className="chart-tooltip__time">{tipLabel(shown.x)}</div>
            {visible.map(s => {
              const value = measurementAt(s.data, shown.x, s.step);
              return <div className="chart-tooltip__row" key={s.id}>
                <i className="chart-tooltip__dot" style={{ backgroundColor: s.color }} />
                <span className="chart-tooltip__label">{s.name}</span>
                <strong className="chart-tooltip__value">{value == null ? '—' : s.value_labels?.[value] ?? `${fmt(value, 2)}${s.unit ? ` ${s.unit}` : ''}`}</strong>
              </div>;
            })}
          </>}
        </ChartTip>
      </div>
    </> : <Empty>Выберите хотя бы один ряд.</Empty>}
    {!expanded && <Notes notes={detail.notes} />}
  </div></ChartView>;
}

function Notes({ notes }: { notes: Detail['notes'] }) {
  return <>{notes?.map((note, i) => <p className="muted text-sm" key={i}>{note}</p>)}</>;
}

export function TrendBars({ values, label, light = false, unit = 'ч' }: {
  values: { date: string; value: number | null }[]; label: string; light?: boolean; unit?: string;
}) {
  const reduced = useReducedMotion();
  const tone = palette[light ? 'light' : 'dark'];
  const { expanded, setExpanded, resizing } = useChartMode();
  const [plot, bindPlot] = usePlotNode();
  const pointers = useRef<Pointers>(new Map());
  const pointer = useRef<number | null>(null);
  const gesture = useRef<PinchGesture | null>(null);
  const [active, setActive] = useState<{ index: number; px: number; py: number; mode: 'pointer' | 'keyboard' } | null>(null);
  const shown = useHeld(active);
  const totalCount = values.length;
  const lastIndex = Math.max(0, totalCount - 1);
  const [range, setRange] = useState<[number, number]>([0, lastIndex]);
  const from = clamp(range[0], 0, lastIndex);
  const to = clamp(range[1], from, lastIndex);
  const windowCount = to - from + 1;
  const minCount = Math.min(3, Math.max(1, totalCount));
  const slice = useMemo(() => values.slice(from, to + 1), [values, from, to]);
  const activeIndex = active ? clamp(active.index, from, to) : null;
  const hasData = values.some(item => item.value != null);

  useLayoutEffect(() => {
    setRange([0, Math.max(0, totalCount - 1)]);
    setActive(null);
  }, [totalCount]);

  const option = useMemo(() => ({
    animation: !reduced && !resizing, animationDuration: 260, animationDurationUpdate: 0,
    grid: { top: 16, bottom: 30, left: 44, right: 14 },
    xAxis: { type: 'category', data: slice.map(item => shortDate(item.date)),
      axisLabel: { color: tone.ink, hideOverlap: true, margin: 10 },
      axisLine: { lineStyle: { color: tone.axis } }, axisTick: { show: false } },
    yAxis: { type: 'value', axisLabel: { color: tone.ink }, axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: tone.grid } } },
    series: [{ type: 'bar', silent: true, emphasis: { disabled: true }, barMaxWidth: 28,
      data: slice.map((entry, i) => ({ value: entry.value, itemStyle: {
        color: from + i === activeIndex ? tone.barActive : tone.bar, borderRadius: [5, 5, 0, 0],
      } })),
    }],
  }), [slice, from, activeIndex, reduced, resizing, light, tone]);

  const barAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const track = Math.max(1, rect.width - 44 - 14);
    const ratio = clamp((event.clientX - rect.left - 44) / track, 0, 0.9999);
    return { index: from + Math.min(windowCount - 1, Math.floor(ratio * windowCount)),
      px: clamp(event.clientX - rect.left, 0, rect.width), py: clamp(event.clientY - rect.top, 0, rect.height), mode: 'pointer' as const };
  };
  const finishPointer = (event: PointerEvent<HTMLDivElement>, releaseCapture: boolean) => {
    const id = event.pointerId;
    if (!pointers.current.delete(id)) return;
    if (pointers.current.size < 2) gesture.current = null;
    if (pointer.current === id) pointer.current = null;
    setActive(null);
    if (releaseCapture && event.currentTarget.hasPointerCapture?.(id)) {
      try { event.currentTarget.releasePointerCapture(id); } catch { /* pointer already released */ }
    }
  };
  const applyPinch = () => {
    const g = gesture.current;
    const [a, b] = [...pointers.current.values()];
    if (!g || !a || !b) return;
    const midpoint = (a.x + b.x) / 2;
    const distance = Math.max(10, Math.abs(a.x - b.x));
    const originalCount = g.range[1] - g.range[0] + 1;
    const nextCount = clamp(Math.round(originalCount * g.distance / distance), minCount, totalCount);
    const ratio = clamp((midpoint - g.left) / g.width, 0, 1);
    const anchor = g.range[0] + ratio * originalCount;
    const first = clamp(Math.round(anchor - ratio * nextCount), 0, Math.max(0, totalCount - nextCount));
    setActive(null);
    setRange([first, first + nextCount - 1]);
  };

  // Ctrl/⌘ + колесо — масштаб вокруг курсора; обычное колесо по-прежнему скроллит страницу.
  useLayoutEffect(() => {
    const node = plot;
    if (!node || !hasData) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const track = Math.max(1, rect.width - 44 - 14);
      const ratio = clamp((event.clientX - rect.left - 44) / track, 0, 1);
      const factor = Math.exp(clamp(event.deltaY, -120, 120) * 0.006);
      setActive(null);
      setRange(([start, end]) => {
        const current = end - start + 1;
        const next = clamp(Math.round(current * factor), minCount, totalCount);
        const center = start + ratio * current;
        const first = clamp(Math.round(center - ratio * next), 0, Math.max(0, totalCount - next));
        return [first, first + next - 1];
      });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [plot, hasData, totalCount, minCount]);
  useEffect(() => {
    const cancel = () => { pointers.current.clear(); pointer.current = null; gesture.current = null; setActive(null); };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  if (!hasData) return <Empty>Пока нет измерений за этот период.</Empty>;
  const tipItem = shown ? values[clamp(shown.index, 0, lastIndex)] : null;
  return <ChartView title={label} expanded={expanded} setExpanded={setExpanded}>
    <div className="chart-section stack" data-testid="trend-bars-section" data-tone={light ? 'light' : 'dark'} role="group" aria-label={label}>
    <div className="chart-toolbar">
      <span className="chart-range-label" data-testid="chart-range-label">{`${shortDate(values[from].date)} — ${shortDate(values[to].date)}`}</span>
    </div>
    <div className="bar-chart" ref={bindPlot} data-testid="trend-bars" data-tone={light ? 'light' : 'dark'} role="group" tabIndex={0}
      aria-label={`${label}: нажмите и удерживайте столбец или используйте стрелки влево и вправо, чтобы увидеть значение.`}
      onPointerDown={event => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (pointers.current.size >= 2 || pointers.current.has(event.pointerId)) return;
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        if (pointers.current.size === 1) {
          pointer.current = event.pointerId;
          gesture.current = null;
          setActive(barAt(event));
        } else {
          pointer.current = null;
          setActive(null);
          const rect = event.currentTarget.getBoundingClientRect();
          const [a, b] = [...pointers.current.values()];
          gesture.current = { range: [from, to], midpoint: (a.x + b.x) / 2, distance: Math.max(10, Math.abs(a.x - b.x)),
            left: rect.left + 44, width: Math.max(1, rect.width - 44 - 14) };
        }
      }}
      onPointerMove={event => {
        const tracked = pointers.current.get(event.pointerId);
        if (!tracked) return;
        if (event.pointerType === 'mouse' && event.buttons === 0) { finishPointer(event, true); return; }
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (gesture.current && pointers.current.size >= 2) { applyPinch(); return; }
        if (pointer.current !== event.pointerId) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          setActive(null);
          return;
        }
        setActive(barAt(event));
      }}
      onPointerUp={event => finishPointer(event, true)}
      onPointerCancel={event => finishPointer(event, true)}
      onLostPointerCapture={event => finishPointer(event, false)}
      onPointerLeave={event => { if (!gesture.current && pointer.current === event.pointerId) setActive(null); }}
      onContextMenu={event => event.preventDefault()}
      onBlur={() => { if (active?.mode === 'keyboard') setActive(null); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { if (active) { setActive(null); event.preventDefault(); } return; }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        const track = Math.max(1, rect.width - 44 - 14);
        const fromIndex = active?.mode === 'keyboard' ? active.index : to;
        const index = event.key === 'Home' ? from : event.key === 'End' ? to
          : clamp(fromIndex + (event.key === 'ArrowLeft' ? -1 : 1), from, to);
        setActive({ index, px: 44 + ((index - from + .5) / Math.max(1, windowCount)) * track,
          py: Math.round(rect.height * 0.42), mode: 'keyboard' });
      }}>
      <ReactEChartsCore echarts={echarts} option={option} style={{ height: expanded ? '100%' : 206 }} />
      <div className="chart-layer" aria-hidden="true" style={{ left: 44, right: 14, top: 16, bottom: 30 }}>
        <span className={`bar-band${active ? ' is-visible' : ''}`} style={{
          left: `${(shown ? clamp(shown.index, from, to) - from : 0) * 100 / Math.max(1, windowCount)}%`,
          width: `${100 / Math.max(1, windowCount)}%`,
          background: tone.band,
        }} />
      </div>
      <div className="chart-hit" data-testid="chart-hover-zone" aria-hidden="true" />
      <ChartTip anchor={active ? { x: active.px, y: active.py } : null} plot={plot} light={light}>
        {tipItem && <>
          <div className="chart-tooltip__time">{dateText(tipItem.date, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
          <div className="chart-tooltip__row">
            <i className="chart-tooltip__dot" style={{ backgroundColor: tone.barActive }} />
            <span className="chart-tooltip__label">{label}</span>
            <strong className="chart-tooltip__value">{tipItem.value == null ? 'нет данных' : `${fmt(tipItem.value, 1)}${unit ? ` ${unit}` : ''}`}</strong>
          </div>
        </>}
      </ChartTip>
    </div>
  </div></ChartView>;
}

export function DetailContent({ detail, timezone, light }: { detail: Detail; timezone: string; light?: boolean }) {
  return <>
    <Timeline detail={detail} timezone={timezone} light={light} />
    {!!detail.metrics?.length && <Card title="Дополнительные показатели">{detail.metrics.map((m, i) =>
      <Row key={i} title={m.name} end={`${fmt(m.value, 2)} ${m.unit}`} />)}</Card>}
    {detail.kind === 'activity' && <RouteMap points={detail.route ?? []} />}
  </>;
}

function RouteMap({ points }: { points: GeoPoint[] }) {
  const [open, setOpen] = useState(false);
  const coords = points.filter(p => Number.isFinite(p.latitude) && Number.isFinite(p.longitude) &&
    Math.abs(p.latitude) <= 85.0511 && Math.abs(p.longitude) <= 180);
  if (!coords.length) return <p className="muted text-sm">GPS-маршрут отсутствует в записи.</p>;
  if (!open) return <div className="stack"><div><Button onClick={() => setOpen(true)}>Показать маршрут на карте</Button></div>
    <p className="muted text-sm">Подложка карты загружается с OpenStreetMap после нажатия.</p></div>;
  const w = 640, h = 360;
  const xy = coords.map((point, i, all) => {
    const lat = point.latitude * Math.PI / 180;
    const lon = all[0].longitude + ((point.longitude - all[0].longitude + 540) % 360 - 180);
    return { x: (lon + 180) / 360, y: (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2,
      gap: i === 0 || point.time - all[i - 1].time > 300 };
  });
  const extent = xy.reduce((e, p) => [Math.min(e[0], p.x), Math.max(e[1], p.x), Math.min(e[2], p.y), Math.max(e[3], p.y)], [Infinity, -Infinity, Infinity, -Infinity]);
  const [minX, maxX, minY, maxY] = extent;
  let zoom = 16;
  while (zoom > 1 && ((maxX - minX) * 256 * 2 ** zoom > w - 70 || (maxY - minY) * 256 * 2 ** zoom > h - 70)) zoom--;
  const count = 2 ** zoom, scale = 256 * count;
  const left = (minX + maxX) / 2 * scale - w / 2, top = (minY + maxY) / 2 * scale - h / 2;
  const tiles = [];
  for (let x = Math.floor(left / 256); x <= Math.floor((left + w) / 256); x++) {
    for (let y = Math.max(0, Math.floor(top / 256)); y < count && y <= Math.floor((top + h) / 256); y++) {
      tiles.push(<img key={`${x}/${y}`} src={`https://tile.openstreetmap.org/${zoom}/${(x % count + count) % count}/${y}.png`}
        alt="" decoding="async" referrerPolicy="origin" style={{ left: `${(x * 256 - left) / w * 100}%`,
          top: `${(y * 256 - top) / h * 100}%`, width: `${256 / w * 100}%` }} />);
    }
  }
  const stride = Math.max(1, Math.ceil(xy.length / 6000));
  const path = xy.flatMap((p, i) => p.gap || i % stride === 0 || i === xy.length - 1
    ? [`${p.gap ? 'M' : 'L'}${(p.x * scale - left).toFixed(2)},${(p.y * scale - top).toFixed(2)}`] : []).join(' ');
  return <section className="route-map">{tiles}<svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Маршрут тренировки">
    <path d={path} fill="none" stroke="#5730bf" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
  </svg><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></section>;
}

export function trendDetail(title: string, startDate: string, days: number, series: Series): Detail {
  return { kind: 'trend', title, start: Date.parse(`${startDate}T00:00:00Z`) / 1000, duration: days * 86400, series: [series], notes: [] };
}
