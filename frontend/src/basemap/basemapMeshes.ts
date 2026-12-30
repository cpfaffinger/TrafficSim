import { ShapeUtils, Vector2 } from 'three';
import { hexToLinearRgb, MeshData } from '../network/meshData';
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
  /** Harmonious per-building sRGB vertex-colour tints applied over the base texture. */
  readonly tints: readonly number[];
}

export interface RoofStyleSpec {
  readonly id: string;
  readonly file: string;
  /** Physical metres spanned by one repeat of the roof texture. */
  readonly tileSizeM: number;
  /** Harmonious per-building sRGB vertex-colour tints applied over the roof texture. */
  readonly tints: readonly number[];
}

/**
 * Curated CC0 1.0 architectural facade styles (real-world floor scale ~3–3.6 m/storey).
 * Neutral plaster/cladding textures multiply with per-building vertex colour tints to produce
 * dozens of authentic Central European residential, civic, office and commercial facades with
 * zero extra draw calls.
 */
export const BUILDING_FACADE_STYLES: readonly FacadeStyleSpec[] = [
  {
    id: 'altbau',
    file: 'facade-altbau.jpg',
    tileWidthM: 18,
    tileHeightM: 18,
    // Viennese / Central European plaster palette: warm ivory, Schönbrunn ochre, cream, pale apricot, sage, sand, alabaster, chalk rose.
    tints: [0xf6efe0, 0xf2dfa8, 0xefe3ce, 0xecd0bc, 0xd8e0d2, 0xe7decb, 0xe9ecee, 0xead6d0],
  },
  {
    id: 'residential',
    file: 'facade-residential.jpg',
    tileWidthM: 18,
    tileHeightM: 16,
    // Modern European Neubau apartment stucco palette.
    tints: [0xf5f5f2, 0xebe8e0, 0xe0e3e6, 0xe4ddd2, 0xd8dcd8, 0xf0e7d8],
  },
  {
    id: 'brick',
    file: 'facade-brick.jpg',
    tileWidthM: 18,
    tileHeightM: 18,
    tints: [0xffffff, 0xf4e4da, 0xeed8cc, 0xe8e2dc],
  },
  {
    id: 'classic',
    file: 'facade-classic.jpg',
    tileWidthM: 18,
    tileHeightM: 18,
    tints: [0xffffff, 0xf5efe6, 0xece6dc],
  },
  {
    id: 'modern',
    file: 'facade-modern.jpg',
    tileWidthM: 24,
    tileHeightM: 24,
    tints: [0xffffff, 0xf2f4f7, 0xedeae4, 0xe4e9ef],
  },
  {
    id: 'glass',
    file: 'facade-glass.jpg',
    tileWidthM: 24,
    tileHeightM: 24,
    tints: [0xffffff, 0xe4f0fa, 0xdce8f0, 0xe8eef4],
  },
  {
    id: 'stone',
    file: 'facade-stone.jpg',
    tileWidthM: 22,
    tileHeightM: 22,
    tints: [0xffffff, 0xf6efe2, 0xeee8dc, 0xe6e8eb],
  },
  {
    id: 'sandstone',
    file: 'facade-sandstone.jpg',
    tileWidthM: 22,
    tileHeightM: 22,
    tints: [0xffffff, 0xf6ecdc, 0xebe4d6],
  },
  {
    id: 'panel',
    file: 'facade-panel.jpg',
    tileWidthM: 22,
    tileHeightM: 22,
    tints: [0xffffff, 0xe6ecf2, 0xeeece8],
  },
  {
    id: 'industrial',
    file: 'facade-industrial.jpg',
    tileWidthM: 24,
    tileHeightM: 12,
    // Commercial / warehouse / retail hall architectural cladding palette.
    tints: [0xeaecef, 0xe5e0d6, 0xd8dfe6, 0xf0efea, 0xcfd6dc, 0xded9cf],
  },
];

/** Curated CC0 1.0 roof materials: architectural flat-roof surfaces (0..2) and pitched roof tiles (3..5). */
export const BUILDING_ROOF_STYLES: readonly RoofStyleSpec[] = [
  {
    id: 'concrete',
    file: 'roof-concrete.jpg',
    tileSizeM: 14,
    // Light architectural concrete, cool membrane, warm stone, dark bitumen charcoal, and natural green sedum roof.
    tints: [0xd6d4ce, 0xc8ccd0, 0xdedbd2, 0x9ea2a6, 0x7e8388, 0x8fa17c],
  },
  {
    id: 'gravel',
    file: 'roof-gravel.jpg',
    tileSizeM: 7,
    // Light European flat-roof ballast gravel variants.
    tints: [0xebe9e4, 0xdedad2, 0xd6dbe0, 0xe4ddd0],
  },
  {
    id: 'metal',
    file: 'roof-metal.jpg',
    tileSizeM: 6,
    // Standing-seam zinc, silver-aluminium, slate-blue metal, and anthracite cladding.
    tints: [0xd8dde2, 0xc4ccd4, 0xa8b4be, 0x8b949e, 0xd0d0cc],
  },
  {
    id: 'terracotta',
    file: 'roof-terracotta.jpg',
    tileSizeM: 5.5,
    // Pitched-roof clay tiles: warm terracotta, deeper russet, sun-weathered clay, muted sienna.
    tints: [0xf4e4da, 0xe6cec0, 0xfff0e4, 0xdcc4b4],
  },
  {
    id: 'anthracite',
    file: 'roof-anthracite.jpg',
    tileSizeM: 5.5,
    // Crisp modern Austrian dark grey / graphite pitched tiles.
    tints: [0xf2f4f8, 0xdde2e8, 0xe8e4e0, 0xcfd6de],
  },
  {
    id: 'slate',
    file: 'roof-slate.jpg',
    tileSizeM: 6.5,
    // Weathered European slate tiles.
    tints: [0xeaeef2, 0xdad6d2, 0xd0dae2],
  },
];

