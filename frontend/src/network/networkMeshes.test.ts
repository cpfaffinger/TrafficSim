import { describe, expect, it } from 'vitest';
import { loadGoldenFixture } from '../test/goldenFixture';
import { connector, node, packageOf, straightLink } from '../test/networkFactory';
import { createBuildContext } from './buildContext';
import { MeshData } from './meshData';
import { buildNetworkMeshes, networkExtent } from './networkMeshes';
import { connectorEdges, JUNCTION_PATCH_DROP, junctionPatch } from './roadSurface';

/** Scene-space vertices of all triangles owned by `owner`. */
function ownedVertices(mesh: MeshData, owner: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const t of mesh.trianglesOf(owner)) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t * 3 + k]!;
      out.push([mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!]);
    }
  }
  return out;
}

describe('road surfaces (golden fixture)', () => {
  const pkg = loadGoldenFixture();
  const meshes = buildNetworkMeshes(pkg);
  const owner = (t: Parameters<typeof meshes.registry.indexOf>[0]) => meshes.registry.indexOf(t)!;

  it('draws every lane as a ribbon of its own width (lane-accurate)', () => {
    // l1 lane 0: centreline y = -4.875 (north), width 3.25 → scene z = −north spans 3.25..6.5.
    const verts = ownedVertices(meshes.surface, owner({ kind: 'lane', linkId: 'l1', laneIndex: 0 }));
    expect(verts.length).toBe(6);
    const zs = verts.map((v) => v[2]);
    expect(Math.min(...zs)).toBeCloseTo(3.25);
    expect(Math.max(...zs)).toBeCloseTo(6.5);
    const xs = verts.map((v) => v[0]);
    expect(Math.min(...xs)).toBe(-150);
    expect(Math.max(...xs)).toBe(-10);
  });

  it('registers a pick target for every lane, connector and the junction', () => {
    const lanes = pkg.links.reduce((s, l) => s + l.lanes.length, 0);
    const kinds = meshes.registry.targets.map((t) => t.kind);
    expect(kinds.filter((k) => k === 'lane')).toHaveLength(lanes);
    expect(kinds.filter((k) => k === 'connector')).toHaveLength(pkg.connectors.length);
    expect(meshes.registry.indexOf({ kind: 'node', nodeId: 'n0' })).toBeDefined();
    for (const c of pkg.connectors) {
      expect(meshes.surface.trianglesOf(owner({ kind: 'connector', connectorId: c.id })).length).toBeGreaterThan(0);
    }
  });

  it('places the bridge surface at its schematic elevation', () => {
    const ys = ownedVertices(meshes.surface, owner({ kind: 'lane', linkId: 'l9', laneIndex: 1 })).map((v) => v[1]);
    expect(new Set(ys)).toEqual(new Set([6]));
  });

  it('keeps tunnel layers empty when there are no tunnels', () => {
    expect(meshes.tunnelSurface.triangleCount).toBe(0);
    expect(meshes.tunnelMarkings.triangleCount).toBe(0);
  });

  it('covers the junction with a patch slightly below the connectors', () => {
    const ctx = createBuildContext(pkg);
    const patch = junctionPatch(ctx, pkg.connectors)!;
    expect(patch.length).toBeGreaterThanOrEqual(4);
    expect(patch.every((p) => Math.abs(p[2] + JUNCTION_PATCH_DROP) < 1e-9)).toBe(true);
    const xs = patch.map((p) => p[0]);
    expect(Math.min(...xs)).toBeLessThanOrEqual(-10);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(10);
  });

  it('computes the horizontal extent', () => {
    expect(meshes.extent).toEqual([-150, -150, 150, 150]);
    expect(networkExtent(packageOf([], []))).toEqual([-100, -100, 100, 100]);
  });
});

describe('connector ribbons', () => {
  it('taper from the incoming to the outgoing lane width', () => {
    const a = straightLink('a', 'n1', 'n2', [0, 0], [10, 0], { width: 3 });
    const b = straightLink('b', 'n2', 'n3', [20, 0], [30, 0], { width: 4 });
    const pkg = packageOf([node('n1', 0, 0), node('n2', 15, 0), node('n3', 30, 0)], [a, b], [connector('c', 'n2', a, b)]);
    const { left, right } = connectorEdges(createBuildContext(pkg), pkg.connectors[0]!);
    expect(left[0]![1] - right[0]![1]).toBeCloseTo(3);
    expect(left[1]![1] - right[1]![1]).toBeCloseTo(4);
  });

  it('puts movements between tunnel links into the tunnel layer', () => {
    const a = straightLink('a', 'n1', 'n2', [0, 0], [10, 0], { structure: 'tunnel', z: -8 });
    const b = straightLink('b', 'n2', 'n3', [20, 0], [30, 0], { structure: 'tunnel', z: -8 });
    const pkg = packageOf([node('n1', 0, 0), node('n2', 15, 0), node('n3', 30, 0)], [a, b], [connector('c', 'n2', a, b)]);
    const meshes = buildNetworkMeshes(pkg);
    expect(meshes.surface.triangleCount).toBe(0);
    expect(meshes.tunnelSurface.triangleCount).toBeGreaterThan(0);
  });

  it('welds backwards miter and sideways Z-loop seam connectors cleanly without protruding ears', () => {
    const a = straightLink('a', 'n1', 'n2', [0, 0], [10, 0], { width: 3.5 });
    const b = straightLink('b', 'n2', 'n3', [10, 1.75], [20, 1.75], { width: 3.5 });
    // Sideways Z-loop Bezier like the ones produced at untrimmed 4->3 lane-count transitions.
    const zLoop = {
      ...connector('c1', 'n2', a, b),
      geometry: [
        [10, 0, 0],
        [10.25, 0.2, 0],
        [9.75, 1.55, 0],
        [10, 1.75, 0],
      ] as [number, number, number][],
    };
    const pkg = packageOf([node('n1', 0, 0), node('n2', 10, 0), node('n3', 20, 1.75)], [a, b], [zLoop]);
    const { left, right } = connectorEdges(createBuildContext(pkg), zLoop);
    expect(left).toHaveLength(2);
    expect(right).toHaveLength(2);
    // All vertices stay strictly on the x=10 seam (zero sideways/longitudinal protruding ears).
    for (const p of [...left, ...right]) {
      expect(p[0]).toBeCloseTo(10, 6);
      expect(p[1]).toBeGreaterThanOrEqual(-1.75 - 1e-6);
      expect(p[1]).toBeLessThanOrEqual(3.5 + 1e-6);
    }
  });
});

