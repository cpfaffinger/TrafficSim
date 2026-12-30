import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalTangentPlane } from '../network/geo';
import { encodeTile } from '../test/mvtEncoder';
import { buildBasemapMeshes, BUILDING_FACADE_STYLES, BUILDING_ROOF_STYLES, GROUND_LEVEL, pickBuildingStyle, triangulate } from './basemapMeshes';
import { classify, decodeTile, DEFAULT_BUILDING_HEIGHT } from './decode';
import { clearTileCache, loadBasemap, loadBasemapRing, mapLimit, ringStrips } from './loader';
import { expandBbox, lonLatToTile, tileToLonLat } from './tiles';

const square = (x0: number, y0: number, size: number): [number, number][] => [
  [x0, y0],
  [x0 + size, y0],
  [x0 + size, y0 + size],
  [x0, y0 + size],
];

// The tile containing the origin, so decoded polygons land near (0, 0).
const ORIGIN = { lat: 48.2082, lon: 16.3738 };
const [tx, ty] = lonLatToTile(ORIGIN.lon, ORIGIN.lat, 14).map(Math.floor) as [number, number];
const TILE = { z: 14, x: tx, y: ty };

const sampleTile = () =>
  encodeTile([
    { name: 'water', features: [{ rings: [square(0, 0, 1024)], properties: { class: 'river' } }] },
    {
      name: 'building',
      features: [
        { rings: [square(2048, 2048, 64)], properties: { render_height: 21, render_min_height: 3 } },
        { rings: [square(3000, 3000, 32)], properties: {} },
        { rings: [square(100, 3000, 32)], properties: { hide_3d: true } },
      ],
    },
    { name: 'landcover', features: [{ rings: [square(0, 2048, 512)], properties: { class: 'rock' } }] },
    { name: 'transportation', features: [{ rings: [[[0, 0], [10, 10]]], type: 2 }] },
    {
      name: 'park',
      features: [{ rings: [square(1024, 1024, 1024), square(1280, 1280, 128).reverse()], properties: { class: 'park' } }],
    },
  ]);

describe('classify', () => {
  it('maps OpenMapTiles layers to basemap kinds', () => {
    expect(classify('water', {})).toBe('water');
    expect(classify('park', {})).toBe('park');
    expect(classify('landcover', { class: 'wood' })).toBe('park');
    expect(classify('landcover', { class: 'ice' })).toBeNull();
    expect(classify('landuse', { class: 'residential' })).toBe('landuse');
    expect(classify('landuse', { class: 'cemetery' })).toBe('park');
    expect(classify('building', {})).toBe('building');
    expect(classify('building', { hide_3d: true })).toBeNull();
    expect(classify('poi', {})).toBeNull();
  });
});

