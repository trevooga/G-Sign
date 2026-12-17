const numbers = new Map<number, Intl.NumberFormat>();
export function fmt(value: number | null | undefined, digits = 0) {
  if (value == null) return '—';
  let formatter = numbers.get(digits);
  if (!formatter) {
    formatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits });
    numbers.set(digits, formatter);
  }
  return formatter.format(value);
}

export function hours(seconds: number | null | undefined) {
  if (seconds == null) return '—';
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

export const isoDate = (date: Date) => date.toISOString().slice(0, 10);
export const shiftDate = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return isoDate(value);
};
const calendarDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
export const dateText = (date: string, options?: Intl.DateTimeFormatOptions) =>
  (options ? new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }) : calendarDate)
    .format(new Date(`${date}T12:00:00Z`));
export const clock = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds));
  const prefix = total >= 3600 ? `${Math.floor(total / 3600)}:` : '';
  return `${prefix}${String(Math.floor(total / 60) % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

export function activityLevel(steps?: number | null) {
  if (steps == null) return 0;
  if (steps < 3000) return 1;
  if (steps < 7000) return 2;
  if (steps < 10000) return 3;
  return 4;
}
