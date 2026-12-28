import { ShapeUtils, Vector2 } from 'three';
import { MeshData } from '../network/meshData';
import type { BasemapKind, BasemapPolygon } from './decode';

/**
 * Ground layers below the road surface (ENU z). Each kind gets its own height so overlapping
 * polygons of different kinds never z-fight; roads sit at z ≥ 0.
 */
export const GROUND_LEVEL: Record<Exclude<BasemapKind, 'building'>, number> = {
  landuse: -0.22,
  park: -0.18,
  water: -0.14,
};

export type BasemapMeshes = Record<BasemapKind, MeshData>;

/** Triangulates ground polygons and extrudes buildings into one merged mesh per kind. */
export function buildBasemapMeshes(polygons: readonly BasemapPolygon[]): BasemapMeshes {
  const out: BasemapMeshes = { water: new MeshData(), park: new MeshData(), landuse: new MeshData(), building: new MeshData() };
  for (const p of polygons) {
    if (p.kind === 'building') extrude(out.building, p);
    else flat(out[p.kind], p.rings, GROUND_LEVEL[p.kind]);
  }
  return out;
}

/** Drops consecutive duplicate vertices (and repeated closing vertex) that produce degenerate Earcut slivers. */
function cleanRing(ring: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const pt of ring) {
    const prev = out.at(-1);
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-5) out.push([pt[0], pt[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 1e-5) {
    out.pop();
  }
  return out;
}

/** Twice the signed 2D area of triangle (a, b, c); positive = CCW (+Y upward normal in Three.js). */
function signedArea2(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/**
 * Triangles of a polygon with holes (indices into the cleaned rings' vertices in order). Generalised tiles at
 * low zoom contain holes that touch their outer ring; earcut then bridges them with long horizontal
 * slivers (stripes across the map, #130). When the triangles do not cover the polygon's area, the
 * outer ring alone is used: a hole drawn filled is far less visible than a stripe.
 */
export function triangulate(rings: readonly (readonly [number, number])[][]): number[][] {
  const [outer, ...holes] = rings.map((r) => r.map(([x, y]) => new Vector2(x, y)));
  if (!outer || outer.length < 3) return [];
  if (holes.length === 0) return ShapeUtils.triangulateShape(outer, []);
  const tris = ShapeUtils.triangulateShape(outer, holes);
  const points = [outer, ...holes].flat();
  const covered = tris.reduce((sum, [a, b, c]) => sum + Math.abs(ShapeUtils.area([points[a!]!, points[b!]!, points[c!]!])), 0);
  const expected = Math.abs(ShapeUtils.area(outer)) - holes.reduce((sum, h) => sum + Math.abs(ShapeUtils.area(h)), 0);
  if (expected > 0 && Math.abs(covered - expected) <= 0.01 * expected) return tris;
  return ShapeUtils.triangulateShape(outer, []);
}

function flat(mesh: MeshData, rings: [number, number][][], z: number): void {
  const cleaned = rings.map(cleanRing).filter((r) => r.length >= 3);
  if (cleaned.length === 0) return;
  const tris = triangulate(cleaned);
  if (tris.length === 0) return;
  const flatPts = cleaned.flat();
  const base = mesh.vertexCount;
  for (const [x, y] of flatPts) mesh.vertex([x, y, z]);
  for (const [a, b, c] of tris) {
    const pa = flatPts[a!];
    const pb = flatPts[b!];
    const pc = flatPts[c!];
    if (!pa || !pb || !pc) continue;
    const area2 = signedArea2(pa, pb, pc);
    if (Math.abs(area2) < 1e-6) continue;
    // Enforce consistent CCW (+Y) winding so vertices never cancel/invert normals across adjacent triangles.
    if (area2 > 0) mesh.triangle(base + a!, base + b!, base + c!);
    else mesh.triangle(base + a!, base + c!, base + b!);
  }
}

/** Twice the signed 2D area of a polygon ring in ENU; > 0 = CCW, < 0 = CW. */
function ringSignedArea2(ring: readonly [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[(i + 1) % ring.length]!;
    sum += ax * by - bx * ay;
  }
  return sum;
}

function extrude(mesh: MeshData, p: BasemapPolygon): void {
  const top = p.height ?? 10;
  const bottom = Math.min(p.minHeight ?? 0, top - 0.5);
  flat(mesh, p.rings, top);
  for (let r = 0; r < p.rings.length; r++) {
    const cleaned = cleanRing(p.rings[r]!);
    if (cleaned.length < 3) continue;
    const area2 = ringSignedArea2(cleaned);
    if (Math.abs(area2) < 1e-6) continue;
    // Wall quads emit outward normals to the RIGHT of edge A → B:
    // outer footprints (r === 0) must be CCW (area > 0) so walls face outward;
    // courtyard holes (r > 0) must be CW (area < 0) so walls face into the courtyard.
    const wantCcw = r === 0;
    const ring = (area2 > 0) === wantCcw ? cleaned : [...cleaned].reverse();
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i]!;
      const [bx, by] = ring[(i + 1) % ring.length]!;
      mesh.fan([
        [ax, ay, bottom],
        [bx, by, bottom],
        [bx, by, top],
        [ax, ay, top],
      ]);
    }
  }
}
