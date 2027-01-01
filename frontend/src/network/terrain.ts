import { MeshData } from './meshData';
import type { Connector, Link, TerrainGrid, Vec3 } from './types';

/**
 * Terrain helpers (#87, ADR-0018): bilinear heights like the backend's `TerrainGrid`, a height-field
 * mesh and draping of flat meshes (basemap) onto the terrain. Renderer-agnostic, scene coordinates.
 */

export interface TerrainCarveSources {
  links: readonly Link[];
  connectors?: readonly Connector[];
}

export interface TerrainSurface {
  readonly mesh: MeshData;
  /** Exact rendered terrain height (m, ENU z) at `(east, north)`, including offset and road carving. */
  heightAt(east: number, north: number): number;
}

/** Minimum vertical clearance (m) carved below road corridors so hillside triangles never poke through asphalt. */
const ROAD_CARVE_CLEARANCE = 1.1;

/** Height (m, relative to the origin's ground) at an ENU position; outside the grid the edge is used. */
export function terrainHeightAt(t: TerrainGrid, east: number, north: number): number {
  const fx = Math.min(Math.max((east - t.west) / t.cellSize, 0), t.columns - 1);
  const fy = Math.min(Math.max((north - t.south) / t.cellSize, 0), t.rows - 1);
  const c = Math.min(Math.floor(fx), t.columns - 2);
  const r = Math.min(Math.floor(fy), t.rows - 2);
  const tx = fx - c;
  const ty = fy - r;
  const h = (row: number, col: number) => t.heights[row * t.columns + col]!;
  const south = h(r, c) * (1 - tx) + h(r, c + 1) * tx;
  const north2 = h(r + 1, c) * (1 - tx) + h(r + 1, c + 1) * tx;
  return south * (1 - ty) + north2 * ty;
}

/** Lowest and highest height of the grid. */
export function terrainRange(t: TerrainGrid): [min: number, max: number] {
  let min = Infinity;
  let max = -Infinity;
  for (const h of t.heights) {
    if (h < min) min = h;
    if (h > max) max = h;
  }
  return [min, max];
}

/** Most a terrain cell is split into per side by [`refineFor`]. */
export const TERRAIN_REFINE_MAX = 3;

/**
 * How many times finer than the grid a terrain mesh can be built within `maxVertices` vertices
 * (1 = the grid itself). A finer mesh keeps the carving under road corridors narrow, so a road on a
 * slope does not hang over the trench dug for a neighbouring road at another height.
 */
export function refineFor(t: TerrainGrid, maxVertices = 300_000): number {
  const samples = t.columns * t.rows;
  if (samples <= 0) return 1;
  return Math.max(1, Math.min(TERRAIN_REFINE_MAX, Math.floor(Math.sqrt(maxVertices / samples))));
}

/**
 * Height-field mesh and exact surface height sampler of the grid, `offset` metres below the terrain
 * (roads and draped basemap stay on top). Grids larger than `maxSide` samples per side are decimated
 * to keep the vertex count sane; smaller grids can be built `refine` times finer (bilinear heights,
 * see [`refineFor`]). When `carve` is provided, every terrain vertex adjacent to a non-tunnel road
 * corridor is depressed below the smoothed road elevation so hillside triangles never poke through
 * road surfaces.
 */
