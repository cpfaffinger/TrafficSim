import { describe, expect, it } from 'vitest';
import { readGoldenFixtureJson } from '../test/goldenFixture';
import { straightLink } from '../test/networkFactory';
import { MeshData } from './meshData';
import { parseNetworkPackage } from './parse';
import { buildTerrainMesh, buildTerrainSurface, drapeOnTerrain, edgeFade, fadeNormalsAtEdge, refineFor, subdivide, terrainHeightAt, terrainNormals, terrainRange } from './terrain';
import type { TerrainGrid } from './types';

/** 3×2 samples, 10 m cells from (−10, 0): heights rise 1 m per column and 10 m per row. */
const grid: TerrainGrid = { west: -10, south: 0, cellSize: 10, columns: 3, rows: 2, heights: [0, 1, 2, 10, 11, 12], originElevation: 250 };

describe('terrainHeightAt', () => {
  it('interpolates bilinearly and clamps outside the grid', () => {
    expect(terrainHeightAt(grid, -10, 0)).toBe(0);
    expect(terrainHeightAt(grid, 10, 10)).toBe(12);
    expect(terrainHeightAt(grid, -5, 5)).toBeCloseTo(5.5, 9);
    expect(terrainHeightAt(grid, 5, 2.5)).toBeCloseTo(1.5 + 2.5, 9);
    expect(terrainHeightAt(grid, -100, -100)).toBe(0);
    expect(terrainHeightAt(grid, 100, 100)).toBe(12);
  });

  it('reports the height range', () => {
    expect(terrainRange(grid)).toEqual([0, 12]);
  });
});

describe('buildTerrainMesh', () => {
  it('builds an upward-facing height field below the terrain', () => {
    const mesh = buildTerrainMesh(grid, 1);
    expect(mesh.vertexCount).toBe(6);
    expect(mesh.triangleCount).toBe(4);
    // Scene coordinates: x east, y up, z −north.
    expect(mesh.positions.slice(0, 3)).toEqual([-10, -1, -0]);
    expect(mesh.positions.slice(15, 18)).toEqual([10, 11, -10]);
    const [a, b, c] = mesh.indices.slice(0, 3).map((i) => mesh.positions.slice(i * 3, i * 3 + 3)) as [number[], number[], number[]];
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    expect(u[2]! * v[0]! - u[0]! * v[2]!).toBeGreaterThan(0); // normal points up
  });

  it('decimates large grids but keeps the edges', () => {
    const big: TerrainGrid = { west: 0, south: 0, cellSize: 30, columns: 300, rows: 10, heights: new Array<number>(3000).fill(5), originElevation: 0 };
    const mesh = buildTerrainMesh(big, 0, 100);
    const xs = new Set<number>();
    for (let i = 0; i < mesh.positions.length; i += 3) xs.add(mesh.positions[i]!);
    expect(xs.size).toBeLessThanOrEqual(101);
    expect(Math.max(...xs)).toBe(299 * 30);
  });

  it('carves terrain vertices below non-tunnel road corridors while preserving distant hills and tunnels', () => {
    // 5x5 grid from (0, 0) to (40, 40) at height +10 m everywhere.
    const hill: TerrainGrid = {
      west: 0,
      south: 0,
      cellSize: 10,
      columns: 5,
      rows: 5,
      heights: new Array<number>(25).fill(10),
      originElevation: 0,
    };
    const road = straightLink('r1', 'n1', 'n2', [0, 0], [40, 0], { width: 7, z: 2 });
    const tunnel = straightLink('t1', 'n3', 'n4', [0, 40], [40, 40], { width: 7, structure: 'tunnel', z: -6 });
    const mesh = buildTerrainMesh(hill, 1, 257, { links: [road, tunnel] });

    const yAt = (east: number, north: number): number => {
      for (let i = 0; i < mesh.positions.length; i += 3) {
        if (Math.abs(mesh.positions[i]! - east) < 1e-6 && Math.abs(-mesh.positions[i + 2]! - north) < 1e-6) {
          return mesh.positions[i + 1]!;
        }
      }
      throw new Error(`missing vertex (${east}, ${north})`);
    };

    // The vertex under the road is depressed below road z = 2, the one next to it only as far as the width of the
    // carriageway needs, and the surface under the whole carriageway (east 5..35, north -3.5..3.5) stays below it.
    expect(yAt(20, 0)).toBeLessThan(1.0);
    expect(yAt(20, 10)).toBeLessThan(9);
    expect(yAt(20, 10)).toBeGreaterThan(1);
    const under = buildTerrainSurface(hill, 1, 257, { links: [road, tunnel] });
    for (let east = 5; east <= 35; east += 2.5) {
      for (let north = -3.5; north <= 3.5; north += 0.5) expect(under.heightAt(east, north)).toBeLessThanOrEqual(2 - 1.1 + 1e-9);
    }
    // Further away the hill is untouched.
    expect(yAt(20, 20)).toBeCloseTo(9, 6);
    // Distant hill & mountain above tunnel (north = 40) stay untouched at 10 - 1 = 9 m.
    expect(yAt(20, 40)).toBeCloseTo(9, 6);

    // buildTerrainSurface.heightAt matches the rendered (offset + carved) terrain surface everywhere.
    const surface = buildTerrainSurface(hill, 1, 257, { links: [road, tunnel] });
    expect(surface.heightAt(20, 0)).toBeCloseTo(yAt(20, 0), 6);
    expect(surface.heightAt(20, 10)).toBeCloseTo(yAt(20, 10), 6);
    expect(surface.heightAt(20, 40)).toBeCloseTo(9, 6);
    // Midpoint between carved north=10 and uncarved north=20 interpolates along the mesh triangle.
    expect(surface.heightAt(20, 15)).toBeCloseTo((yAt(20, 10) + yAt(20, 20)) / 2, 6);
  });
});

