export function scrollIntent(previous: number, current: number, effort: number, threshold = 26) {
  const delta = Math.max(0, current) - Math.max(0, previous);
  if (current <= 8) return { effort: 0, hidden: false };
  if (Math.abs(delta) < 1) return { effort };
  const travel = Math.sign(delta) === Math.sign(effort) ? effort + delta : delta;
  return Math.abs(travel) < threshold ? { effort: travel } : { effort: 0, hidden: travel > 0 };
}
