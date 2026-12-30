import { describe, expect, it } from 'vitest';
import { readGoldenFixtureJson } from '../test/goldenFixture';
import { straightLink } from '../test/networkFactory';
import { MeshData } from './meshData';
import { parseNetworkPackage } from './parse';
import { buildTerrainMesh, buildTerrainSurface, drapeOnTerrain, subdivide, terrainHeightAt, terrainRange } from './terrain';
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

    // Vertices under and directly adjacent to the road (north = 0 and north = 10) are depressed below road z = 2.
    expect(yAt(20, 0)).toBeLessThan(1.0);
    expect(yAt(20, 10)).toBeLessThan(1.0);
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