export function buildTerrainSurface(
  t: TerrainGrid,
  offset = 1,
  maxSide = 257,
  carve?: TerrainCarveSources,
  refine = 1,
): TerrainSurface {
  const mesh = new MeshData();
  const step = Math.max(1, Math.ceil(Math.max(t.columns, t.rows) / maxSide));
  const fine = step === 1 ? Math.max(1, Math.floor(refine)) : 1;
  // Vertex positions along east and north in grid units (cells).
  const cols: number[] = [];
  const rows: number[] = [];
  if (fine > 1) {
    for (let c = 0; c <= (t.columns - 1) * fine; c++) cols.push(c / fine);
    for (let r = 0; r <= (t.rows - 1) * fine; r++) rows.push(r / fine);
  } else {
    for (let c = 0; c < t.columns; c += step) cols.push(c);
    if (cols.at(-1) !== t.columns - 1) cols.push(t.columns - 1);
    for (let r = 0; r < t.rows; r += step) rows.push(r);
    if (rows.at(-1) !== t.rows - 1) rows.push(t.rows - 1);
  }
  /** Spacing of the regular vertices in grid units. */
  const unit = fine > 1 ? 1 / fine : step;

  const n = cols.length;
  const m = rows.length;
  const zs = new Float64Array(m * n);
  for (let i = 0; i < m; i++) {
    const r = rows[i]!;
    for (let j = 0; j < n; j++) {
      const c = cols[j]!;
      const height = fine > 1 ? terrainHeightAt(t, t.west + c * t.cellSize, t.south + r * t.cellSize) : t.heights[r * t.columns + c]!;
      zs[i * n + j] = height - offset;
    }
  }

  // Mesh cell under (east, north): lower-left vertex indices and the position inside the cell.
  const cellAt = (east: number, north: number) => {
    const fx = Math.min(Math.max((east - t.west) / t.cellSize, 0), t.columns - 1);
    const fy = Math.min(Math.max((north - t.south) / t.cellSize, 0), t.rows - 1);
    const j = Math.min(Math.floor(fx / unit), n - 2);
    const i = Math.min(Math.floor(fy / unit), m - 2);
    const cSpan = cols[j + 1]! - cols[j]!;
    const rSpan = rows[i + 1]! - rows[i]!;
    const tx = cSpan > 0 ? Math.min(Math.max((fx - cols[j]!) / cSpan, 0), 1) : 0;
    const ty = rSpan > 0 ? Math.min(Math.max((fy - rows[i]!) / rSpan, 0), 1) : 0;
    return { i, j, tx, ty };
  };
  const eastEnd = t.west + (t.columns - 1) * t.cellSize;
  const northEnd = t.south + (t.rows - 1) * t.cellSize;

  if (carve) {
    const clearance = Math.max(offset, ROAD_CARVE_CLEARANCE);
    /**
     * Lowers the vertices of the mesh triangle under `(east, north)` just enough for the surface there
     * to be at most `cap`, each by its share of the triangle (least total change). Lowering only ever
     * lowers other points, so a point that was satisfied stays satisfied.
     */
    const lowerTo = (east: number, north: number, cap: number) => {
      if (east < t.west || north < t.south || east > eastEnd || north > northEnd) return;
      const { i, j, tx, ty } = cellAt(east, north);
      const sw = i * n + j;
      const nw = sw + n;
      const [v0, w0, v1, w1, v2, w2] = tx >= ty ? [sw, 1 - tx, sw + 1, tx - ty, nw + 1, ty] : [sw, 1 - ty, nw, ty - tx, nw + 1, tx];
      const excess = zs[v0!]! * w0! + zs[v1!]! * w1! + zs[v2!]! * w2! - cap;
      if (excess <= 0) return;
      const norm = w0! * w0! + w1! * w1! + w2! * w2!;
      zs[v0!] = zs[v0!]! - (excess * w0!) / norm;
      zs[v1!] = zs[v1!]! - (excess * w1!) / norm;
      zs[v2!] = zs[v2!]! - (excess * w2!) / norm;
    };

    // Road footprint: samples every half cell along the line and across its width, so the surface under
    // the whole carriageway stays below it; the terrain next to the road is not touched more than that.
    const carvePolyline = (line: readonly Vec3[], halfWidth: number) => {
      const spacing = (unit * t.cellSize) / 2;
      const across = [-1, -0.5, 0, 0.5, 1].map((f) => f * (halfWidth + 0.3));
      for (let s = 0; s < line.length - 1; s++) {
        const a = line[s]!;
        const b = line[s + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const dz = b[2] - a[2];
        const length = Math.hypot(dx, dy);
        const steps = Math.max(1, Math.ceil(length / spacing));
        const nx = length > 1e-9 ? -dy / length : 0;
        const ny = length > 1e-9 ? dx / length : 0;
        for (let k = 0; k <= steps; k++) {
          const u = k / steps;
          const cap = a[2] + dz * u - clearance;
          for (const side of across) lowerTo(a[0] + dx * u + nx * side, a[1] + dy * u + ny * side, cap);
        }
      }
    };
    const linkById = new Map<string, Link>();
    for (const link of carve.links) {
      linkById.set(link.id, link);
      if (link.structure === 'tunnel' || link.layer < 0) continue;
      const halfWidth = link.lanes.reduce((sum, l) => sum + l.width, 0) / 2;
      carvePolyline(link.geometry, halfWidth);
    }
    if (carve.connectors) {
      for (const c of carve.connectors) {
        const from = linkById.get(c.fromLink);
        const to = linkById.get(c.toLink);
        if ((from && (from.structure === 'tunnel' || from.layer < 0)) || (to && (to.structure === 'tunnel' || to.layer < 0))) {
          continue;
        }
        const w = Math.max(from?.lanes[c.fromLane]?.width ?? 3.5, to?.lanes[c.toLane]?.width ?? 3.5);
        carvePolyline(c.geometry, w / 2 + 1);
      }
    }
  }

  for (let i = 0; i < m; i++) {
    const north = t.south + rows[i]! * t.cellSize;
    for (let j = 0; j < n; j++) {
      mesh.vertex([t.west + cols[j]! * t.cellSize, north, zs[i * n + j]!]);
    }
  }
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < n - 1; j++) {
      const a = i * n + j;
      // Counter-clockwise seen from above (scene y up): south-west, south-east, north-east, north-west.
      mesh.quad(a, a + 1, a + n + 1, a + n);
    }
  }

  const heightAt = (east: number, north: number): number => {
    const { i, j, tx, ty } = cellAt(east, north);
    const sw = zs[i * n + j]!;
    const se = zs[i * n + j + 1]!;
    const nw = zs[(i + 1) * n + j]!;
    const ne = zs[(i + 1) * n + j + 1]!;
    // Matches MeshData.quad(sw, se, ne, nw) diagonal (sw -> ne).
    return tx >= ty ? sw + tx * (se - sw) + ty * (ne - se) : sw + ty * (nw - sw) + tx * (ne - nw);
  };
  return { mesh, heightAt };
}

