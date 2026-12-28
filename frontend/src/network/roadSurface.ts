import { isTunnel, isTunnelConnector, laneEdges, type BuildContext } from './buildContext';
import type { MeshData } from './meshData';
import { convexHull, cumulativeLengths, lift, offsetPolyline } from './polyline';
import type { Connector, Vec3 } from './types';

/** Junction patches sit slightly below connector ribbons so a raycast prefers the movement. */
export const JUNCTION_PATCH_DROP = 0.02;

export interface SurfaceTargets {
  surface: MeshData;
  tunnelSurface: MeshData;
}

/**
 * Road surfaces (#35): one ribbon per lane from its centreline and width, one tapering ribbon per
 * connector (from-lane width → to-lane width) and a convex junction patch per node with movements.
 */
export function buildRoadSurfaces(ctx: BuildContext, out: SurfaceTargets): void {
  for (const link of ctx.pkg.links) {
    const mesh = isTunnel(link) ? out.tunnelSurface : out.surface;
    for (const lane of link.lanes) {
      mesh.setOwner(ctx.registry.register({ kind: 'lane', linkId: link.id, laneIndex: lane.index }));
      const { left, right } = laneEdges(lane);
      mesh.strip(left, right);
    }
  }

  for (const c of ctx.pkg.connectors) {
    const mesh = isTunnelConnector(ctx, c) ? out.tunnelSurface : out.surface;
    mesh.setOwner(ctx.registry.register({ kind: 'connector', connectorId: c.id }));
    const { left, right } = connectorEdges(ctx, c);
    mesh.strip(left, right);
  }

  for (const [nodeId, connectors] of ctx.connectorsByNode) {
    // At a one-way fork the ribbons already cover the movements. A convex cap would
    // pave the entire triangular island between the branches (e.g. Vienna l347).
    if (connectors.every((c) => c.fromLink === connectors[0]!.fromLink) &&
        connectors.some((c) => c.toLink !== connectors[0]!.toLink) &&
        connectors.every((c) => !ctx.links.get(c.toLink)?.oppositeLink)) {
      // Preserve the junction pick target below the movements without filling the island.
      const owner = ctx.registry.register({ kind: 'node', nodeId });
      for (const c of connectors) {
        const mesh = isTunnelConnector(ctx, c) ? out.tunnelSurface : out.surface;
        const { left, right } = connectorEdges(ctx, c);
        mesh.setOwner(owner);
        mesh.strip(lift(left, -JUNCTION_PATCH_DROP), lift(right, -JUNCTION_PATCH_DROP));
      }
      continue;
    }
    const patch = junctionPatch(ctx, connectors);
    if (!patch) continue;
    const mesh = connectors.every((c) => isTunnelConnector(ctx, c)) ? out.tunnelSurface : out.surface;
    mesh.setOwner(ctx.registry.register({ kind: 'node', nodeId }));
    mesh.fan(patch);
  }

  out.surface.setOwner(-1);
  out.tunnelSurface.setOwner(-1);
}

function laneWidth(ctx: BuildContext, linkId: string, index: number): number {
  return ctx.links.get(linkId)?.lanes[index]?.width ?? 3;
}

function endDirection(line: readonly Vec3[], atEnd: boolean): [number, number] | null {
  if (line.length < 2) return null;
  if (atEnd) {
    for (let i = line.length - 1; i > 0; i--) {
      const dx = line[i]![0] - line[i - 1]![0];
      const dy = line[i]![1] - line[i - 1]![1];
      const l = Math.hypot(dx, dy);
      if (l > 1e-4) return [dx / l, dy / l];
    }
  } else {
    for (let i = 0; i < line.length - 1; i++) {
      const dx = line[i + 1]![0] - line[i]![0];
      const dy = line[i + 1]![1] - line[i]![1];
      const l = Math.hypot(dx, dy);
      if (l > 1e-4) return [dx / l, dy / l];
    }
  }
  return null;
}