describe('finer terrain mesh', () => {
  it('chooses the refinement from the vertex budget', () => {
    const grid = (columns: number, rows: number): TerrainGrid => ({ west: 0, south: 0, cellSize: 30, columns, rows, heights: [], originElevation: 0 });
    expect(refineFor(grid(194, 153))).toBe(3); // Krems: 29.7 k samples
    expect(refineFor(grid(400, 400))).toBe(1); // 160 k samples: the grid itself
    expect(refineFor(grid(300, 200))).toBe(2); // 60 k samples
    expect(refineFor(grid(3, 2))).toBe(3); // never finer than 3x
    expect(refineFor(grid(0, 0))).toBe(1);
  });

  it('keeps the surface of the grid and adds vertices between its samples', () => {
    const plain = buildTerrainSurface(grid, 1);
    const fine = buildTerrainSurface(grid, 1, 257, undefined, 3);
    expect(plain.mesh.vertexCount).toBe(6);
    expect(fine.mesh.vertexCount).toBe(7 * 4); // (3 - 1) * 3 + 1 by (2 - 1) * 3 + 1
    expect(fine.mesh.triangleCount).toBe(6 * 3 * 2);
    for (const [east, north] of [[-10, 0], [-3, 2.5], [0, 5], [4.4, 7.7], [10, 10]] as const) {
      expect(fine.heightAt(east!, north!)).toBeCloseTo(plain.heightAt(east!, north!), 9);
      expect(fine.heightAt(east!, north!)).toBeCloseTo(terrainHeightAt(grid, east!, north!) - 1, 9);
    }
  });

  it('does not refine a decimated grid', () => {
    const big: TerrainGrid = { west: 0, south: 0, cellSize: 30, columns: 300, rows: 10, heights: new Array<number>(3000).fill(5), originElevation: 0 };
    expect(buildTerrainSurface(big, 0, 100, undefined, 3).mesh.vertexCount).toBe(buildTerrainSurface(big, 0, 100).mesh.vertexCount);
  });

  it('carves narrower: a road on a slope no longer hangs over the trench of a lower road nearby', () => {
    // A 240 m square plateau at 30 m with a lower road cut into it at z = 10 and a road on the
    // plateau at z = 30, 25 m away. On the 30 m grid the trench of the lower road reaches the upper
    // road; on a 10 m mesh it does not.
    const size = 9;
    const plateau: TerrainGrid = { west: 0, south: 0, cellSize: 30, columns: size, rows: size, heights: new Array<number>(size * size).fill(30), originElevation: 0 };
    const low = straightLink('low', 'n1', 'n2', [0, 100], [240, 100], { width: 7, z: 10 });
    const high = straightLink('high', 'n3', 'n4', [0, 125], [240, 125], { width: 7, z: 30 });
    const carve = { links: [low, high] };
    const hang = (refine: number) => {
      const surface = buildTerrainSurface(plateau, 1, 257, carve, refine);
      let worst = -Infinity;
      for (let east = 20; east <= 220; east += 5) worst = Math.max(worst, 30 - surface.heightAt(east, 125));
      return worst;
    };
    expect(hang(1)).toBeGreaterThan(8);
    expect(hang(3)).toBeLessThan(5);
    expect(hang(3)).toBeLessThan(hang(1) / 2);
    // Both roads stay clear of the surface.
    const surface = buildTerrainSurface(plateau, 1, 257, carve, 3);
    for (let east = 20; east <= 220; east += 5) {
      expect(surface.heightAt(east, 100)).toBeLessThanOrEqual(10 - 1.1 + 1e-9);
      expect(surface.heightAt(east, 125)).toBeLessThanOrEqual(30 - 1.0 + 1e-9);
    }
  });
});
describe('terrainNormals', () => {
  it('points up on level ground and leans against the slope on a hillside', () => {
    // Scene coordinates: x = east, y = up, z = -north.
    const positions = [0, 5, 0, 20, 7, -40];
    const level = terrainNormals(positions, () => 3);
    [0, 1, 0, 0, 1, 0].forEach((want, i) => expect(level[i]).toBeCloseTo(want, 6));
    // Rising 10 % towards the east: the normal tilts west (-x).
    const east = terrainNormals(positions, (e) => 0.1 * e);
    expect(east[0]).toBeCloseTo(-0.1 / Math.hypot(0.1, 1), 6);
    expect(east[1]).toBeCloseTo(1 / Math.hypot(0.1, 1), 6);
    expect(east[2]).toBeCloseTo(0, 6);
    // Rising 10 % towards the north: the normal tilts south, which is +z in scene coordinates.
    const north = terrainNormals(positions, (_e, n) => 0.1 * n);
    expect(north[2]).toBeCloseTo(0.1 / Math.hypot(0.1, 1), 6);
    expect(north[0]).toBeCloseTo(0, 6);
    // Beyond the last height sample there is no relief: straight up, also where the slope would lean.
    const bounds = { west: -1000, south: -1000, east: 1000, north: 1000 };
    const mixed = terrainNormals([0, 5, 0, 1500, 5, 0, 0, 5, 1500, -1500, 5, 0], (e) => 0.1 * e, 10, bounds);
    expect(mixed[0]).toBeLessThan(-0.05); // inside: leans
    expect([...mixed.slice(3)]).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0]); // east, north and west of the grid
    // Unit length everywhere.
    for (let i = 0; i < north.length; i += 3) expect(Math.hypot(north[i]!, north[i + 1]!, north[i + 2]!)).toBeCloseTo(1, 6);
  });
});
describe('drapeOnTerrain', () => {
  it('lifts vertices by the terrain height under them', () => {
    const mesh = new MeshData();
    mesh.vertex([-5, 5, -0.2]);
    mesh.vertex([10, 10, 3]);
    drapeOnTerrain(mesh, grid);
    expect(mesh.positions[1]).toBeCloseTo(5.5 - 0.2, 9);
    expect(mesh.positions[4]).toBeCloseTo(15, 9);
  });
});