const ROOF_CONCRETE = 0;
const ROOF_GRAVEL = 1;
const ROOF_METAL = 2;
const ROOF_TERRACOTTA = 3;
const ROOF_ANTHRACITE = 4;
const ROOF_SLATE = 5;

/** Subtle warm/cool architectural stone tones for untextured plain building mode. */
const PLAIN_BUILDING_TINTS = [0xe8e4dc, 0xe2dfd7, 0xdcdad2, 0xebe6db, 0xd9dde0, 0xe6dfd6] as const;

/** Coping & rooftop structure colours (sRGB hex). */
const COPING_TINTS = [0xe4e2dc, 0xd8dadf, 0xded9cf, 0xcfd3d8] as const;
const PENTHOUSE_WALL_TINTS = [0xdcdad4, 0xd4d7dc, 0xe2ddd4] as const;
const HVAC_METAL_TINT = hexToLinearRgb(0xc6ccd2);
const SKYLIGHT_GLASS_TINT = hexToLinearRgb(0x7c98b0);

export const BUILDING_TEXTURE_ATTRIBUTIONS = ['Building textures: ambientCG (CC0 1.0)'] as const;

export type RoofShape = 'flat' | 'hipped' | 'gable';

export interface BuildingFootprintStats {
  readonly area: number;
  readonly longLen: number;
  readonly shortLen: number;
  readonly fillRatio: number;
  readonly isConvex: boolean;
  readonly hasHoles: boolean;
  readonly vertexCount: number;
}

export interface BuildingStyleChoice {
  readonly facade: number;
  readonly roof: number;
  readonly wallTintHex: number;
  readonly roofTintHex: number;
  readonly copingTintHex: number;
  readonly roofShape: RoofShape;
  readonly hasRooftopDetails: boolean;
}

export type BasemapMeshes = Record<BasemapKind, MeshData> & {
  /** UV-mapped & vertex-tinted extruded building walls, one merged mesh per facade style in `BUILDING_FACADE_STYLES`. */
  buildingWalls: MeshData[];
  /** UV-mapped & vertex-tinted building roofs (flat parapets, rooftop details & pitched roofs), one merged mesh per style in `BUILDING_ROOF_STYLES`. */
  buildingRoofs: MeshData[];
};

export interface BuildBasemapOptions {
  /**
   * Nominal ground elevation `(east, north) => z` (m, ENU) used as the height datum for building
   * roofs and elevated parts (`minHeight > 0`), e.g. raw `terrainHeightAt`. Defaults to `0`.
   */
  buildingDatumAt?: (east: number, north: number) => number;
  /**
   * Rendered terrain/ground surface elevation `(east, north) => z` (m, ENU) used to extend
   * ground-level building walls (`minHeight <= 0`) down into the terrain so they never float on
   * slopes, terrain offsets or road-carved corridors.
   */
  buildingGroundAt?: (east: number, north: number) => number;
}

/** Distance (m) between terrain samples along a building wall edge when anchoring its base. */
const EDGE_GROUND_SAMPLE_STEP = 4;
/** Extra depth (m) below the lowest rendered terrain point so Z-buffer clipping leaves zero gap. */
const FOUNDATION_EMBED = 1.0;

/** Highest nominal terrain elevation under a building's outer footprint (keeps roofs level and never buried). */
function footprintDatumZ(
  outer: readonly [number, number][],
  datumAt: (east: number, north: number) => number,
): number {
  if (outer.length === 0) return 0;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of outer) {
    sumX += x;
    sumY += y;
    const z = datumAt(x, y);
    if (z > maxZ) maxZ = z;
  }
  const centerZ = datumAt(sumX / outer.length, sumY / outer.length);
  return centerZ > maxZ ? centerZ : maxZ;
}

/** Lowest rendered ground/terrain height along a building wall edge `(ax, ay) -> (bx, by)`. */
function minEdgeGroundZ(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  groundAt: (east: number, north: number) => number,
): number {
  const len = Math.hypot(bx - ax, by - ay);
  const steps = Math.max(1, Math.ceil(len / EDGE_GROUND_SAMPLE_STEP));
  let minZ = Infinity;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const z = groundAt(ax + (bx - ax) * t, ay + (by - ay) * t);
    if (z < minZ) minZ = z;
  }
  return minZ;
}