describe('Krems bridge split', () => {
  it('continues outer rails and markings across the connector gap without a barrier between the lanes', () => {
    const deck = { z: 6, structure: 'bridge' as const, roadClass: 'primary' as const };
    const a = straightLink('a', 's', 'fork', [0, -40], [0, -6], { ...deck, lanes: 2 });
    const main = straightLink('b', 'fork', 'n', [-1.5, 6], [-1.5, 40], deck);
    const ramp = straightLink('r', 'fork', 'e', [2, 6], [2, 40], deck);
    const turns = [
      { ...connector('ab', 'fork', a, main), fromLane: 1, geometry: [a.lanes[1]!.geometry[1]!, main.lanes[0]!.geometry[0]!] },
      connector('ar', 'fork', a, ramp),
    ];
    const m = buildNetworkMeshes(packageOf([node('fork', 0, 0)], [a, main, ramp], turns));
    const owner = m.registry.indexOf({ kind: 'node', nodeId: 'fork' })!;
    const rails = ownedVertices(m.structures, owner).filter(([, y]) => y > 6);
    expect(rails.length).toBeGreaterThan(0);
    expect(rails.every(([x]) => Math.abs(x) > 2)).toBe(true);
    expect(ownedVertices(m.markings, owner).length).toBeGreaterThan(0);
  });
});

describe('legacy Vienna junction geometry', () => {
  it('removes the reversed 15 cm stub at l347 without moving the endpoint', () => {
    const link = straightLink('l347', 'a', 'b', [0, 0], [15, 0]);
    link.lanes[0]!.geometry = [[0, 0, 0], [-0.15, 0.02, 0], [9, 0, 0], [15, 0, 0]];
    const meshes = buildNetworkMeshes(packageOf([], [link]));
    expect(meshes.surface.triangleCount).toBe(4);
    expect(meshes.extent[0]).toBe(0);
    expect(link.lanes[0]!.geometry).toHaveLength(4);
  });

  it('spreads the n37 two-to-four lane transition over the narrow approach', () => {
    const a = straightLink('a', 'w', 'n37', [-60, 0], [0, 0], { lanes: 2 });
    const b = straightLink('b', 'n37', 'e', [0, 0], [70, 0], { lanes: 4 });
    const turns = [0, 1, 1, 1].map((fromLane, toLane) => ({
      ...connector(String(toLane), 'n37', a, b), fromLane, toLane,
    }));
    const m = buildNetworkMeshes(packageOf([node('n37', 0, 0)], [a, b], turns));
    const patch = ownedVertices(m.surface, m.registry.indexOf({ kind: 'node', nodeId: 'n37' })!);
    expect(Math.min(...patch.map(([x]) => x))).toBeLessThan(-8);
    expect(Math.max(...patch.map(([x]) => x))).toBe(0);
    expect(a.lanes[0]!.geometry.at(-1)).toEqual([0, -1.5, 0]);
  });

  it('leaves the island between one-way branches unpaved', () => {
    const a = straightLink('a', 'w', 'fork', [-60, 0], [-10, 0]);
    const b = straightLink('b', 'fork', 'e', [10, 0], [60, 0]);
    const c = straightLink('c', 'fork', 's', [10, -10], [50, -30]);
    const turns = [connector('ab', 'fork', a, b), connector('ac', 'fork', a, c)];
    const m = buildNetworkMeshes(packageOf([node('fork', 0, 0)], [a, b, c], turns));
    const patch = m.registry.indexOf({ kind: 'node', nodeId: 'fork' })!;
    expect(m.surface.trianglesOf(patch)).toHaveLength(m.surface.triangleCount / 2 - 3);
    expect(m.registry.indexOf({ kind: 'connector', connectorId: 'ac' })).toBeDefined();
  });

  it('does not build walls to datum zero under terrain-level streets', () => {
    const pkg = packageOf([], [straightLink('a', 'w', 'e', [0, 0], [60, 0], { z: 21 })]);
    pkg.terrain = { west: 0, south: 0, rows: 2, columns: 2, cellSize: 100, heights: [21, 21, 21, 21], originElevation: 180 };
    expect(buildNetworkMeshes(pkg).structures.triangleCount).toBe(0);
  });
});