/**
 * Height-field mesh of the grid, `offset` metres below the terrain (roads and draped basemap stay on
 * top). Grids larger than `maxSide` samples per side are decimated to keep the vertex count sane.
 */
export function buildTerrainMesh(t: TerrainGrid, offset = 1, maxSide = 257, carve?: TerrainCarveSources): MeshData {
  return buildTerrainSurface(t, offset, maxSide, carve).mesh;
}

/** Extent (ENU metres) the height samples of a grid cover. */
export interface TerrainBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export function terrainBounds(t: TerrainGrid): TerrainBounds {
  return { west: t.west, south: t.south, east: t.west + (t.columns - 1) * t.cellSize, north: t.south + (t.rows - 1) * t.cellSize };
}

/** Width (m) inside the terrain data over which the relief shading fades out. */
export const EDGE_FADE_WIDTH = 240;

/**
 * Weight (0..1) of the relief lighting at a point: 1 in the interior, smoothly 0 at the edge of the
 * height data and beyond, so the terrain does not end in a visible line where the data stops.
 */
export function edgeFade(east: number, north: number, bounds: TerrainBounds, width = EDGE_FADE_WIDTH): number {
  const inside = Math.min(east - bounds.west, bounds.east - east, north - bounds.south, bounds.north - north);
  const t = Math.min(1, Math.max(0, inside / width));
  return t * t * (3 - 2 * t);
}

/** Blends the normals of a terrain mesh (scene coordinates) towards straight up near the data edge. */
export function fadeNormalsAtEdge(positions: ArrayLike<number>, normals: Float32Array, bounds: TerrainBounds): void {
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const w = edgeFade(positions[i]!, -positions[i + 2]!, bounds);
    if (w >= 1) continue;
    const x = normals[i]! * w;
    const z = normals[i + 2]! * w;
    const y = normals[i + 1]! * w + (1 - w);
    const len = Math.hypot(x, y, z) || 1;
    normals[i] = x / len;
    normals[i + 1] = y / len;
    normals[i + 2] = z / len;
  }
}