function hash2d(cx: number, cy: number, salt: number): number {
  const gx = Math.round(cx * 2);
  const gy = Math.round(cy * 2);
  let h = (Math.imul(gx, 374761393) + Math.imul(gy, 668265263) + Math.imul(salt, 2246822519)) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function pickWeighted(r100: number, weights: readonly (readonly [number, number])[]): number {
  let acc = 0;
  for (const [value, weight] of weights) {
    acc += weight;
    if (r100 < acc) return value;
  }
  return weights[weights.length - 1]![0];
}

/**
 * Deterministically chooses facade style, roof material, harmonious vertex-colour tints, and 3D roof
 * shape (`flat` with parapet vs `hipped`/`gable` pitched roof) from a building's position, height,
 * and footprint geometry.
 */
export function pickBuildingStyle(
  cx: number,
  cy: number,
  height: number,
  footprint?: BuildingFootprintStats,
): BuildingStyleChoice {
  const h0 = hash2d(cx, cy, 1);
  const h1 = hash2d(cx, cy, 2);
  const h2 = hash2d(cx, cy, 3);
  const rFacade = h0 % 100;
  const rRoof = h1 % 100;
  const rShape = h2 % 100;

  const area = footprint?.area ?? 220;
  const shortLen = footprint?.shortLen ?? 12;
  const longLen = footprint?.longLen ?? 18;
  const fillRatio = footprint?.fillRatio ?? 0.9;
  const isConvex = footprint?.isConvex ?? true;
  const hasHoles = footprint?.hasHoles ?? false;
  const vertexCount = footprint?.vertexCount ?? 4;

  const canPitch =
    !hasHoles &&
    isConvex &&
    height < 14.5 &&
    area >= 35 &&
    area <= 520 &&
    shortLen >= 4.5 &&
    shortLen <= 17.5 &&
    fillRatio >= 0.78;

  const isLowHall = !hasHoles && height <= 8.5 && area >= 440;
  const isLargeComplex = hasHoles || area >= 480 || shortLen > 18 || fillRatio < 0.78;

  let facade: number;
  let roof: number;
  let roofShape: RoofShape = 'flat';
  let hasRooftopDetails = false;

  if (height >= 15) {
    // Tall urban / office / high-rise blocks: modern glass, concrete grid, stone & panel facades with flat parapet roofs.
    facade = pickWeighted(rFacade, [
      [5, 26], // glass
      [4, 22], // modern
      [6, 18], // stone
      [7, 14], // sandstone
      [8, 10], // panel
      [1, 10], // residential Neubau
    ]);
    roof = pickWeighted(rRoof, [
      [ROOF_CONCRETE, 46],
      [ROOF_GRAVEL, 34],
      [ROOF_METAL, 20],
    ]);
    hasRooftopDetails = area >= 180;
  } else if (isLowHall) {
    // Commercial, retail, supermarket & warehouse halls: ribbed cladding & modern facades with zinc/gravel/concrete flat roofs.
    facade = pickWeighted(rFacade, [
      [9, 44], // industrial
      [4, 20], // modern
      [8, 16], // panel
      [1, 12], // residential
      [6, 8], // stone
    ]);
    roof = pickWeighted(rRoof, [
      [ROOF_METAL, 42],
      [ROOF_GRAVEL, 32],
      [ROOF_CONCRETE, 26],
    ]);
    hasRooftopDetails = area >= 220;
  } else if (isLargeComplex) {
    // Mid-rise apartment complexes, L/U-shaped blocks & courtyard perimeter blocks (Gründerzeit + Neubau mix).
    facade = pickWeighted(rFacade, [
      [0, 34], // altbau (rich European plaster palette)
      [1, 28], // residential Neubau
      [4, 12], // modern
      [6, 10], // stone
      [2, 8], // brick
      [5, 8], // glass
    ]);
    roof = pickWeighted(rRoof, [
      [ROOF_CONCRETE, 38],
      [ROOF_GRAVEL, 34],
      [ROOF_METAL, 28],
    ]);
    hasRooftopDetails = area >= 240;
  } else {
    // Small-to-medium residential houses, villas & historic townhouses.
    facade = pickWeighted(rFacade, [
      [0, 42], // altbau plaster
      [1, 28], // residential stucco
      [2, 14], // brick
      [3, 8], // classic
      [6, 8], // stone
    ]);
    if (canPitch && rShape < 72) {
      const aspect = longLen / Math.max(shortLen, 1);
      roofShape = vertexCount === 4 && aspect >= 1.15 && rShape < 36 ? 'gable' : 'hipped';
      roof = pickWeighted(rRoof, [
        [ROOF_TERRACOTTA, 42],
        [ROOF_ANTHRACITE, 36],
        [ROOF_SLATE, 12],
        [ROOF_METAL, 10],
      ]);
    } else {
      roofShape = 'flat';
      roof = pickWeighted(rRoof, [
        [ROOF_GRAVEL, 38],
        [ROOF_CONCRETE, 38],
        [ROOF_METAL, 24],
      ]);
      hasRooftopDetails = area >= 240;
    }
  }

  const wallPalette = BUILDING_FACADE_STYLES[facade]!.tints;
  const roofPalette = BUILDING_ROOF_STYLES[roof]!.tints;
  const wallTintHex = wallPalette[(h0 >>> 8) % wallPalette.length]!;
  // Keep sedum green roofs (~last entry in concrete palette) around ~14% of concrete roofs for authentic Austrian urban greenery.
  let roofTintHex: number;
  if (roof === ROOF_CONCRETE) {
    const idx = (h1 >>> 8) % 100;
    roofTintHex = idx < 14 ? roofPalette[5]! : roofPalette[idx % 5]!;
  } else {
    roofTintHex = roofPalette[(h1 >>> 8) % roofPalette.length]!;
  }
  const copingTintHex = COPING_TINTS[(h2 >>> 8) % COPING_TINTS.length]!;

  return { facade, roof, wallTintHex, roofTintHex, copingTintHex, roofShape, hasRooftopDetails };
}

/** Triangulates ground polygons and extrudes buildings into one merged mesh per kind & style. */
export function buildBasemapMeshes(polygons: readonly BasemapPolygon[], options?: BuildBasemapOptions): BasemapMeshes {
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
      extrude(out.building, p, options);
      extrudeTextured(out.buildingWalls, out.buildingRoofs, p, options);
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

interface OrientedBox {
  readonly cx: number;
  readonly cy: number;
  readonly ux: number;
  readonly uy: number;
  readonly vx: number;
  readonly vy: number;
  readonly longLen: number;
  readonly shortLen: number;
}

/** Computes a minimum-area oriented bounding box for a 2D polygon ring (axes aligned to its dominant walls). */
function orientedBoundingBox(ring: readonly [number, number][]): OrientedBox {
  let bestArea = Infinity;
  let bestUx = 1;
  let bestUy = 0;
  let bestMinU = 0;
  let bestMaxU = 1;
  let bestMinV = 0;
  let bestMaxV = 1;

  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-4) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const vx = -uy;
    const vy = ux;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [px, py] of ring) {
      const u = px * ux + py * uy;
      const v = px * vx + py * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      bestUx = ux;
      bestUy = uy;
      bestMinU = minU;
      bestMaxU = maxU;
      bestMinV = minV;
      bestMaxV = maxV;
    }
  }

  let spanU = bestMaxU - bestMinU;
  let spanV = bestMaxV - bestMinV;
  let ux = bestUx;
  let uy = bestUy;
  let vx = -bestUy;
  let vy = bestUx;
  let midU = (bestMinU + bestMaxU) * 0.5;
  let midV = (bestMinV + bestMaxV) * 0.5;

  // Ensure (ux, uy) is always the LONGER axis and (vx, vy) is the SHORTER axis.
  if (spanV > spanU) {
    const tmpU = ux;
    const tmpUy = uy;
    ux = vx;
    uy = vy;
    vx = -tmpU;
    vy = -tmpUy;
    const tmpSpan = spanU;
    spanU = spanV;
    spanV = tmpSpan;
    const tmpMid = midU;
    midU = midV;
    midV = -tmpMid;
  }

  return {
    cx: ux * midU + vx * midV,
    cy: uy * midU + vy * midV,
    ux,
    uy,
    vx,
    vy,
    longLen: Math.max(spanU, 0.1),
    shortLen: Math.max(spanV, 0.1),
  };
}

