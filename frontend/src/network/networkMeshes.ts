import { renderRoads } from './renderRoads';
import { createBuildContext, type BuildContext } from './buildContext';
import { buildMarkings, dashPattern, EDGE_INSET, EDGE_LINE_WIDTH, LINE_WIDTH, paintLine } from './markings';
import { MeshData, PickRegistry } from './meshData';
import { dashIntervals } from './polyline';
import { buildRoadSurfaces, connectorEdges } from './roadSurface';
import { buildStructures, buildTunnelShell, deckSection } from './structures';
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
  buildBranchDetails(ctx, out);
  return out;
}

// Only carry markings and outer rails across a lane-for-lane split or merge.
// A shared lane or a crossing movement has no unambiguous through boundary.
function buildBranchDetails(ctx: BuildContext, out: NetworkMeshes): void {
  for (const [nodeId, turns] of ctx.connectorsByNode) {
    if (turns.length < 2 || turns.some((c) => c.turn !== 'through' || c.signalGroup !== null || c.length < 1)) continue;
    const incoming = new Set(turns.map((c) => c.fromLink));
    const outgoing = new Set(turns.map((c) => c.toLink));
    if ((incoming.size === 1) === (outgoing.size === 1)) continue;
    const fork = incoming.size === 1;
    const trunk = ctx.links.get(fork ? turns[0]!.fromLink : turns[0]!.toLink)!;
    const arms = [...incoming, ...outgoing].map((id) => ctx.links.get(id)!);
    if (arms.some((l) => l.oppositeLink || l.structure === 'tunnel') || trunk.lanes.length !== turns.length) continue;
    if (arms.reduce((n, l) => n + l.lanes.length, 0) !== 2 * turns.length) continue;
    if (new Set(turns.map((c) => ctx.links.get(c.fromLink)!.lanes[c.fromLane])).size !== turns.length ||
        new Set(turns.map((c) => ctx.links.get(c.toLink)!.lanes[c.toLane])).size !== turns.length) continue;
    const ordered = [...turns].sort((a, b) => fork ? a.fromLane - b.fromLane : a.toLane - b.toLane);
    const edges = ordered.map((c) => connectorEdges(ctx, c));
    const right = edges[0]!.right, left = edges.at(-1)!.left;
    const owner = ctx.registry.register({ kind: 'node', nodeId });
    out.markings.setOwner(owner);
    paintLine(out.markings, right, -EDGE_INSET, EDGE_LINE_WIDTH, (length) => [[0, length]]);
    paintLine(out.markings, left, EDGE_INSET, EDGE_LINE_WIDTH, (length) => [[0, length]]);
    const { dash, gap } = dashPattern(trunk.roadClass);
    for (const edge of edges.slice(1)) {
      paintLine(out.markings, edge.right, 0, LINE_WIDTH, (length) => dashIntervals(length, dash, gap));
    }
    if (arms.every((l) => l.structure === 'bridge') && left.length === right.length) {
      out.structures.setOwner(owner);
      deckSection(out.structures, left, right);
    }
  }
  out.markings.setOwner(-1);
  out.structures.setOwner(-1);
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
