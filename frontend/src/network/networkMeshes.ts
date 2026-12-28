import { renderRoads } from './renderRoads';
import { createBuildContext } from './buildContext';
import { buildMarkings } from './markings';
import { MeshData, PickRegistry } from './meshData';
import { buildRoadSurfaces } from './roadSurface';
import { buildStructures, buildTunnelShell } from './structures';
import type { NetworkPackage } from './types';

/** All renderable geometry of one network package, merged per material (one draw call each). */
export interface NetworkMeshes {
  registry: PickRegistry;
  surface: MeshData;
  tunnelShell: MeshData;
  tunnelSurface: MeshData;
  markings: MeshData;
  tunnelMarkings: MeshData;
  structures: MeshData;
  /** Horizontal extent in package ENU: [minEast, minNorth, maxEast, maxNorth]. */
  extent: [number, number, number, number];
}

export function buildNetworkMeshes(pkg: NetworkPackage): NetworkMeshes {
  const roads = renderRoads(pkg);
  const ctx = createBuildContext(roads);
  const out: NetworkMeshes = {
    registry: ctx.registry,
    surface: new MeshData(),
    tunnelShell: new MeshData(),
    tunnelSurface: new MeshData(),
    markings: new MeshData(),
    tunnelMarkings: new MeshData(),
    structures: new MeshData(),
    extent: networkExtent(pkg),
  };
  buildRoadSurfaces(ctx, out);
  buildMarkings(ctx, out, roads.tapers);
  buildStructures(ctx, out.structures);
  buildTunnelShell(ctx, out.tunnelShell);
  return out;
}

export function networkExtent(pkg: NetworkPackage): [number, number, number, number] {
  let ext: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (x: number, y: number) => {
    ext = [Math.min(ext[0], x), Math.min(ext[1], y), Math.max(ext[2], x), Math.max(ext[3], y)];
  };
  for (const n of pkg.nodes) add(n.x, n.y);
  for (const l of pkg.links) for (const p of l.geometry) add(p[0], p[1]);
  return Number.isFinite(ext[0]) ? ext : [-100, -100, 100, 100];
}