/** True if a CCW ring is strictly/weakly convex (no reflex vertices). */
function isRingConvex(ccwRing: readonly [number, number][]): boolean {
  const n = ccwRing.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ccwRing[i]!;
    const b = ccwRing[(i + 1) % n]!;
    const c = ccwRing[(i + 2) % n]!;
    if (signedArea2(a, b, c) < -1e-3) return false;
  }
  return true;
}

/** Ray-casting point-in-ring test in ENU 2D. */
function pointInRing(x: number, y: number, ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Minimum planar distance from `(x, y)` to any edge of `ring`. */
function distToRing(x: number, y: number, ring: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[(i + 1) % ring.length]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    if (d < best) best = d;
  }
  return best;
}

/** True if `(x, y)` lies inside `outer`, outside all `holes`, and at least `margin` m from every wall. */
function pointSafelyInside(x: number, y: number, rings: readonly (readonly [number, number][])[], margin: number): boolean {
  const outer = rings[0];
  if (!outer || !pointInRing(x, y, outer)) return false;
  if (distToRing(x, y, outer) < margin) return false;
  for (let r = 1; r < rings.length; r++) {
    const hole = rings[r]!;
    if (pointInRing(x, y, hole) || distToRing(x, y, hole) < margin) return false;
  }
  return true;
}

function flat(
  mesh: MeshData,
  rings: readonly [number, number][][],
  z: number,
  uvTileSizeM?: number,
  uvAxes?: { ux: number; uy: number; vx: number; vy: number },
): void {
  const cleaned = rings.map(cleanRing).filter((r) => r.length >= 3);
  if (cleaned.length === 0) return;
  const tris = triangulate(cleaned);
  if (tris.length === 0) return;
  const flatPts = cleaned.flat();
  const base = mesh.vertexCount;
  if (uvTileSizeM && uvTileSizeM > 0) {
    if (uvAxes) {
      for (const [x, y] of flatPts) {
        const u = (x * uvAxes.ux + y * uvAxes.uy) / uvTileSizeM;
        const v = (x * uvAxes.vx + y * uvAxes.vy) / uvTileSizeM;
        mesh.vertexUv([x, y, z], u, v);
      }
    } else {
      for (const [x, y] of flatPts) mesh.vertexUv([x, y, z], x / uvTileSizeM, y / uvTileSizeM);
    }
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

function extrude(mesh: MeshData, p: BasemapPolygon, options?: BuildBasemapOptions): void {
  const outer = p.rings[0] ? cleanRing(p.rings[0]) : [];
  if (outer.length >= 3) {
    let sx = 0;
    let sy = 0;
    for (const [x, y] of outer) {
      sx += x;
      sy += y;
    }
    const tint = PLAIN_BUILDING_TINTS[hash2d(sx / outer.length, sy / outer.length, 7) % PLAIN_BUILDING_TINTS.length]!;
    mesh.setColor(hexToLinearRgb(tint));
  }
  const top = p.height ?? 10;
  const minH = p.minHeight ?? 0;
  const bottom = Math.min(minH, top - 0.5);
  const isGrounded = minH <= 0;
  const datumZ = options?.buildingDatumAt && outer.length >= 3 ? footprintDatumZ(outer, options.buildingDatumAt) : 0;
  const topZ = datumZ + top;
  const nominalBottomZ = datumZ + bottom;
  flat(mesh, p.rings, topZ);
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
      const quadBottomZ =
        isGrounded && options?.buildingGroundAt
          ? Math.min(nominalBottomZ, minEdgeGroundZ(ax, ay, bx, by, options.buildingGroundAt) - FOUNDATION_EMBED)
          : nominalBottomZ;
      mesh.fan([
        [ax, ay, quadBottomZ],
        [bx, by, quadBottomZ],
        [bx, by, topZ],
        [ax, ay, topZ],
      ]);
    }
  }
  mesh.setColor(null);
}

/**
 * Emits a crisp architectural parapet rim (coping cap + recessed inner parapet wall) around every
 * oriented ring of a flat-roofed building (outer CCW, holes CW). Always safe on concave polygons
 * thanks to local edge-length-clamped inward offsets.
 */
