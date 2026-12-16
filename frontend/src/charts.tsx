import { useMemo, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useReducedMotion } from 'motion/react';
import { Maximize, Minus, Plus } from 'lucide-react';
import type { Detail, GeoPoint, Series } from './api';
import { exactClock, measurementAt, parseClock, plotPoints, visiblePoints, windowRange } from './chart-data';
import { clock, fmt } from './format';
import { Button, Card, Empty, Field, Row } from './ui';

echarts.use([LineChart, BarChart, GridComponent, MarkLineComponent, CanvasRenderer]);
const colors = ['#b2a1ff', '#62dbc0', '#ff9bac', '#8cc8ff', '#f7be76', '#f2a9fa'];
const themeInk = { dark: '#bebcd3', light: '#4b4863' };
const themeGrid = { dark: '#36334d', light: '#ddd9eb' };

export function Timeline({ detail, timezone, light = false }: { detail: Detail; timezone: string; light?: boolean }) {
  const reduced = useReducedMotion();
  const series = useMemo(() => (detail.series ?? []).filter(s => s.points?.length)
    .map((s, index) => ({ ...s, color: light ? ['#653bbd', '#007660', '#ae3455', '#245cb2', '#8b5000', '#94369c'][index % 6] : colors[index % 6], data: plotPoints(s, detail.kind) })), [detail, light]);
  const total = Math.max(1, detail.duration, ...series.map(s => s.data.at(-1)?.[0] ?? 0));
  const [selected, setSelected] = useState(() => series.slice(0, 2).map(s => s.id));
  const [range, setRange] = useState<[number, number]>([0, total]);
  const [cursor, setCursor] = useState<number>();
  const pointers = useRef(new Map<number, number>());
  const gesture = useRef<{ width: number; left: number; midpoint: number; distance: number; range: [number, number] } | null>(null);
  const visible = useMemo(() => series.filter(s => selected.includes(s.id)).map(s => ({
    ...s, plot: visiblePoints(s.data, range, s.step),
  })), [series, selected, range]);
  const leftPad = visible[0]?.value_labels ? 84 : 56;
  const rightPad = visible.length > 1 ? 56 : 18;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat('ru-RU', detail.kind === 'trend'
    ? { day: '2-digit', month: '2-digit', timeZone: 'UTC' }
    : { hour: '2-digit', minute: '2-digit', timeZone: timezone }), [detail.kind, timezone]);
  const xLabel = (x: number) => detail.kind === 'activity' || !detail.start ? clock(x) : dateFormat.format(new Date((detail.start + x) * 1000));
  const span = range[1] - range[0];
  const zoom = (factor: number) => setRange(windowRange(range[0] + span * (1 - factor) / 2, span * factor, total));
  const limits = (node: HTMLElement) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left + leftPad, width: Math.max(1, rect.width - leftPad - rightPad) };
  };
  const inspect = (event: PointerEvent<HTMLElement>) => {
    const { left, width } = limits(event.currentTarget);
    setCursor(range[0] + Math.max(0, Math.min(1, (event.clientX - left) / width)) * span);
  };
  const option = {
    animation: !reduced, animationDuration: 300, animationDurationUpdate: 0,
    grid: { left: leftPad, right: rightPad, top: 16, bottom: 30 },
    xAxis: { type: 'value', min: range[0], max: range[1], splitNumber: 4,
      axisLabel: { color: themeInk[light ? 'light' : 'dark'], formatter: xLabel, hideOverlap: true },
      axisTick: { show: false }, splitLine: { show: false } },
    yAxis: visible.map((s, i) => ({
      type: 'value', show: i < 2, position: i === 0 ? 'left' : 'right', scale: true, splitNumber: 4, minInterval: s.value_labels ? 1 : 0,
      min: s.value_labels ? Math.min(...Object.keys(s.value_labels).map(Number)) : undefined,
      max: s.value_labels ? Math.max(...Object.keys(s.value_labels).map(Number)) : undefined,
      axisLabel: { color: s.color, formatter: (v: number) => s.value_labels ? s.value_labels[v] ?? '' : fmt(v, 2) },
      interval: s.value_labels ? 1 : undefined,
      splitLine: { show: i === 0, lineStyle: { color: themeGrid[light ? 'light' : 'dark'] } },
    })),
    series: visible.map((s, i) => ({ id: s.id, name: s.name, type: 'line', yAxisIndex: i,
      data: s.plot, step: s.step ? 'end' : false, connectNulls: false, showSymbol: !s.step && s.plot.length < 36,
      symbolSize: 5, color: s.color, lineStyle: { width: 2 }, clip: true,
      areaStyle: i === 0 && !s.step ? { opacity: .09 } : undefined, silent: true,
      markLine: i === 0 ? { animation: false, symbol: 'none', label: { show: false }, lineStyle: { color: themeInk[light ? 'light' : 'dark'] },
         data: cursor !== undefined && cursor >= range[0] && cursor <= range[1] ? [{ xAxis: cursor }] : [] }
        : undefined,
    })),
  };
  if (!series.length) return <><Empty>Для этой записи нет доступных временных рядов.</Empty><Notes notes={detail.notes} /></>;
  return <div className="chart-section stack">
    <div className="chart-toolbar">
      <div className="chips" role="group" aria-label="Ряды измерений">{series.map(s => <Button key={s.id} aria-pressed={selected.includes(s.id)}
        onClick={() => setSelected(ids => ids.includes(s.id) ? ids.filter(id => id !== s.id) : [...ids, s.id])}>
        <span className="series-dot" style={{ backgroundColor: s.color }} />{s.name}{s.unit && ` · ${s.unit}`}
      </Button>)}</div>
      <div className="zoom-controls"><Button className="icon-button" aria-label="Приблизить" onClick={() => zoom(.5)}><Plus size={18} /></Button>
        <Button className="icon-button" aria-label="Отдалить" onClick={() => zoom(2)}><Minus size={18} /></Button>
        <Button className="icon-button" aria-label="Показать весь график" onClick={() => setRange([0, total])}><Maximize size={17} /></Button></div>
    </div>
    {visible.length ? <>
      <p className="muted text-xs">Слева: {visible[0].name}{visible[0].unit && `, ${visible[0].unit}`}.
        {visible[1] && ` Справа: ${visible[1].name}${visible[1].unit ? `, ${visible[1].unit}` : ''}.`}
        {visible.length > 2 && ' Остальные ряды — со своими шкалами; значения показаны под графиком.'}</p>
      <div className="chart-plot" data-testid="timeline" role="group" aria-label={`Временные ряды: ${detail.title}`}
        onPointerDown={event => {
          if (event.pointerType === 'mouse') { inspect(event); return; }
          event.currentTarget.setPointerCapture(event.pointerId);
          pointers.current.set(event.pointerId, event.clientX);
          if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            gesture.current = { ...limits(event.currentTarget), midpoint: (a + b) / 2, distance: Math.max(10, Math.abs(a - b)), range };
          } else if (pointers.current.size === 1) inspect(event);
        }}
        onPointerMove={event => {
          if (event.pointerType === 'mouse') { inspect(event); return; }
          if (!pointers.current.has(event.pointerId)) return;
          pointers.current.set(event.pointerId, event.clientX);
          const g = gesture.current;
          if (!g) { if (pointers.current.size === 1) inspect(event); return; }
          const [a, b] = [...pointers.current.values()];
          if (b === undefined) return;
          const originalSpan = g.range[1] - g.range[0];
          const desired = originalSpan * g.distance / Math.max(10, Math.abs(a - b));
          const newSpan = windowRange(0, desired, total)[1];
          const anchor = g.range[0] + (g.midpoint - g.left) / g.width * originalSpan;
          setRange(windowRange(anchor - ((a + b) / 2 - g.left) / g.width * newSpan, newSpan, total));
          setCursor(undefined);
        }}
        onLostPointerCapture={event => { pointers.current.delete(event.pointerId); if (pointers.current.size < 2) gesture.current = null; }}>
        <ReactEChartsCore echarts={echarts} option={option} replaceMerge={['yAxis', 'series']} lazyUpdate style={{ height: 'clamp(195px, 25dvh, 255px)' }} />
      </div>
      <div className="chart-range muted">
        <span data-testid="chart-range">{xLabel(range[0])} — {xLabel(range[1])} · участок {exactClock(span)}</span>
        <div className="actions"><Button disabled={range[0] <= 0} onClick={() => setRange(windowRange(range[0] - span * .4, span, total))}>← Раньше</Button>
          <Button disabled={range[1] >= total} onClick={() => setRange(windowRange(range[0] + span * .4, span, total))}>Позже →</Button></div>
      </div>
      {detail.kind !== 'trend' && <ExactRange range={range} total={total} onChange={setRange} />}
      <label className="field text-sm">Указатель времени
        <input type="range" min={range[0]} max={range[1]} step={Math.max(1, Math.round(span / 500))} value={Math.max(range[0], Math.min(range[1], cursor ?? range[0]))}
          aria-valuetext={xLabel(cursor == null || cursor < range[0] || cursor > range[1] ? range[0] : cursor)}
          onChange={event => setCursor(Number(event.target.value))} />
      </label>
      <div className="chart-readout">
        <strong>{cursor === undefined ? 'Значения на графике' : xLabel(cursor)}</strong>
        {visible.map(s => {
          const value = cursor === undefined ? null : measurementAt(s.data, cursor, s.step);
          return <span key={s.id}><i className="series-dot" style={{ backgroundColor: s.color }} />{s.name}: {value == null ? '—' : s.value_labels?.[value] ?? `${fmt(value, 2)} ${s.unit}`}</span>;
        })}
      </div>
    </> : <Empty>Выберите хотя бы один ряд.</Empty>}
    <Notes notes={detail.notes} />
  </div>;
}

