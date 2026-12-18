import type { GpsPosition, MatchedInterval } from './tracking-types';

// Display-only Douglas–Peucker simplification, in metres. Each GPS segment is
// processed separately; retained vertices are real fixes, never invented points.
export function simplifyGpsPath<T extends Pick<GpsPosition, 'latitude' | 'longitude'>>(points: readonly T[], toleranceMeters = 8): T[] {
  if (points.length < 3 || toleranceMeters <= 0) return [...points];
  const scaleY = 6371000 * Math.PI / 180;
  const scaleX = scaleY * Math.cos(points[0].latitude * Math.PI / 180);
  const origin = points[0];
  const xy = points.map(p => ({ x: (p.longitude - origin.longitude) * scaleX, y: (p.latitude - origin.latitude) * scaleY }));
  const keep = new Set([0, points.length - 1]);
  const pending = [[0, points.length - 1]];
  while (pending.length) {
    const [start, end] = pending.pop()!;
    const a = xy[start], b = xy[end], dx = b.x - a.x, dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    let maximum = toleranceMeters * toleranceMeters, farthest = -1;
    for (let i = start + 1; i < end; i++) {
      const p = xy[i];
      const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
      const distance2 = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
      if (distance2 > maximum) { maximum = distance2; farthest = i; }
    }
    if (farthest !== -1) { keep.add(farthest); pending.push([start, farthest], [farthest, end]); }
  }
  return points.filter((_, i) => keep.has(i));
}


// Preserve measured GPS edges outside the adjusted geometry. Keep each original
// segment separate, so a fallback cannot connect across a loss of GPS signal.
export function uncoveredGpsSegments<T extends Pick<GpsPosition, 'reportedAt'>>(segments: T[][], intervals: readonly MatchedInterval[]): T[][] {
  const bounds = intervals.map(interval => [Date.parse(interval.from), Date.parse(interval.to)])
    .filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && from < to)
    .sort((a, b) => a[0] - b[0]);
  const coverage: number[][] = [];
  for (const interval of bounds) {
    const last = coverage.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else coverage.push(interval);
  }
  return segments.flatMap(segment => {
    const missing: T[][] = [];
    let run: T[] | undefined;
    let intervalIndex = 0;
    for (let i = 1; i < segment.length; i++) {
      const from = Date.parse(segment[i - 1].reportedAt), to = Date.parse(segment[i].reportedAt);
      while (coverage[intervalIndex] && coverage[intervalIndex][1] <= from) intervalIndex++;
      const interval = coverage[intervalIndex];
      if (interval && interval[0] <= from && to <= interval[1]) {
        run = undefined;
      } else if (run) {
        run.push(segment[i]);
      } else {
        run = [segment[i - 1], segment[i]];
        missing.push(run);
      }
    }
    return missing;
  });
}