function emitFlatParapet(
  copingMesh: MeshData,
  orientedRings: readonly (readonly [number, number][])[],
  top: number,
  deckZ: number,
  copingTintHex: number,
): void {
  const tileSize = BUILDING_ROOF_STYLES[ROOF_CONCRETE]!.tileSizeM;
  const copingTopColor = hexToLinearRgb(copingTintHex);
  // Slightly darker inner drop wall gives subtle depth contrast around the recessed deck.
  const copingInnerColor: readonly [number, number, number] = [
    copingTopColor[0] * 0.78,
    copingTopColor[1] * 0.78,
    copingTopColor[2] * 0.78,
  ];

  for (const ring of orientedRings) {
    const n = ring.length;
    if (n < 3) continue;
    const inner: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const prev = ring[(i - 1 + n) % n]!;
      const curr = ring[i]!;
      const next = ring[(i + 1) % n]!;
      const dx1 = curr[0] - prev[0];
      const dy1 = curr[1] - prev[1];
      const len1 = Math.hypot(dx1, dy1);
      const dx2 = next[0] - curr[0];
      const dy2 = next[1] - curr[1];
      const len2 = Math.hypot(dx2, dy2);
      if (len1 < 1e-4 || len2 < 1e-4) {
        inner.push([curr[0], curr[1]]);
        continue;
      }
      // Left normal of A -> B points INTO the roof solid for both CCW outer rings and CW courtyard holes.
      const n1x = -dy1 / len1;
      const n1y = dx1 / len1;
      const n2x = -dy2 / len2;
      const n2y = dx2 / len2;
      let mx = n1x + n2x;
      let my = n1y + n2y;
      const ml = Math.hypot(mx, my);
      const width = Math.min(0.42, 0.22 * Math.min(len1, len2));
      if (ml < 1e-4) {
        inner.push([curr[0] + n2x * width, curr[1] + n2y * width]);
      } else {
        mx /= ml;
        my /= ml;
        const cos = mx * n1x + my * n1y;
        const scale = cos > 0.5 ? Math.min(1.4, 1 / cos) : 1;
        inner.push([curr[0] + mx * width * scale, curr[1] + my * width * scale]);
      }
    }

    for (let i = 0; i < n; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % n]!;
      const ai = inner[i]!;
      const bi = inner[(i + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-3) continue;

      // Coping top cap at `top` (+Y upward normal).
      copingMesh.setColor(copingTopColor);
      const c0 = copingMesh.vertexUv([a[0], a[1], top], 0, 0);
      const c1 = copingMesh.vertexUv([b[0], b[1], top], len / tileSize, 0);
      const c2 = copingMesh.vertexUv([bi[0], bi[1], top], len / tileSize, 0.05);
      const c3 = copingMesh.vertexUv([ai[0], ai[1], top], 0, 0.05);
      copingMesh.quad(c0, c1, c2, c3);

      // Inner parapet vertical drop wall from `deckZ` to `top` (facing inward toward the deck).
      copingMesh.setColor(copingInnerColor);
      const w0 = copingMesh.vertexUv([bi[0], bi[1], deckZ], 0, 0);
      const w1 = copingMesh.vertexUv([ai[0], ai[1], deckZ], len / tileSize, 0);
      const w2 = copingMesh.vertexUv([ai[0], ai[1], top], len / tileSize, (top - deckZ) / tileSize);
      const w3 = copingMesh.vertexUv([bi[0], bi[1], top], 0, (top - deckZ) / tileSize);
      copingMesh.quad(w0, w1, w2, w3);
    }
  }
  copingMesh.setColor(null);
}

/** Emits an OBB-aligned architectural rooftop box (penthouse, HVAC unit or skylight) inside a flat roof. */
function emitRooftopBox(
  mesh: MeshData,
  tileSize: number,
  cx: number,
  cy: number,
  ux: number,
  uy: number,
  vx: number,
  vy: number,
  halfU: number,
  halfV: number,
  zBot: number,
  zTop: number,
  wallColor: readonly [number, number, number],
  capColor: readonly [number, number, number],
): void {
  // Four corners in CCW order in ENU (since vx = -uy, vy = ux is 90° CCW from u).
  const corners: [number, number][] = [
    [cx - ux * halfU - vx * halfV, cy - uy * halfU - vy * halfV],
    [cx + ux * halfU - vx * halfV, cy + uy * halfU - vy * halfV],
    [cx + ux * halfU + vx * halfV, cy + uy * halfU + vy * halfV],
    [cx - ux * halfU + vx * halfV, cy - uy * halfU + vy * halfV],
  ];
  const h = zTop - zBot;
  mesh.setColor(wallColor);
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % 4]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const i0 = mesh.vertexUv([a[0], a[1], zBot], 0, 0);
    const i1 = mesh.vertexUv([b[0], b[1], zBot], len / tileSize, 0);
    const i2 = mesh.vertexUv([b[0], b[1], zTop], len / tileSize, h / tileSize);
    const i3 = mesh.vertexUv([a[0], a[1], zTop], 0, h / tileSize);
    mesh.quad(i0, i1, i2, i3);
  }
  mesh.setColor(capColor);
  const t0 = mesh.vertexUv([corners[0]![0], corners[0]![1], zTop], 0, 0);
  const t1 = mesh.vertexUv([corners[1]![0], corners[1]![1], zTop], (halfU * 2) / tileSize, 0);
  const t2 = mesh.vertexUv([corners[2]![0], corners[2]![1], zTop], (halfU * 2) / tileSize, (halfV * 2) / tileSize);
  const t3 = mesh.vertexUv([corners[3]![0], corners[3]![1], zTop], 0, (halfV * 2) / tileSize);
  mesh.quad(t0, t1, t2, t3);
  mesh.setColor(null);
}

