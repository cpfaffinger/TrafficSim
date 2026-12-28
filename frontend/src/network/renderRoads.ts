import { linkWidth } from './buildContext';
import { cumulativeLengths, slicePolyline } from './polyline';
import type { Link, NetworkPackage, Polyline, Vec3 } from './types';

// Offset curves in stored imports can double back just after a junction cut.
// Keep the cut point (shared with connectors) and discard only short reversed legs.
function reversed(a: Vec3, b: Vec3, c: Vec3): boolean {
  const x = b[0] - a[0], y = b[1] - a[1];
  return Math.hypot(x, y) < 1 && x * (c[0] - b[0]) + y * (c[1] - b[1]) <= 0;
}

function clean(line: Polyline): Polyline {
  if (line.length < 3) return line;
  let points = line;
  if (reversed(line[0]!, line[1]!, line[2]!)) points = [line[0]!, ...line.slice(2)];
  if (points.length >= 3 && reversed(points.at(-1)!, points.at(-2)!, points.at(-3)!)) {
    points = [...points.slice(0, -2), points.at(-1)!];
  }
  return points;
}

function trim(line: Polyline, start: number, end: number): Polyline {
  const points = clean(line);
  if (!start && !end) return points;
  const cum = cumulativeLengths(points);
  const length = cum.at(-1) ?? 0;
  return slicePolyline(points, Math.min(start, length / 3), length - Math.min(end, length / 3), cum);
}

/** Render-only cuts shared by asphalt, markings and structures. Never change simulation paths. */
export function renderRoads(pkg: NetworkPackage): NetworkPackage & { tapers: Set<string> } {
  const degree = new Map<string, number>();
  for (const link of pkg.links) {
    for (const id of [link.from, link.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
  }
  const byId = new Map(pkg.links.map((link) => [link.id, link]));
  const starts = new Map<Link, number>();
  const ends = new Map<Link, number>();
  const seams = new Set<string>();
  for (const c of pkg.connectors) {
    if (degree.get(c.node) !== 2 || seams.has(c.node) || c.turn !== 'through') continue;
    const a = byId.get(c.fromLink), b = byId.get(c.toLink);
    if (!a || !b || a === b || a.structure !== 'none' || b.structure !== 'none') continue;
    if (a.assumed.includes('taperEnd') || b.assumed.includes('taperStart')) continue;
    const delta = linkWidth(b) - linkWidth(a);
    const p = a.geometry.at(-1)!, q = b.geometry[0]!;
    if (Math.abs(delta) < 1 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1) continue;
    // Open space on the narrow side, so vehicles stay inside the widening pavement.
    const distance = Math.min(20, Math.abs(delta) * 2);
    if (delta > 0) ends.set(a, distance);
    else starts.set(b, distance);
    seams.add(c.node);
  }
  const links = pkg.links.map((link) => {
    const start = starts.get(link) ?? 0, end = ends.get(link) ?? 0;
    const geometry = trim(link.geometry, start, end);
    const lanes = link.lanes.map((lane) => {
      const points = trim(lane.geometry, start, end);
      return points === lane.geometry ? lane : { ...lane, geometry: points };
    });
    const result = { ...link, geometry, lanes };
    byId.set(link.id, result);
    return result;
  });
  const connectors = pkg.connectors.map((c) => {
    if (!seams.has(c.node)) return c;
    const a = byId.get(c.fromLink)!.lanes[c.fromLane]!;
    const b = byId.get(c.toLink)!.lanes[c.toLane]!;
    return { ...c, geometry: [a.geometry.at(-1)!, b.geometry[0]!] };
  });
  return { ...pkg, links, connectors, tapers: seams };
}
