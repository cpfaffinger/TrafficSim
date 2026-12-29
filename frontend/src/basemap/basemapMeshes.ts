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

export interface FacadeStyleSpec {
  readonly id: string;
  readonly file: string;
  /** Physical metres spanned by one full horizontal repeat of the texture. */
  readonly tileWidthM: number;
  /** Physical metres spanned by one full vertical repeat of the texture. */
  readonly tileHeightM: number;
}

export interface RoofStyleSpec {
  readonly id: string;
  readonly file: string;
  /** Physical metres spanned by one repeat of the roof tile texture. */
  readonly tileSizeM: number;
}

/** Curated CC0 1.0 ambientCG architectural facade textures (real-world floor scale ~3 m/storey). */
export const BUILDING_FACADE_STYLES: readonly FacadeStyleSpec[] = [
  { id: 'brick', file: 'facade-brick.jpg', tileWidthM: 18, tileHeightM: 18 },
  { id: 'classic', file: 'facade-classic.jpg', tileWidthM: 18, tileHeightM: 18 },
  { id: 'modern', file: 'facade-modern.jpg', tileWidthM: 24, tileHeightM: 24 },
  { id: 'sandstone', file: 'facade-sandstone.jpg', tileWidthM: 22, tileHeightM: 22 },
];

/** Curated CC0 1.0 ambientCG roof tile textures (Austrian/European terracotta, clay & modern slate). */
export const BUILDING_ROOF_STYLES: readonly RoofStyleSpec[] = [
  { id: 'terracotta', file: 'roof-terracotta.jpg', tileSizeM: 8 },
  { id: 'clay', file: 'roof-clay.jpg', tileSizeM: 8 },
  { id: 'slate', file: 'roof-slate.jpg', tileSizeM: 10 },
];

export const BUILDING_TEXTURE_ATTRIBUTIONS = ['Building textures: ambientCG (CC0 1.0)'] as const;

export type BasemapMeshes = Record<BasemapKind, MeshData> & {
  /** UV-mapped extruded building walls, one merged mesh per facade style in `BUILDING_FACADE_STYLES`. */
  buildingWalls: MeshData[];
  /** UV-mapped building roofs, one merged mesh per roof style in `BUILDING_ROOF_STYLES`. */
  buildingRoofs: MeshData[];
};

/** Deterministically picks matching facade and roof style indices from a building's position & height. */
export function pickBuildingStyle(cx: number, cy: number, height: number): { facade: number; roof: number } {
  const gx = Math.round(cx * 2);
  const gy = Math.round(cy * 2);
  let h = (Math.imul(gx, 374761393) + Math.imul(gy, 668265263)) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  const r = ((h ^ (h >>> 16)) >>> 0) % 100;

  if (height >= 16) {
    // Taller urban / commercial buildings favor modern concrete & sandstone facades with slate roofs.
    const facade = r < 42 ? 2 : r < 76 ? 3 : r < 90 ? 1 : 0;
    const roof = r < 75 ? 2 : 0;
    return { facade, roof };
  }
  if (height >= 10) {
    // Mid-rise European blocks mix warm brick, classic townhouses and modern facades.
    const facade = r < 35 ? 0 : r < 65 ? 1 : r < 85 ? 3 : 2;
    const roof = facade >= 2 ? 2 : r % 2 === 0 ? 0 : 1;
    return { facade, roof };
  }
  // Low-rise residential houses favor warm brick/classic facades and terracotta/clay roofs.
  const facade = r < 45 ? 0 : r < 80 ? 1 : r < 92 ? 3 : 2;
  const roof = r < 52 ? 0 : r < 85 ? 1 : 2;
  return { facade, roof };
}

/** Triangulates ground polygons and extrudes buildings into one merged mesh per kind & style. */
export function buildBasemapMeshes(polygons: readonly BasemapPolygon[]): BasemapMeshes {
  const out: BasemapMeshes = {
    water: new MeshData(),
    park: new MeshData(),
    landuse: new MeshData(),
    building: new MeshData(),
    buildingWalls: BUILDING_FACADE_STYLES.map(() => new MeshData()),
    buildingRoofs: BUILDING_ROOF_STYLES.map(() => new MeshData()),
  };
  for (const p of polygons) {
    if (p.kind === 'building') {
      extrude(out.building, p);
      extrudeTextured(out.buildingWalls, out.buildingRoofs, p);
    } else {
      flat(out[p.kind], p.rings, GROUND_LEVEL[p.kind]);
    }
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

function flat(mesh: MeshData, rings: [number, number][][], z: number, uvTileSizeM?: number): void {
  const cleaned = rings.map(cleanRing).filter((r) => r.length >= 3);
  if (cleaned.length === 0) return;
  const tris = triangulate(cleaned);
  if (tris.length === 0) return;
  const flatPts = cleaned.flat();
  const base = mesh.vertexCount;
  if (uvTileSizeM && uvTileSizeM > 0) {
    for (const [x, y] of flatPts) mesh.vertexUv([x, y, z], x / uvTileSizeM, y / uvTileSizeM);
  } else {
    for (const [x, y] of flatPts) mesh.vertex([x, y, z]);
  }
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

function extrudeTextured(walls: MeshData[], roofs: MeshData[], p: BasemapPolygon): void {
  const outer = p.rings[0] ? cleanRing(p.rings[0]) : [];
  if (outer.length < 3) return;
  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of outer) {
    sumX += x;
    sumY += y;
  }
  const top = p.height ?? 10;
  const bottom = Math.min(p.minHeight ?? 0, top - 0.5);
  const wallH = Math.max(0.5, top - bottom);
  const { facade, roof } = pickBuildingStyle(sumX / outer.length, sumY / outer.length, wallH);

  const wallSpec = BUILDING_FACADE_STYLES[facade]!;
  const roofSpec = BUILDING_ROOF_STYLES[roof]!;
  const wallMesh = walls[facade]!;
  const roofMesh = roofs[roof]!;

  flat(roofMesh, p.rings, top, roofSpec.tileSizeM);

  const vTop = wallH / wallSpec.tileHeightM;
  for (let r = 0; r < p.rings.length; r++) {
    const cleaned = cleanRing(p.rings[r]!);
    if (cleaned.length < 3) continue;
    const area2 = ringSignedArea2(cleaned);
    if (Math.abs(area2) < 1e-6) continue;
    const wantCcw = r === 0;
    const ring = (area2 > 0) === wantCcw ? cleaned : [...cleaned].reverse();
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i]!;
      const [bx, by] = ring[(i + 1) % ring.length]!;
      const edgeLen = Math.hypot(bx - ax, by - ay);
      if (edgeLen < 1e-4) continue;
      const uEnd = edgeLen / wallSpec.tileWidthM;
      const i0 = wallMesh.vertexUv([ax, ay, bottom], 0, 0);
      const i1 = wallMesh.vertexUv([bx, by, bottom], uEnd, 0);
      const i2 = wallMesh.vertexUv([bx, by, top], uEnd, vTop);
      const i3 = wallMesh.vertexUv([ax, ay, top], 0, vTop);
      wallMesh.quad(i0, i1, i2, i3);
    }
  }
}