/** Places 1–3 OBB-aligned mechanical penthouses, HVAC units, or skylight strips inside large flat roofs. */
function emitRooftopDetails(
  roofs: MeshData[],
  cleanedRings: readonly (readonly [number, number][])[],
  obb: OrientedBox,
  deckZ: number,
  area: number,
  seed: number,
): void {
  const concreteMesh = roofs[ROOF_CONCRETE]!;
  const metalMesh = roofs[ROOF_METAL]!;
  const concreteTile = BUILDING_ROOF_STYLES[ROOF_CONCRETE]!.tileSizeM;
  const metalTile = BUILDING_ROOF_STYLES[ROOF_METAL]!.tileSizeM;

  const tryPlace = (
    mesh: MeshData,
    tileSize: number,
    offU: number,
    offV: number,
    halfU: number,
    halfV: number,
    height: number,
    wallCol: readonly [number, number, number],
    capCol: readonly [number, number, number],
  ): boolean => {
    const bx = obb.cx + obb.ux * offU + obb.vx * offV;
    const by = obb.cy + obb.uy * offU + obb.vy * offV;
    const checks: [number, number][] = [
      [bx, by],
      [bx - obb.ux * halfU - obb.vx * halfV, by - obb.uy * halfU - obb.vy * halfV],
      [bx + obb.ux * halfU - obb.vx * halfV, by + obb.uy * halfU - obb.vy * halfV],
      [bx + obb.ux * halfU + obb.vx * halfV, by + obb.uy * halfU + obb.vy * halfV],
      [bx - obb.ux * halfU + obb.vx * halfV, by - obb.uy * halfU + obb.vy * halfV],
    ];
    for (const [px, py] of checks) {
      if (!pointSafelyInside(px, py, cleanedRings, 1.5)) return false;
    }
    emitRooftopBox(mesh, tileSize, bx, by, obb.ux, obb.uy, obb.vx, obb.vy, halfU, halfV, deckZ, deckZ + height, wallCol, capCol);
    return true;
  };

  const pentWall = hexToLinearRgb(PENTHOUSE_WALL_TINTS[seed % PENTHOUSE_WALL_TINTS.length]!);
  const pentCap: readonly [number, number, number] = [pentWall[0] * 0.78, pentWall[1] * 0.78, pentWall[2] * 0.78];

  // Primary elevator/stair mechanical penthouse.
  const pHalfU = Math.min(4.2, Math.max(2.0, obb.longLen * 0.11));
  const pHalfV = Math.min(3.2, Math.max(1.6, obb.shortLen * 0.14));
  const offU = (((seed >>> 4) % 5) - 2) * obb.longLen * 0.11;
  const offV = (((seed >>> 8) % 3) - 1) * obb.shortLen * 0.12;
  const pentH = 1.6 + ((seed >>> 12) % 3) * 0.45;
  tryPlace(concreteMesh, concreteTile, offU, offV, pHalfU, pHalfV, pentH, pentWall, pentCap);

  // Secondary metallic HVAC unit offset along the long axis.
  const hvacSign = offU >= 0 ? -1 : 1;
  const hvacOffU = hvacSign * Math.min(obb.longLen * 0.24, pHalfU + 4.5);
  tryPlace(metalMesh, metalTile, hvacOffU, -offV * 0.5, 1.5, 1.1, 1.1, HVAC_METAL_TINT, HVAC_METAL_TINT);

  // Skylight lantern strips on large commercial/industrial halls (> 650 m²).
  if (area >= 650 && obb.longLen >= 22 && obb.shortLen >= 12) {
    const stripHalfU = Math.min(obb.longLen * 0.26, 9.0);
    const stripHalfV = 1.35;
    const skylitFrame = hexToLinearRgb(0xc8ced4);
    tryPlace(metalMesh, metalTile, 0, obb.shortLen * 0.2, stripHalfU, stripHalfV, 0.72, skylitFrame, SKYLIGHT_GLASS_TINT);
    tryPlace(metalMesh, metalTile, 0, -obb.shortLen * 0.2, stripHalfU, stripHalfV, 0.72, skylitFrame, SKYLIGHT_GLASS_TINT);
  }
}

/** Emits a sloped roof triangle `(a, b, apex)` with tile UVs running downhill from `apex` to eave `a -> b`. */
function emitSlopedTriangle(
  mesh: MeshData,
  tileSize: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  apex: readonly [number, number, number],
): void {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const eLen = Math.hypot(ex, ey);
  if (eLen < 1e-4) return;
  const ux = ex / eLen;
  const uy = ey / eLen;
  const ax = apex[0] - a[0];
  const ay = apex[1] - a[1];
  const az = apex[2] - a[2];
  const along = ax * ux + ay * uy;
  const perp = Math.hypot(ax - along * ux, ay - along * uy);
  const slopeDist = Math.hypot(perp, az);
  const i0 = mesh.vertexUv([a[0], a[1], a[2]], 0, 0);
  const i1 = mesh.vertexUv([b[0], b[1], b[2]], eLen / tileSize, 0);
  const i2 = mesh.vertexUv([apex[0], apex[1], apex[2]], along / tileSize, slopeDist / tileSize);
  mesh.triangle(i0, i1, i2);
}

