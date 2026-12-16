import type { Detail, Series } from './api';

type Point = [number, number | null];

export function plotPoints(series: Series, kind: Detail['kind']): Point[] {
  const points = series.points ?? [];
  const deltas = points.slice(1, 502).map((p, index) => p.x - points[index].x).filter(delta => delta > 0).sort((a, b) => a - b);
  const gap = kind === 'trend' ? 86400 * 1.5 : Math.max(60, (deltas[Math.floor(deltas.length / 2)] ?? 30) * 4);
  const result: Point[] = [];
  points.forEach((point, index) => {
    const previous = points[index - 1];
    if (!series.step && previous && point.x - previous.x > gap) result.push([(point.x + previous.x) / 2, null]);
    result.push([point.x, point.break ? null : point.y]);
  });
  return result;
}

export function windowRange(start: number, span: number, total: number): [number, number] {
  const size = Math.min(total, Math.max(Math.min(5, total), span));
  const first = Math.max(0, Math.min(total - size, start));
  return [first, first + size];
}

function bound(points: Point[], x: number, inclusive: boolean) {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid][0] < x || (inclusive && points[mid][0] === x)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function measurementAt(points: Point[], x: number, step = false) {
  const index = bound(points, x, true);
  const left = points[index - 1], right = points[index];
  if (left?.[0] === x) return left[1];
  if (!left || !right || left[1] == null || right[1] == null) return null;
  return step || x - left[0] <= right[0] - x ? left[1] : right[1];
}

export function visiblePoints(points: Point[], range: [number, number], step = false, buckets = 480) {
  const [start, end] = range;
  const first = Math.max(0, bound(points, start, false) - 1);
  const last = Math.min(points.length, bound(points, end, true) + 1);
  if (step || last - first <= buckets) return points.slice(first, last);

  const result: Point[] = [];
  let group: Point[] = [];
  let bucket = -Infinity;
  function flush() {
    if (!group.length) return;
    let min = group[0], max = group[0];
    for (const point of group) {
      if (point[1]! < min[1]!) min = point;
      if (point[1]! > max[1]!) max = point;
    }
    result.push(...[...new Set([group[0], min, max, group[group.length - 1]])].sort((a, b) => a[0] - b[0]));
    group = [];
  }
  for (let i = first; i < last; i++) {
    const point = points[i];
    const next = Math.floor((point[0] - start) / Math.max(1, end - start) * buckets);
    if (point[1] === null) {
      flush();
      result.push(point);
    } else {
      if (next !== bucket) flush();
      group.push(point);
    }
    bucket = next;
  }
  flush();
  return result;
}

export function parseClock(text: string) {
  if (!/^\d{1,5}:[0-5]\d(?::[0-5]\d)?$/.test(text.trim())) return null;
  const [hours, minutes, seconds = 0] = text.trim().split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

export function exactClock(seconds: number) {
  const total = Math.max(0, Math.round(seconds));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}