describe('decodeTile', () => {
  const plane = new LocalTangentPlane(ORIGIN);
  const polygons = decodeTile(sampleTile(), TILE, plane);

  it('decodes polygons of the supported layers', () => {
    expect(polygons.map((p) => p.kind).sort()).toEqual(['building', 'building', 'park', 'water']);
  });

  it('projects tile pixels into the local tangent plane', () => {
    const water = polygons.find((p) => p.kind === 'water')!;
    const [lon, lat] = tileToLonLat(TILE.x, TILE.y, 14);
    const expected = plane.toLocal(lon, lat);
    expect(water.rings[0]![0]![0]).toBeCloseTo(expected[0], 6);
    expect(water.rings[0]![0]![1]).toBeCloseTo(expected[1], 6);
    // A quarter tile at z14 is roughly 0.25 × 2446 m × cos(lat) wide.
    const xs = water.rings[0]!.map((p) => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo((0.25 * 40075016.7 * Math.cos((48.2 * Math.PI) / 180)) / 16384, -1);
    expect(water.rings[0]).toHaveLength(4); // closing point dropped
  });

  it('keeps holes and building heights', () => {
    expect(polygons.find((p) => p.kind === 'park')!.rings).toHaveLength(2);
    const buildings = polygons.filter((p) => p.kind === 'building');
    expect(buildings.map((b) => [b.height, b.minHeight])).toEqual([
      [21, 3],
      [DEFAULT_BUILDING_HEIGHT, 0],
    ]);
  });

  it('drops features outside the clip rectangle', () => {
    expect(decodeTile(sampleTile(), TILE, plane, [1e6, 1e6, 2e6, 2e6])).toEqual([]);
  });
});

describe('basemap meshes', () => {
  it('triangulates polygons with holes', () => {
    expect(triangulate([square(0, 0, 10)])).toHaveLength(2);
    expect(triangulate([square(0, 0, 10), square(4, 4, 2).reverse()])).toHaveLength(8);
  });

  it('drops holes that would break the triangulation into stripes (#130)', () => {
    // A hole reaching outside its outer ring (generalised low-zoom tiles): earcut cannot cover the
    // polygon, the outer ring alone is used.
    const broken = triangulate([square(0, 0, 10), square(5, -3, 8).reverse()]);
    expect(broken).toEqual(triangulate([square(0, 0, 10)]));
    expect(triangulate([[[0, 0], [1, 1]]])).toEqual([]);
  });

  it('places ground kinds at their own levels and extrudes buildings', () => {
    const meshes = buildBasemapMeshes([
      { kind: 'water', rings: [square(0, 0, 10)] },
      { kind: 'building', rings: [square(0, 0, 10)], height: 12, minHeight: 0 },
    ]);
    const ys = (m: (typeof meshes)['water']) => new Set(m.positions.filter((_, i) => i % 3 === 1));
    expect(ys(meshes.water)).toEqual(new Set([GROUND_LEVEL.water]));
    expect(ys(meshes.building)).toEqual(new Set([0, 12]));
    expect(meshes.building.triangleCount).toBe(2 + 4 * 2);
    expect(meshes.park.triangleCount).toBe(0);
  });

  it('cleans duplicate vertices and enforces consistent upward triangle winding', () => {
    // Reversed (CW) ring with duplicate consecutive vertices should still emit clean upward triangles.
    const messy: [number, number][] = [
      [0, 0],
      [0, 10],
      [0, 10],
      [10, 10],
      [10, 0],
      [0, 0],
    ];
    const meshes = buildBasemapMeshes([{ kind: 'park', rings: [messy] }]);
    expect(meshes.park.triangleCount).toBe(2);
    // In Three.js scene coords (x, z, -y), every triangle normal must point upward (+y).
    for (let i = 0; i < meshes.park.indices.length; i += 3) {
      const a = meshes.park.indices[i]! * 3;
      const b = meshes.park.indices[i + 1]! * 3;
      const c = meshes.park.indices[i + 2]! * 3;
      const abx = meshes.park.positions[b]! - meshes.park.positions[a]!;
      const abz = meshes.park.positions[b + 2]! - meshes.park.positions[a + 2]!;
      const acx = meshes.park.positions[c]! - meshes.park.positions[a]!;
      const acz = meshes.park.positions[c + 2]! - meshes.park.positions[a + 2]!;
      const ny = abz * acx - abx * acz;
      expect(ny).toBeGreaterThan(0);
    }
  });

  it('extrudes building outer walls outward and courtyard walls inward regardless of MVT ring winding', () => {
    // MVT tiles decode outer rings CW in ENU and courtyard holes CCW in ENU.
    const outerCw: [number, number][] = square(0, 0, 20).reverse();
    const courtyardCcw: [number, number][] = square(6, 6, 8);
    const meshes = buildBasemapMeshes([{ kind: 'building', rings: [outerCw, courtyardCcw], height: 10, minHeight: 0 }]);
    const b = meshes.building;
    const centerX = 10;
    const centerZ = -10; // scene z = -north

    let outerWallTris = 0;
    let courtyardWallTris = 0;
    for (let i = 0; i < b.indices.length; i += 3) {
      const ia = b.indices[i]! * 3;
      const ib = b.indices[i + 1]! * 3;
      const ic = b.indices[i + 2]! * 3;
      const ax = b.positions[ia]!, ay = b.positions[ia + 1]!, az = b.positions[ia + 2]!;
      const bx = b.positions[ib]!, by = b.positions[ib + 1]!, bz = b.positions[ib + 2]!;
      const cx = b.positions[ic]!, cy = b.positions[ic + 1]!, cz = b.positions[ic + 2]!;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;

      if (Math.abs(ny) > 1e-3) {
        // Roof triangle must face upward (+Y).
        expect(ny).toBeGreaterThan(0);
        continue;
      }
      const mx = (ax + bx + cx) / 3;
      const mz = (az + bz + cz) / 3;
      const radialDot = nx * (mx - centerX) + nz * (mz - centerZ);
      const distFromCenter = Math.max(Math.abs(mx - centerX), Math.abs(mz - centerZ));
      if (distFromCenter > 8) {
        // Outer wall must point AWAY from building centre.
        expect(radialDot).toBeGreaterThan(0);
        outerWallTris++;
      } else {
        // Courtyard wall must point TOWARD courtyard centre (away from solid masonry).
        expect(radialDot).toBeLessThan(0);
        courtyardWallTris++;
      }
    }
    expect(outerWallTris).toBe(8);
    expect(courtyardWallTris).toBe(8);

    // Textured wall and roof buckets carry world-metric UVs and linear vertex colours matching vertex counts.
    const wallVerts = meshes.buildingWalls.reduce((s, m) => s + m.vertexCount, 0);
    const roofVerts = meshes.buildingRoofs.reduce((s, m) => s + m.vertexCount, 0);
    expect(wallVerts).toBeGreaterThan(0);
    expect(roofVerts).toBeGreaterThan(0);
    for (const m of [...meshes.buildingWalls, ...meshes.buildingRoofs]) {
      expect(m.uvs.length).toBe(m.vertexCount * 2);
      expect(m.colors.length).toBe(m.vertexCount * 3);
    }
    expect(meshes.building.colors.length).toBe(meshes.building.vertexCount * 3);
  });

  it('produces rich architectural facade and roof variety without terracotta on large flat halls', () => {
    const facades = new Set<number>();
    const wallTints = new Set<number>();
    const roofStyles = new Set<number>();
    const roofShapes = new Set<string>();

    // Sample 60 residential houses (12×9 m, 8 m tall).
    for (let i = 0; i < 60; i++) {
      const choice = pickBuildingStyle(i * 23, i * 17, 8, {
        area: 108,
        longLen: 12,
        shortLen: 9,
        fillRatio: 1,
        isConvex: true,
        hasHoles: false,
        vertexCount: 4,
      });
      facades.add(choice.facade);
      wallTints.add(choice.wallTintHex);
      roofStyles.add(choice.roof);
      roofShapes.add(choice.roofShape);
    }
    expect(facades.size).toBeGreaterThanOrEqual(4);
    expect(wallTints.size).toBeGreaterThanOrEqual(10);
    expect(roofStyles.size).toBeGreaterThanOrEqual(4);
    expect(roofShapes.has('hipped')).toBe(true);
    expect(roofShapes.has('gable')).toBe(true);
    expect(roofShapes.has('flat')).toBe(true);

    // Large commercial halls & courtyard blocks must use architectural flat roofs (concrete/gravel/metal), never terracotta tiles.
    const flatAllowed = new Set(['concrete', 'gravel', 'metal']);
    for (let i = 0; i < 40; i++) {
      const hall = pickBuildingStyle(i * 41, -i * 29, 7, {
        area: 900,
        longLen: 45,
        shortLen: 20,
        fillRatio: 1,
        isConvex: true,
        hasHoles: false,
        vertexCount: 4,
      });
      expect(hall.roofShape).toBe('flat');
      expect(flatAllowed.has(BUILDING_ROOF_STYLES[hall.roof]!.id)).toBe(true);
      expect(hall.hasRooftopDetails).toBe(true);
      expect(hall.facade).toBeLessThan(BUILDING_FACADE_STYLES.length);
    }
  });

  it('builds watertight upward-facing 3D pitched roofs on residential footprints and parapets on large halls', () => {
    const houses = Array.from({ length: 16 }, (_, i) => ({
      kind: 'building' as const,
      rings: [
        [
          [i * 30, 0],
          [i * 30 + 14, 0],
          [i * 30 + 14, 9],
          [i * 30, 9],
        ] as [number, number][],
      ],
      height: 8,
      minHeight: 0,
    }));
    const hall = {
      kind: 'building' as const,
      rings: [
        [
          [0, 50],
          [50, 50],
          [50, 80],
          [0, 80],
        ] as [number, number][],
      ],
      height: 7,
      minHeight: 0,
    };

    const meshes = buildBasemapMeshes([...houses, hall]);
    const pitchedBuckets = [3, 4, 5].map((idx) => meshes.buildingRoofs[idx]!);
    let pitchedTris = 0;
    let maxPitchedY = 0;
    for (const m of pitchedBuckets) {
      expect(m.uvs.length).toBe(m.vertexCount * 2);
      expect(m.colors.length).toBe(m.vertexCount * 3);
      for (let i = 0; i < m.indices.length; i += 3) {
        const ia = m.indices[i]! * 3;
        const ib = m.indices[i + 1]! * 3;
        const ic = m.indices[i + 2]! * 3;
        const ax = m.positions[ia]!, ay = m.positions[ia + 1]!, az = m.positions[ia + 2]!;
        const bx = m.positions[ib]!, by = m.positions[ib + 1]!, bz = m.positions[ib + 2]!;
        const cx = m.positions[ic]!, cy = m.positions[ic + 1]!, cz = m.positions[ic + 2]!;
        const e1x = bx - ax, e1z = bz - az;
        const e2x = cx - ax, e2z = cz - az;
        const ny = e1z * e2x - e1x * e2z;
        expect(ny).toBeGreaterThan(0);
        maxPitchedY = Math.max(maxPitchedY, ay, by, cy);
        pitchedTris++;
      }
    }
    expect(pitchedTris).toBeGreaterThan(0);
    // Ridge must rise noticeably above the 8 m eave height.
    expect(maxPitchedY).toBeGreaterThan(9.5);
  });

  it('extends ground-level building walls below sloped and carved terrain while keeping roofs level and elevated parts intact', () => {
    // Sloped hillside rising east (+0.25 m/m), with a deep road-carved trough near east = 10.
    const datumAt = (east: number) => 10 + east * 0.25;
    const groundAt = (east: number) => datumAt(east) - 1 - (Math.abs(east - 10) < 4 ? 3 : 0);

    const meshes = buildBasemapMeshes(
      [
        { kind: 'building', rings: [square(0, 0, 20)], height: 10, minHeight: 0 },
        { kind: 'building', rings: [square(4, 4, 8)], height: 22, minHeight: 10 },
      ],
      { buildingDatumAt: datumAt, buildingGroundAt: groundAt },
    );

    // Ground-level building: max datum over [0..20] is 10 + 5 = 15, so roof sits level at 25.
    // Along the south/north edges passing over the carved trough at east=10 (ground = 12.5 - 1 - 3 = 8.5),
    // wall bottoms must extend strictly below 8.5 m so no gap appears above the terrain.
    const plainYs = meshes.building.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...plainYs)).toBeLessThan(8.5);
    expect(plainYs.some((y) => Math.abs(y - 25) < 1e-6)).toBe(true);

    // Textured wall mesh must also extend below the trough and preserve physical vertical UV scale.
    const wallMesh = meshes.buildingWalls.find((m) => m.vertexCount > 0)!;
    const wallYs = wallMesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...wallYs)).toBeLessThan(8.5);
    // Negative v-coordinates on extended foundations wrap seamlessly without stretching upper floors.
    const wallVs = wallMesh.uvs.filter((_, i) => i % 2 === 1);
    expect(Math.min(...wallVs)).toBeLessThan(0);

    // Elevated part (minHeight = 10, footprint east in [4..12], max datum = 13) must stay at 13 + 10 = 23, not drop to ground.
    const elevatedOnly = buildBasemapMeshes(
      [{ kind: 'building', rings: [square(4, 4, 8)], height: 22, minHeight: 10 }],
      { buildingDatumAt: datumAt, buildingGroundAt: groundAt },
    );
    const elevYs = elevatedOnly.building.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...elevYs)).toBeCloseTo(23, 6);
    expect(Math.max(...elevYs)).toBeCloseTo(35, 6);
  });
});