/** Emits a sloped roof quad `(a, b, rB, rA)` with tile UVs aligned to eave `a -> b` and running up to ridge `rA -> rB`. */
function emitSlopedQuad(
  mesh: MeshData,
  tileSize: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  rB: readonly [number, number, number],
  rA: readonly [number, number, number],
): void {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const eLen = Math.hypot(ex, ey);
  if (eLen < 1e-4) return;
  const ux = ex / eLen;
  const uy = ey / eLen;
  const proj = (p: readonly [number, number, number]): [number, number] => {
    const dx = p[0] - a[0];
    const dy = p[1] - a[1];
    const dz = p[2] - a[2];
    const along = dx * ux + dy * uy;
    const perp = Math.hypot(dx - along * ux, dy - along * uy);
    return [along / tileSize, Math.hypot(perp, dz) / tileSize];
  };
  const [uA, vA] = proj(rA);
  const [uB, vB] = proj(rB);
  const i0 = mesh.vertexUv([a[0], a[1], a[2]], 0, 0);
  const i1 = mesh.vertexUv([b[0], b[1], b[2]], eLen / tileSize, 0);
  const i2 = mesh.vertexUv([rB[0], rB[1], rB[2]], uB, vB);
  const i3 = mesh.vertexUv([rA[0], rA[1], rA[2]], uA, vA);
  mesh.quad(i0, i1, i2, i3);
}

/**
 * Emits a watertight 3D pitched roof (gable `Satteldach` on 4-vertex rectangles, or hipped
 * `Walmdach` / `Zeltdach` on any convex polygon) with slope-aligned tile UVs and matching gable
 * triangular end walls.
 */
function emitPitchedRoof(
  wallMesh: MeshData,
  wallSpec: FacadeStyleSpec,
  wallColor: readonly [number, number, number],
  roofMesh: MeshData,
  roofSpec: RoofStyleSpec,
  roofColor: readonly [number, number, number],
  ccwOuter: readonly [number, number][],
  obb: OrientedBox,
  top: number,
  vTop: number,
  shape: 'hipped' | 'gable',
): void {
  const ridgeH = Math.min(4.2, Math.max(1.8, obb.shortLen * 0.24));
  const ridgeZ = top + ridgeH;
  const tile = roofSpec.tileSizeM;
  roofMesh.setColor(roofColor);

  if (ccwOuter.length === 4) {
    // Rotate vertices so edges (p0->p1) and (p2->p3) are the two longer eave edges.
    const d01 = Math.hypot(ccwOuter[1]![0] - ccwOuter[0]![0], ccwOuter[1]![1] - ccwOuter[0]![1]);
    const d12 = Math.hypot(ccwOuter[2]![0] - ccwOuter[1]![0], ccwOuter[2]![1] - ccwOuter[1]![1]);
    const d23 = Math.hypot(ccwOuter[3]![0] - ccwOuter[2]![0], ccwOuter[3]![1] - ccwOuter[2]![1]);
    const d30 = Math.hypot(ccwOuter[0]![0] - ccwOuter[3]![0], ccwOuter[0]![1] - ccwOuter[3]![1]);
    const shift = d12 + d30 > d01 + d23 ? 1 : 0;
    const p0 = ccwOuter[shift % 4]!;
    const p1 = ccwOuter[(shift + 1) % 4]!;
    const p2 = ccwOuter[(shift + 2) % 4]!;
    const p3 = ccwOuter[(shift + 3) % 4]!;

    const e0: [number, number, number] = [p0[0], p0[1], top];
    const e1: [number, number, number] = [p1[0], p1[1], top];
    const e2: [number, number, number] = [p2[0], p2[1], top];
    const e3: [number, number, number] = [p3[0], p3[1], top];

    const endA: [number, number] = [(p3[0] + p0[0]) * 0.5, (p3[1] + p0[1]) * 0.5];
    const endB: [number, number] = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];

    if (shape === 'gable') {
      const rA: [number, number, number] = [endA[0], endA[1], ridgeZ];
      const rB: [number, number, number] = [endB[0], endB[1], ridgeZ];
      emitSlopedQuad(roofMesh, tile, e0, e1, rB, rA);
      emitSlopedQuad(roofMesh, tile, e2, e3, rA, rB);

      // Triangular gable end walls continuing seamlessly above the vertical wall texture.
      wallMesh.setColor(wallColor);
      const emitGableWall = (a: readonly [number, number], b: readonly [number, number], apex: readonly [number, number, number]) => {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 1e-4) return;
        const g0 = wallMesh.vertexUv([a[0], a[1], top], 0, vTop);
        const g1 = wallMesh.vertexUv([b[0], b[1], top], len / wallSpec.tileWidthM, vTop);
        const g2 = wallMesh.vertexUv([apex[0], apex[1], apex[2]], (len * 0.5) / wallSpec.tileWidthM, vTop + ridgeH / wallSpec.tileHeightM);
        wallMesh.triangle(g0, g1, g2);
      };
      emitGableWall(p1, p2, rB);
      emitGableWall(p3, p0, rA);
      wallMesh.setColor(null);
      roofMesh.setColor(null);
      return;
    }

    // Hipped roof (Walmdach): inset the ridge ends inward along the long axis so all 4 slopes meet cleanly.
    const axisX = endB[0] - endA[0];
    const axisY = endB[1] - endA[1];
    const axisLen = Math.hypot(axisX, axisY);
    const hipInset = Math.min(axisLen * 0.48, obb.shortLen * 0.46);
    if (axisLen > hipInset * 2 + 0.5) {
      const ux = axisX / axisLen;
      const uy = axisY / axisLen;
      const rA: [number, number, number] = [endA[0] + ux * hipInset, endA[1] + uy * hipInset, ridgeZ];
      const rB: [number, number, number] = [endB[0] - ux * hipInset, endB[1] - uy * hipInset, ridgeZ];
      emitSlopedQuad(roofMesh, tile, e0, e1, rB, rA);
      emitSlopedTriangle(roofMesh, tile, e1, e2, rB);
      emitSlopedQuad(roofMesh, tile, e2, e3, rA, rB);
      emitSlopedTriangle(roofMesh, tile, e3, e0, rA);
      roofMesh.setColor(null);
      return;
    }
  }

  // Pyramidal hipped roof (Zeltdach) for nearly-square or 5+ vertex convex polygons.
  let cx = 0;
  let cy = 0;
  for (const [x, y] of ccwOuter) {
    cx += x;
    cy += y;
  }
  const apex: [number, number, number] = [cx / ccwOuter.length, cy / ccwOuter.length, ridgeZ];
  for (let i = 0; i < ccwOuter.length; i++) {
    const a = ccwOuter[i]!;
    const b = ccwOuter[(i + 1) % ccwOuter.length]!;
    emitSlopedTriangle(roofMesh, tile, [a[0], a[1], top], [b[0], b[1], top], apex);
  }
  roofMesh.setColor(null);
}