function ExactRange({ range, total, onChange }: { range: [number, number]; total: number; onChange: (range: [number, number]) => void }) {
  const [draft, setDraft] = useState<{ range: typeof range; start: string; end: string; error?: boolean }>();
  const fields = draft?.range === range ? draft : { range, start: exactClock(range[0]), end: exactClock(range[1]) };
  function submit(event: FormEvent) {
    event.preventDefault();
    const from = parseClock(fields.start), to = parseClock(fields.end);
    if (from === null || to === null || to <= from || to > Math.round(total)) {
      setDraft({ ...fields, error: true });
      return;
    }
    onChange(windowRange(from, Math.min(to, total) - from, total));
  }
  return <form className="stack" onSubmit={submit}>
    <div className="chart-exact">
      <Field label="Начало участка"><input value={fields.start} onChange={e => setDraft({ ...fields, start: e.target.value })} placeholder="00:00:00" /></Field>
      <Field label="Конец участка"><input value={fields.end} onChange={e => setDraft({ ...fields, end: e.target.value })} placeholder="01:40:00" /></Field>
      <Button type="submit">Показать участок</Button>
    </div>
    {fields.error && <p className="error" role="alert">Укажите начало и конец в формате ЧЧ:ММ:СС, в пределах записи.</p>}
  </form>;
}