describe('loadBasemap', () => {
  beforeEach(() => clearTileCache());
  const tileJson = { tiles: ['https://tiles.example/{z}/{x}/{y}.pbf'], maxzoom: 14, attribution: '<a>OpenFreeMap</a> &copy; OpenMapTiles' };
  const bbox = [16.3718, 48.2068, 16.3758, 48.2096] as const;

  it('fetches TileJSON and tiles with CORS and decodes them', async () => {
    const tile = sampleTile();
    const fetchFn = vi.fn((url: string, _init?: RequestInit) =>
      Promise.resolve(url.endsWith('.pbf') ? new Response(tile.slice().buffer) : new Response(JSON.stringify(tileJson))),
    );
    const result = await loadBasemap({ bbox, origin: ORIGIN, fetchFn: fetchFn as unknown as typeof fetch, marginKm: 0 });
    expect(result.attribution).toBe('OpenFreeMap © OpenMapTiles');
    expect(result.tileCount).toBeGreaterThan(0);
    expect(result.failedTiles).toBe(0);
    expect(result.polygons.length).toBeGreaterThan(0);
    expect(fetchFn.mock.calls.every((c) => (c[1] as RequestInit).mode === 'cors')).toBe(true);
    // Second load is served from the tile cache.
    fetchFn.mockClear();
    await loadBasemap({ bbox, origin: ORIGIN, fetchFn: fetchFn as unknown as typeof fetch, marginKm: 0 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('tolerates empty and failing tiles', async () => {
    let n = 0;
    const fetchFn = vi.fn((url: string) => {
      if (!url.endsWith('.pbf')) return Promise.resolve(new Response(JSON.stringify(tileJson)));
      n++;
      return Promise.resolve(n === 1 ? new Response(null, { status: 204 }) : new Response('x', { status: 500 }));
    });
    const result = await loadBasemap({ bbox, origin: ORIGIN, fetchFn: fetchFn as unknown as typeof fetch, marginKm: 0.5 });
    expect(result.tileCount).toBeGreaterThan(1);
    expect(result.failedTiles).toBe(result.tileCount - 1);
  });

  it('fails when the source or all tiles are unavailable', async () => {
    const down = vi.fn(() => Promise.resolve(new Response('x', { status: 503 })));
    await expect(loadBasemap({ bbox, origin: ORIGIN, fetchFn: down as unknown as typeof fetch })).rejects.toThrow('TileJSON');
    const tilesDown = vi.fn((url: string) =>
      Promise.resolve(url.endsWith('.pbf') ? new Response('x', { status: 500 }) : new Response(JSON.stringify(tileJson))),
    );
    await expect(loadBasemap({ bbox, origin: ORIGIN, fetchFn: tilesDown as unknown as typeof fetch })).rejects.toThrow('unavailable');
  });
});

describe('basemap surroundings (#122)', () => {
  beforeEach(() => clearTileCache());

  it('splits the ring into strips around the inner box', () => {
    expect(ringStrips([1, 1, 2, 2], [0, 0, 3, 3])).toEqual([
      [0, 0, 3, 1],
      [0, 2, 3, 3],
      [0, 1, 1, 2],
      [2, 1, 3, 2],
    ]);
    // An inner box reaching past the outer edge leaves no strip on that side.
    expect(ringStrips([1, 1, 4, 2], [0, 0, 3, 3])).toHaveLength(3);
  });

  it('loads ground polygons only, outside the detailed area', async () => {
    const tile = sampleTile();
    const tileJson = { tiles: ['https://tiles.example/{z}/{x}/{y}.pbf'], maxzoom: 14, attribution: 'OpenFreeMap' };
    const fetchFn = vi.fn((url: string) =>
      Promise.resolve(url.endsWith('.pbf') ? new Response(tile.slice().buffer) : new Response(JSON.stringify(tileJson))),
    );
    const inner = [16.3718, 48.2068, 16.3758, 48.2096] as const;
    const result = await loadBasemapRing({ inner: [...inner], outer: expandBbox([...inner], 2), origin: ORIGIN, fetchFn: fetchFn as unknown as typeof fetch });
    expect(result.tileCount).toBeGreaterThan(4);
    expect(result.polygons.length).toBeGreaterThan(0);
    expect(result.polygons.some((p) => p.kind === 'building')).toBe(false);
  });
});

describe('mapLimit', () => {
  it('limits concurrency and keeps result order', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await mapLimit([1, 2, 3, 4, 5], 2, async (i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      if (i === 3) throw new Error('boom');
      return i * 10;
    });
    expect(peak).toBe(2);
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : 'x'))).toEqual([10, 20, 'x', 40, 50]);
  });
});