/**
 * Smooth surface normals (scene coordinates: x east, y up, z −north) for the vertices of a mesh
 * draped on the terrain: the gradient of the height field at every vertex, so flat polygons lying on
 * the terrain (fields, forest, water) are lit like the terrain mesh itself and not facet by facet.
 * Outside `bounds` (beyond the last height sample, where the edge height is simply continued) there is
 * no relief to light: those vertices face straight up, otherwise the edge row would be smeared outwards
 * as bands of shade.
 */
export function terrainNormals(
  positions: ArrayLike<number>,
  heightAt: (east: number, north: number) => number,
  step = 10,
  bounds?: TerrainBounds,
): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const east = positions[i]!;
    const north = -positions[i + 2]!;
    if (bounds && (east < bounds.west || east > bounds.east || north < bounds.south || north > bounds.north)) {
      out[i + 1] = 1;
      continue;
    }
    const gradEast = (heightAt(east + step, north) - heightAt(east - step, north)) / (2 * step);
    const gradNorth = (heightAt(east, north + step) - heightAt(east, north - step)) / (2 * step);
    const relief = bounds ? edgeFade(east, north, bounds) : 1;
    const length = Math.hypot(gradEast * relief, gradNorth * relief, 1);
    out[i] = (-gradEast * relief) / length;
    out[i + 1] = 1 / length;
    out[i + 2] = (gradNorth * relief) / length;
  }
  return out;
}
/** Lifts every vertex of a mesh (scene coordinates) by the terrain height under it.
 * An optional `heightFn` overrides the default bilinear grid lookup so callers can
 * use the carved/decimated surface instead of the raw grid (bug fix: ground polygons
 * and buildings must use the same height source to avoid seams on hilly terrain).
 */
export function drapeOnTerrain(mesh: MeshData, t: TerrainGrid, heightFn?: (east: number, north: number) => number): void {
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    // Scene x = east, z = −north.
    p[i + 1] = p[i + 1]! + (heightFn ? heightFn(p[i]!, -p[i + 2]!) : terrainHeightAt(t, p[i]!, -p[i + 2]!));
  }
}

/**
 * Splits the triangles of a mesh (scene coordinates) until no edge is longer than `maxEdge`
 * horizontally, so a draped surface follows the terrain instead of spanning it with large flat
 * triangles that float above roads on convex slopes. Vertices are not shared in the result.
 */
export function subdivide(mesh: MeshData, maxEdge: number): MeshData {
  type P = [number, number, number];
  const out = new MeshData();
  const p = mesh.positions;
  const at = (i: number): P => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];
  const len2 = (a: P, b: P) => (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;
  const mid = (a: P, b: P): P => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const max2 = maxEdge * maxEdge;
  const stack: [P, P, P, number][] = [];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    stack.push([at(mesh.indices[t]!), at(mesh.indices[t + 1]!), at(mesh.indices[t + 2]!), 0]);
    while (stack.length > 0) {
      const [a, b, c, depth] = stack.pop()!;
      const [ab, bc, ca] = [len2(a, b), len2(b, c), len2(c, a)];
      const longest = Math.max(ab, bc, ca);
      if (longest <= max2 || depth >= 12) {
        const i = out.vertexCount;
        out.positions.push(...a, ...b, ...c);
        out.triangle(i, i + 1, i + 2);
      } else if (longest === ab) {
        const d = mid(a, b);
        stack.push([a, d, c, depth + 1], [d, b, c, depth + 1]);
      } else if (longest === bc) {
        const d = mid(b, c);
        stack.push([a, b, d, depth + 1], [a, d, c, depth + 1]);
      } else {
        const d = mid(c, a);
        stack.push([a, b, d, depth + 1], [d, b, c, depth + 1]);
      }
    }
  }
  return out;
}