/**
 * Edges of a connector ribbon whose width tapers linearly from the incoming to the outgoing lane.
 * Endpoints are welded directly to the incoming lane's end edges and outgoing lane's start edges so
 * ribbons meet their lanes seamlessly, and degenerate/backwards/sideways seam connectors collapse to
 * a clean flush quad without protruding miter ears.
 */
export function connectorEdges(ctx: BuildContext, c: Connector): { left: Vec3[]; right: Vec3[] } {
  const fromLane = ctx.links.get(c.fromLink)?.lanes[c.fromLane];
  const toLane = ctx.links.get(c.toLink)?.lanes[c.toLane];
  const fromEdges = fromLane ? laneEdges(fromLane) : null;
  const toEdges = toLane ? laneEdges(toLane) : null;
  const flEnd = fromEdges?.left.at(-1);
  const frEnd = fromEdges?.right.at(-1);
  const tlStart = toEdges?.left[0];
  const trStart = toEdges?.right[0];

  const cum = cumulativeLengths(c.geometry);
  const total = cum.at(-1) ?? 0;

  if (flEnd && frEnd && tlStart && trStart && fromLane && toLane) {
    const fromDir = endDirection(fromLane.geometry, true);
    const toDir = endDirection(toLane.geometry, false);
    const dirDot = fromDir && toDir ? fromDir[0] * toDir[0] + fromDir[1] * toDir[1] : 0;

    // Detect short miter seams or sideways/backwards Z-loop Beziers between nearly collinear lanes.
    let degenerateSeam = total < 1.5 || c.geometry.length < 2;
    if (!degenerateSeam && fromDir && toDir && dirDot > 0.5) {
      const ax = fromDir[0] + toDir[0];
      const ay = fromDir[1] + toDir[1];
      const al = Math.hypot(ax, ay) || 1;
      const avgX = ax / al;
      const avgY = ay / al;
      for (let i = 0; i < c.geometry.length - 1; i++) {
        const dx = c.geometry[i + 1]![0] - c.geometry[i]![0];
        const dy = c.geometry[i + 1]![1] - c.geometry[i]![1];
        const sl = Math.hypot(dx, dy);
        if (sl > 1e-4 && (dx * avgX + dy * avgY) / sl < 0.35) {
          degenerateSeam = true;
          break;
        }
      }
    }

    if (degenerateSeam) {
      return { left: [flEnd, tlStart], right: [frEnd, trStart] };
    }
  }

  const w0 = laneWidth(ctx, c.fromLink, c.fromLane);
  const w1 = laneWidth(ctx, c.toLink, c.toLane);
  const safeTotal = total || 1;
  const half = cum.map((s) => (w0 + (w1 - w0) * (s / safeTotal)) / 2);
  const left = offsetPolyline(c.geometry, half.map((h) => -h));
  const right = offsetPolyline(c.geometry, half);
  if (flEnd && frEnd && tlStart && trStart && left.length >= 2 && right.length >= 2) {
    left[0] = flEnd;
    right[0] = frEnd;
    left[left.length - 1] = tlStart;
    right[right.length - 1] = trStart;
  }
  return { left, right };
}

/** Convex hull of the lane edge points where movements enter and leave the node. */
export function junctionPatch(ctx: BuildContext, connectors: readonly Connector[]): Vec3[] | null {
  const pts: Vec3[] = [];
  for (const c of connectors) {
    const { left, right } = connectorEdges(ctx, c);
    pts.push(left[0]!, right[0]!, left.at(-1)!, right.at(-1)!);
  }
  const hull = convexHull(pts.map((p) => [p[0], p[1]] as const));
  if (hull.length < 3) return null;
  // Preserve the grade at each cut instead of intersecting sloped lanes with a flat cap.
  return hull.map(([x, y]) => {
    const p = pts.find((point) => point[0] === x && point[1] === y)!;
    return [x, y, p[2] - JUNCTION_PATCH_DROP];
  });
}
