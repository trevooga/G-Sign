import { useCallback, useEffect, useRef, useState } from 'react';

type TelegramApp = {
  initData?: string;
  colorScheme?: 'dark' | 'light';
  safeAreaInset?: Insets;
  contentSafeAreaInset?: Insets;
  viewportHeight?: number;
  ready(): void;
  expand(): void;
  isVersionAtLeast?(version: string): boolean;
  disableVerticalSwipes?(): void;
  hideKeyboard?(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  onEvent?(event: string, handler: () => void): void;
  offEvent?(event: string, handler: () => void): void;
};
type Insets = { top: number; bottom: number; left: number; right: number };
export const telegram = () => (window as Window & { Telegram?: { WebApp?: TelegramApp } }).Telegram?.WebApp;

async function request(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(`/api/${path}`, {
    method, signal, cache: 'no-store',
    headers: {
      'X-Telegram-Init-Data': telegram()?.initData ?? '',
      'X-GSign-Request': '1',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || `Ошибка запроса (${response.status})`);
  }
  return response;
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await request(path, method, body, signal);
  return response.json();
}

export async function deleteResource(path: string) {
  await request(path, 'DELETE');
}

export async function downloadFit(id: number) {
  const response = await request(`plans/${id}/fit`, 'GET');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `g-sign-${id}.fit`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type Resource<T> = { data?: T; error?: string; reload: () => Promise<void> };
export function useResource<T>(path?: string, revision = 0): Resource<T> {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  const current = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    current.current?.abort();
    if (!path) return;
    const controller = new AbortController();
    current.current = controller;
    setResult(previous => previous?.path === path && previous.data !== undefined
      ? { path, data: previous.data } : undefined);
    try {
      const data = await api<T>(path, 'GET', undefined, controller.signal);
      if (!controller.signal.aborted) setResult({ path, data });
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        setResult(previous => ({ path, data: previous?.path === path && !path.startsWith('coaching') ? previous.data : undefined, error: message }));
      }
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return () => current.current?.abort();
  }, [reload, revision]);
  return { ...(result?.path === path ? result : {}), reload };
}

export type Day = { date: string } & Record<'steps' | 'resting_hr' | 'average_hr' | 'sleep_seconds' |
  'deep_seconds' | 'light_seconds' | 'rem_seconds' | 'awake_seconds' | 'sleep_score' | 'hrv' |
  'stress' | 'body_battery' | 'calories', number | null>;
export type Activity = { id: string; date: string; name: string; type: string; seconds: number; meters: number; average_hr: number | null; max_hr: number | null };
export type Criterion = { type: string; value?: number };
export type Target = { type: string; low?: number; high?: number; zone?: number };
export type Step = { kind: string; name: string; duration: Criterion; target: Target; repeat: Criterion; steps?: Step[];
  notes?: string; equipment?: string; weight_kg?: number; effort?: number; tempo?: string };
export type Workout = { sport: string; pool_length?: number; steps: Step[] };
export type Plan = { version?: number; id: number; date: string; time?: string; title: string; minutes: number; notes: string;
  kind?: string; workout?: Workout; completed?: boolean; completed_activity_id?: string; coach_id?: string; assignment_id?: number };
export type Summary = { activities: number; training_seconds: number; distance: number; training_hr: number | null; sleep_seconds: number | null; hrv: number | null };
export type Status = { demo: boolean; connected: boolean; running: boolean; progress: string; last_sync: string; error: string };
export type ConnectState = { available: boolean; connected: boolean; pending: boolean; reason: string };
export type Settings = { timezone: string; notifications: boolean };
export type Dashboard = { days: Day[] | null; activities: Activity[] | null; plans: Plan[] | null; summary: Summary;
  settings: Settings; status: Status; today?: Day; today_date: string; last_sleep?: Day; upcoming_plans: Plan[] | null;
  watch_delivery: ConnectState; publication_states?: Record<number, "unknown" | "outdated" | "published" | "scheduled" | "queued">; published_plans?: Record<number, boolean>; coaches?: Record<string, string> };
export type Profile = { id: string; username: string; name: string; avatar?: string; trainer: boolean };
export type ProfileStats = { profile: Profile; steps: number | null; walking_meters: number; activities: number; longest: Activity;
  since: string; year: number; days: Day[] };
export type Series = { id: string; name: string; unit: string; color: string; step?: boolean; value_labels?: Record<number, string>;
  points: { x: number; y: number; break?: boolean }[] | null };
export type GeoPoint = { latitude: number; longitude: number; time: number };
export type Detail = { kind: string; title: string; start: number; duration: number; series: Series[] | null;
  notes: string[] | null; day?: Day; metrics?: { name: string; value: number; unit: string }[]; route?: GeoPoint[]; fetched_at?: number };
export type Feedback = { activity_id: string; comment: string; effort: number };
export type Restrictions = { hide_routes: boolean; hide_history: boolean; hide_feedback: boolean; hide_plans: boolean };
export type Relationship = { restrictions?: Restrictions; id: number; status: string; coach: Profile; athlete: Profile };
export type Assignment = { original?: Plan; id: number; relation_id: number; from_coach: boolean; status: string; plan: Plan; plan_id?: number;
  replaces_plan_id?: number; completed?: boolean; client_state?: string; client_change?: string; client_changed_at?: string;
  delivery?: { queued_at?: string; error?: string } };
export type CoachingData = { profile: Profile; relationships: Relationship[]; assignments: Assignment[] };
export type Publication = { ref: string; title: string; date: string; local: boolean; confirmed: boolean };