describe('parseNetworkPackage — terrain', () => {
  const withTerrain = (terrain: unknown) => ({ ...(structuredClone(readGoldenFixtureJson()) as Record<string, unknown>), terrain });

  it('is optional', () => {
    expect(parseNetworkPackage(readGoldenFixtureJson()).terrain).toBeUndefined();
    expect(parseNetworkPackage(withTerrain(null)).terrain).toBeUndefined();
  });

  it('reads a grid', () => {
    expect(parseNetworkPackage(withTerrain(grid)).terrain).toEqual(grid);
  });

  it('drops inconsistent grids instead of rejecting the package', () => {
    expect(parseNetworkPackage(withTerrain({ ...grid, heights: [1, 2] })).terrain).toBeUndefined();
    expect(parseNetworkPackage(withTerrain({ ...grid, cellSize: 0 })).terrain).toBeUndefined();
    expect(parseNetworkPackage(withTerrain({ ...grid, west: 'x' })).terrain).toBeUndefined();
    expect(parseNetworkPackage(withTerrain([1, 2])).terrain).toBeUndefined();
  });
});

describe('subdivide', () => {
  it('splits large ground triangles so a draped surface follows the terrain', () => {
    // A 100 m triangle over a ridge: draped only at its corners it would span the ridge flat.
    const mesh = new MeshData();
    mesh.triangle(mesh.vertex([0, 0, 0]), mesh.vertex([100, 0, 0]), mesh.vertex([0, 100, 0]));
    const fine = subdivide(mesh, 10);
    expect(fine.triangleCount).toBeGreaterThan(50);
    const p = fine.positions;
    for (let t = 0; t < fine.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => fine.indices[t + k]! * 3);
      const len = (i: number, j: number) => Math.hypot(p[i]! - p[j]!, p[i + 2]! - p[j + 2]!);
      expect(Math.max(len(a!, b!), len(b!, c!), len(c!, a!))).toBeLessThanOrEqual(10);
    }
    // Same area, same orientation (scene y up: normals of the pieces point up like the original).
    const area = (m: MeshData) => {
      let sum = 0;
      for (let t = 0; t < m.indices.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => m.indices[t + k]! * 3);
        const ux = m.positions[b!]! - m.positions[a!]!;
        const uz = m.positions[b! + 2]! - m.positions[a! + 2]!;
        const vx = m.positions[c!]! - m.positions[a!]!;
        const vz = m.positions[c! + 2]! - m.positions[a! + 2]!;
        sum += (uz * vx - ux * vz) / 2;
      }
      return sum;
    };
    expect(area(fine)).toBeCloseTo(area(mesh), 6);
    expect(subdivide(mesh, 1000).triangleCount).toBe(1);
  });
});

describe('edgeFade', () => {
  const box = { west: 0, south: 0, east: 1000, north: 1000 };
  it('is 1 inside, 0 at and beyond the edge, and monotonic in between', () => {
    expect(edgeFade(500, 500, box)).toBe(1);
    expect(edgeFade(0, 500, box)).toBe(0);
    expect(edgeFade(-50, 500, box)).toBe(0);
    expect(edgeFade(120, 500, box, 240)).toBeCloseTo(0.5, 6);
    expect(edgeFade(60, 500, box, 240)).toBeLessThan(edgeFade(180, 500, box, 240));
  });

  it('turns normals to straight up at the edge and keeps interior ones', () => {
    const positions = [500, 0, -500, 0, 0, -500];
    const normals = new Float32Array([0.6, 0.8, 0, 0.6, 0.8, 0]);
    fadeNormalsAtEdge(positions, normals, box);
    expect(Array.from(normals.slice(0, 3))).toEqual([expect.closeTo(0.6, 5), expect.closeTo(0.8, 5), 0]);
    expect(Array.from(normals.slice(3, 6))).toEqual([0, 1, 0]);
  });
});