function extrudeTextured(walls: MeshData[], roofs: MeshData[], p: BasemapPolygon, options?: BuildBasemapOptions): void {
  const cleanedRings = p.rings.map(cleanRing).filter((r) => r.length >= 3);
  const rawOuter = cleanedRings[0];
  if (!rawOuter || rawOuter.length < 3) return;
  const outerArea2 = ringSignedArea2(rawOuter);
  if (Math.abs(outerArea2) < 1e-4) return;
  const ccwOuter = outerArea2 > 0 ? rawOuter : [...rawOuter].reverse();
  const orientedRings: [number, number][][] = [ccwOuter];
  for (let r = 1; r < cleanedRings.length; r++) {
    const hole = cleanedRings[r]!;
    const hArea2 = ringSignedArea2(hole);
    if (Math.abs(hArea2) < 1e-4) continue;
    orientedRings.push(hArea2 < 0 ? hole : [...hole].reverse());
  }

  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of ccwOuter) {
    sumX += x;
    sumY += y;
  }
  const cx = sumX / ccwOuter.length;
  const cy = sumY / ccwOuter.length;
  const top = p.height ?? 10;
  const minH = p.minHeight ?? 0;
  const bottom = Math.min(minH, top - 0.5);
  const wallH = Math.max(0.5, top - bottom);
  const isGrounded = minH <= 0;
  const datumZ = options?.buildingDatumAt ? footprintDatumZ(ccwOuter, options.buildingDatumAt) : 0;
  const topZ = datumZ + top;
  const nominalBottomZ = datumZ + bottom;
  const area = Math.abs(outerArea2) * 0.5;
  const obb = orientedBoundingBox(ccwOuter);
  const fillRatio = area / Math.max(obb.longLen * obb.shortLen, 0.1);
  const convex = isRingConvex(ccwOuter);

  const style = pickBuildingStyle(cx, cy, wallH, {
    area,
    longLen: obb.longLen,
    shortLen: obb.shortLen,
    fillRatio,
    isConvex: convex,
    hasHoles: orientedRings.length > 1,
    vertexCount: ccwOuter.length,
  });

  const wallSpec = BUILDING_FACADE_STYLES[style.facade]!;
  const roofSpec = BUILDING_ROOF_STYLES[style.roof]!;
  const wallMesh = walls[style.facade]!;
  const roofMesh = roofs[style.roof]!;
  const wallColor = hexToLinearRgb(style.wallTintHex);
  const roofColor = hexToLinearRgb(style.roofTintHex);

  const vTop = wallH / wallSpec.tileHeightM;
  wallMesh.setColor(wallColor);
  for (const ring of orientedRings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i]!;
      const [bx, by] = ring[(i + 1) % ring.length]!;
      const edgeLen = Math.hypot(bx - ax, by - ay);
      if (edgeLen < 1e-4) continue;
      const quadBottomZ =
        isGrounded && options?.buildingGroundAt
          ? Math.min(nominalBottomZ, minEdgeGroundZ(ax, ay, bx, by, options.buildingGroundAt) - FOUNDATION_EMBED)
          : nominalBottomZ;
      const vBot = (quadBottomZ - nominalBottomZ) / wallSpec.tileHeightM;
      const uEnd = edgeLen / wallSpec.tileWidthM;
      const i0 = wallMesh.vertexUv([ax, ay, quadBottomZ], 0, vBot);
      const i1 = wallMesh.vertexUv([bx, by, quadBottomZ], uEnd, vBot);
      const i2 = wallMesh.vertexUv([bx, by, topZ], uEnd, vTop);
      const i3 = wallMesh.vertexUv([ax, ay, topZ], 0, vTop);
      wallMesh.quad(i0, i1, i2, i3);
    }
  }
  wallMesh.setColor(null);

  if (style.roofShape !== 'flat') {
    emitPitchedRoof(wallMesh, wallSpec, wallColor, roofMesh, roofSpec, roofColor, ccwOuter, obb, topZ, vTop, style.roofShape);
    return;
  }

  // Flat architectural roof: recessed deck with OBB-aligned texture seams + raised parapet coping rim + rooftop details.
  const parapetH = wallH >= 5 ? 0.48 : 0.25;
  const deckZ = topZ - parapetH;
  roofMesh.setColor(roofColor);
  flat(roofMesh, p.rings, deckZ, roofSpec.tileSizeM, obb);
  roofMesh.setColor(null);

  emitFlatParapet(roofs[ROOF_CONCRETE]!, orientedRings, topZ, deckZ, style.copingTintHex);

  if (style.hasRooftopDetails) {
    emitRooftopDetails(roofs, orientedRings, obb, deckZ, area, hash2d(cx, cy, 19));
  }
}
