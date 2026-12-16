import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useReducedMotion } from 'motion/react';
import type { Detail, GeoPoint, Series } from './api';
import { measurementAt, plotPoints, visiblePoints } from './chart-data';
import { clock, dateText, fmt } from './format';
import { Button, Card, Empty, Row } from './ui';

echarts.use([LineChart, BarChart, GridComponent, CanvasRenderer]);

// Светлая палитра — спокойные зелёные, бирюзовые и ягодные оттенки на светлом поле.
const palette = {
  light: {
    ink: '#4e645b',
    axis: 'rgba(20,35,29,.22)',
    grid: 'rgba(20,35,29,.09)',
    series: ['#4f7a24', '#1d8f8b', '#b85c68', '#4c78c9', '#a86a1f', '#7a65bd'],
    bar: '#b7cda2',
    barActive: '#4f7a24',
  },
  dark: {
    ink: '#bebcd3',
    axis: '#4c4966',
    grid: '#36334d',
    series: ['#b2a1ff', '#62dbc0', '#ff9bac', '#8cc8ff', '#f7be76', '#f2a9fa'],
    bar: '#8470bf',
    barActive: '#c3b4ff',
  },
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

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
function ChartTip({ anchor, plotRef, light, children }: {
  anchor: { x: number; y: number } | null;
  plotRef: RefObject<HTMLDivElement | null>;
  light: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    const plot = plotRef.current;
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
    // Если после прижатия к краю подсказка всё же накрыла бы точку/палец — сдвигаем вбок.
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

export function Timeline({ detail, timezone, light = false }: { detail: Detail; timezone: string; light?: boolean }) {
  const reduced = useReducedMotion();
  const tone = palette[light ? 'light' : 'dark'];
  const plotRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const [active, setActive] = useState<{ x: number; px: number; py: number; mode: 'pointer' | 'keyboard' } | null>(null);
  const shown = useHeld(active);
  const series = useMemo(() => (detail.series ?? []).filter(s => s.points?.length)
    .map((s, index) => ({ ...s, color: tone.series[index % tone.series.length], data: plotPoints(s, detail.kind) })), [detail, light]);
  const total = Math.max(1, detail.duration, ...series.map(s => s.data.at(-1)?.[0] ?? 0));
  const [selected, setSelected] = useState(() => series.slice(0, 2).map(s => s.id));
  useEffect(() => {
    const ids = series.map(s => s.id);
    setSelected(current => current.length && current.every(id => ids.includes(id)) ? current : ids.slice(0, 2));
  }, [series]);
  const visible = useMemo(() => series.filter(s => selected.includes(s.id)).map(s => ({
    ...s, plot: visiblePoints(s.data, [0, total], s.step),
  })), [series, selected, total]);
  const leftPad = visible[0]?.value_labels ? 84 : 56;
  const rightPad = visible.length > 1 ? 56 : 18;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat('ru-RU', detail.kind === 'trend'
    ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' }
    : { hour: '2-digit', minute: '2-digit', timeZone: timezone }), [detail.kind, timezone]);
  const tipFormat = useMemo(() => new Intl.DateTimeFormat('ru-RU', detail.kind === 'trend'
    ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' }
    : detail.kind === 'activity' ? { hour: '2-digit', minute: '2-digit', timeZone: timezone }
      : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: timezone }), [detail.kind, timezone]);
  const tipLabel = (x: number) => detail.kind === 'activity' || !detail.start ? clock(x) : tipFormat.format(new Date((detail.start + x) * 1000));

  const option = useMemo(() => {
    const xLabel = (x: number) => detail.kind === 'activity' || !detail.start ? clock(x) : dateFormat.format(new Date((detail.start + x) * 1000));
    return {
      animation: !reduced, animationDuration: 300, animationDurationUpdate: 0,
      grid: { left: leftPad, right: rightPad, top: 16, bottom: 30 },
      xAxis: { type: 'value', min: 0, max: total, splitNumber: 4,
        axisLabel: { color: tone.ink, formatter: xLabel, hideOverlap: true, margin: 10 },
        axisTick: { show: false }, splitLine: { show: false }, axisLine: { lineStyle: { color: tone.axis } } },
      yAxis: visible.map((s, i) => ({
        type: 'value', show: i < 2, position: i === 0 ? 'left' : 'right', scale: true, splitNumber: 4, minInterval: s.value_labels ? 1 : 0,
        min: s.value_labels ? Math.min(...Object.keys(s.value_labels).map(Number)) : undefined,
        max: s.value_labels ? Math.max(...Object.keys(s.value_labels).map(Number)) : undefined,
        axisLabel: { color: s.color, formatter: (v: number) => s.value_labels ? s.value_labels[v] ?? '' : fmt(v, 2), margin: 8 },
        axisLine: { show: false }, axisTick: { show: false },
        interval: s.value_labels ? 1 : undefined,
        splitLine: { show: i === 0, lineStyle: { color: tone.grid } },
      })),
      series: visible.map((s, i) => ({ id: s.id, name: s.name, type: 'line', yAxisIndex: i,
        data: s.plot, step: s.step ? 'end' : false, connectNulls: false, showSymbol: !s.step && s.plot.length < 36,
        symbolSize: 5, color: s.color, lineStyle: { width: 2 }, clip: true,
        areaStyle: i === 0 && !s.step ? { opacity: light ? .1 : .09 } : undefined,
        silent: true, emphasis: { disabled: true }, z: 2,
      })),
    };
  }, [visible, total, reduced, light, leftPad, rightPad, detail.kind, detail.start, dateFormat, tone]);

  const scrubAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const track = Math.max(1, rect.width - leftPad - rightPad);
    const ratio = clamp((event.clientX - rect.left - leftPad) / track, 0, 1);
    return { x: ratio * total, px: clamp(event.clientX - rect.left, 0, rect.width),
      py: clamp(event.clientY - rect.top, 0, rect.height), mode: 'pointer' as const };
  };
  const endPointer = (event: PointerEvent<HTMLDivElement>, releaseCapture: boolean) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    if (releaseCapture && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    }
    setActive(null);
  };
  useEffect(() => {
    const cancel = () => { pointer.current = null; setActive(null); };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  if (!series.length) return <><Empty>Для этой записи нет доступных временных рядов.</Empty><Notes notes={detail.notes} /></>;
  return <div className="chart-section stack">
    <div className="chart-toolbar">
      <div className="chips" role="group" aria-label="Ряды измерений">{series.map(s => <Button key={s.id} aria-pressed={selected.includes(s.id)}
        onClick={() => setSelected(ids => ids.includes(s.id) ? ids.filter(id => id !== s.id) : [...ids, s.id])}>
        <span className="series-dot" style={{ backgroundColor: s.color }} />{s.name}{s.unit && ` · ${s.unit}`}
      </Button>)}</div>
    </div>
    {visible.length ? <>
      <p className="chart-hint muted text-xs">Слева: {visible[0].name}{visible[0].unit && `, ${visible[0].unit}`}.
        {visible[1] && ` Справа: ${visible[1].name}${visible[1].unit ? `, ${visible[1].unit}` : ''}.`}
        {visible.length > 2 && ' Остальные ряды — со своими шкалами.'}
        {' '}Нажмите и удерживайте график, чтобы увидеть значения.</p>
      <div className="chart-plot" ref={plotRef} data-testid="timeline" data-tone={light ? 'light' : 'dark'} role="group" tabIndex={0}
        aria-label={`${detail.title}: временные ряды. Нажмите и удерживайте график или используйте стрелки влево и вправо, чтобы увидеть значения.`}
        onPointerDown={event => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          if (pointer.current !== null) return;
          pointer.current = event.pointerId;
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
          setActive(scrubAt(event));
        }}
        onPointerMove={event => {
          if (pointer.current !== event.pointerId) return;
          if (event.pointerType === 'mouse' && event.buttons === 0) { endPointer(event, true); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
            setActive(null);
            return;
          }
          setActive(scrubAt(event));
        }}
        onPointerUp={event => endPointer(event, true)}
        onPointerCancel={event => endPointer(event, true)}
        onLostPointerCapture={event => endPointer(event, false)}
        onPointerLeave={event => { if (pointer.current === event.pointerId) setActive(null); }}
        onContextMenu={event => event.preventDefault()}
        onBlur={() => { if (active?.mode === 'keyboard') setActive(null); }}
        onKeyDown={event => {
          if (event.key === 'Escape') { if (active) { setActive(null); event.preventDefault(); } return; }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const track = Math.max(1, rect.width - leftPad - rightPad);
          const step = Math.max(1, total / 60);
          const from = active?.mode === 'keyboard' ? active.x : total / 2;
          const x = event.key === 'Home' ? 0 : event.key === 'End' ? total
            : clamp(from + (event.key === 'ArrowLeft' ? -step : step), 0, total);
          setActive({ x, px: leftPad + (x / total) * track, py: Math.round(rect.height * 0.4), mode: 'keyboard' });
        }}>
        <ReactEChartsCore echarts={echarts} option={option} replaceMerge={['yAxis', 'series']} lazyUpdate style={{ height: 'clamp(195px, 25dvh, 255px)' }} />
        <div className="chart-layer" aria-hidden="true" style={{ left: leftPad, right: rightPad, top: 16, bottom: 30 }}>
          <span className={`chart-cursor${active ? ' is-visible' : ''}`} style={{ left: `${(shown ? shown.x / total : 0) * 100}%` }} />
        </div>
        <div className="chart-hit" data-testid="chart-hover-zone" aria-hidden="true" />
        <ChartTip anchor={active ? { x: active.px, y: active.py } : null} plotRef={plotRef} light={light}>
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
    <Notes notes={detail.notes} />
  </div>;
}

function Notes({ notes }: { notes: Detail['notes'] }) {
  return <>{notes?.map((note, i) => <p className="muted text-sm" key={i}>{note}</p>)}</>;
}

export function TrendBars({ values, label, light = false, unit = 'ч' }: {
  values: { date: string; value: number | null }[]; label: string; light?: boolean; unit?: string;
}) {
  const reduced = useReducedMotion();
  const tone = palette[light ? 'light' : 'dark'];
  const plotRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const [active, setActive] = useState<{ index: number; px: number; py: number; mode: 'pointer' | 'keyboard' } | null>(null);
  const shown = useHeld(active);
  const count = values.length;
  const activeIndex = active && count ? Math.min(active.index, count - 1) : null;
  const tipItem = shown && count ? values[Math.min(shown.index, count - 1)] : null;

  const option = useMemo(() => ({
    animation: !reduced, animationDuration: 260, animationDurationUpdate: 0,
    grid: { top: 16, bottom: 30, left: 44, right: 14 },
    xAxis: { type: 'category', data: values.map(item => `${item.date.slice(8)}.${item.date.slice(5, 7)}`),
      axisLabel: { color: tone.ink, hideOverlap: true, margin: 10 },
      axisLine: { lineStyle: { color: tone.axis } }, axisTick: { show: false } },
    yAxis: { type: 'value', axisLabel: { color: tone.ink }, axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: tone.grid } } },
    series: [{ type: 'bar', silent: true, emphasis: { disabled: true }, barMaxWidth: 28,
      data: values.map((entry, i) => ({ value: entry.value, itemStyle: {
        color: i === activeIndex ? tone.barActive : tone.bar, borderRadius: [5, 5, 0, 0],
      } })),
    }],
  }), [values, activeIndex, reduced, light, tone]);

  useEffect(() => {
    const cancel = () => { pointer.current = null; setActive(null); };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  if (!values.some(item => item.value != null)) return <Empty>Пока нет измерений за этот период.</Empty>;

  const barAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const track = Math.max(1, rect.width - 44 - 14);
    const ratio = clamp((event.clientX - rect.left - 44) / track, 0, 0.9999);
    return { index: Math.min(count - 1, Math.floor(ratio * count)), px: clamp(event.clientX - rect.left, 0, rect.width),
      py: clamp(event.clientY - rect.top, 0, rect.height), mode: 'pointer' as const };
  };
  const endPointer = (event: PointerEvent<HTMLDivElement>, releaseCapture: boolean) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    if (releaseCapture && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
    }
    setActive(null);
  };
  return <div className="stack" role="group" aria-label={label}>
    <div className="bar-chart" ref={plotRef} data-testid="trend-bars" data-tone={light ? 'light' : 'dark'} role="group" tabIndex={0}
      aria-label={`${label}: нажмите и удерживайте столбец или используйте стрелки влево и вправо, чтобы увидеть значение.`}
      onPointerDown={event => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (pointer.current !== null) return;
        pointer.current = event.pointerId;
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        setActive(barAt(event));
      }}
      onPointerMove={event => {
        if (pointer.current !== event.pointerId) return;
        if (event.pointerType === 'mouse' && event.buttons === 0) { endPointer(event, true); return; }
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          setActive(null);
          return;
        }
        setActive(barAt(event));
      }}
      onPointerUp={event => endPointer(event, true)}
      onPointerCancel={event => endPointer(event, true)}
      onLostPointerCapture={event => endPointer(event, false)}
      onPointerLeave={event => { if (pointer.current === event.pointerId) setActive(null); }}
      onContextMenu={event => event.preventDefault()}
      onBlur={() => { if (active?.mode === 'keyboard') setActive(null); }}
      onKeyDown={event => {
        if (event.key === 'Escape') { if (active) { setActive(null); event.preventDefault(); } return; }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        const track = Math.max(1, rect.width - 44 - 14);
        const from = active?.mode === 'keyboard' ? active.index : count - 1;
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
          : clamp(from + (event.key === 'ArrowLeft' ? -1 : 1), 0, count - 1);
        setActive({ index, px: 44 + (index + .5) / Math.max(1, count) * track, py: Math.round(rect.height * 0.42), mode: 'keyboard' });
      }}>
      <ReactEChartsCore echarts={echarts} option={option} style={{ height: 206 }} />
      <div className="chart-layer" aria-hidden="true" style={{ left: 44, right: 14, top: 16, bottom: 30 }}>
        <span className={`bar-band${active ? ' is-visible' : ''}`} style={{
          left: `${(shown ? Math.min(shown.index, count - 1) : 0) * 100 / Math.max(1, count)}%`,
          width: `${100 / Math.max(1, count)}%`,
          background: light ? 'rgba(79,122,36,.1)' : 'rgba(195,180,255,.12)',
        }} />
      </div>
      <div className="chart-hit" data-testid="chart-hover-zone" aria-hidden="true" />
      <ChartTip anchor={active ? { x: active.px, y: active.py } : null} plotRef={plotRef} light={light}>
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
    <p className="chart-hint muted text-xs">Нажмите и удерживайте столбец, чтобы увидеть значение.</p>
  </div>;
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