function Notes({ notes }: { notes: Detail['notes'] }) {
  return <>{notes?.map((note, i) => <p className="muted text-sm" key={i}>{note}</p>)}</>;
}

export function TrendBars({ values, label, light = false, unit = 'ч' }: {
  values: { date: string; value: number | null }[]; label: string; light?: boolean; unit?: string;
}) {
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(values.length - 1);
  if (!values.some(item => item.value != null)) return <Empty>Пока нет измерений за этот период.</Empty>;
  const item = values[Math.min(index, values.length - 1)];
  const select = ({ dataIndex }: { dataIndex?: number }) => {
    if (dataIndex !== undefined && values[dataIndex]) setIndex(dataIndex);
  };
  const option = {
    animation: !reduced,
    grid: { top: 16, bottom: 30, left: 44, right: 14 },
    xAxis: { type: 'category', data: values.map(item => `${item.date.slice(8)}.${item.date.slice(5, 7)}`),
      axisLabel: { color: themeInk[light ? 'light' : 'dark'], hideOverlap: true } },
    yAxis: { type: 'value', axisLabel: { color: themeInk[light ? 'light' : 'dark'] }, splitLine: { lineStyle: { color: themeGrid[light ? 'light' : 'dark'] } } },
    series: [{ type: 'bar', data: values.map((entry, i) => ({ value: entry.value, itemStyle: {
      color: light ? (i === index ? '#5730aa' : '#8065c0') : (i === index ? '#c3b4ff' : '#8470bf'), borderRadius: [5, 5, 0, 0],
    } })), barMaxWidth: 28 }],
  };
  return <div className="stack" role="group" aria-label={label}>
    <ReactEChartsCore echarts={echarts} option={option} style={{ height: 206 }}
      onEvents={{ click: select, mouseover: select }} />
    <label className="field text-sm">Дата · {item.date} · {item.value == null ? 'нет данных' : `${fmt(item.value, 1)} ${unit}`}
      <input type="range" min={0} max={values.length - 1} value={index} onChange={event => setIndex(Number(event.target.value))} />
    </label>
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
