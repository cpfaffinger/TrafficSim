import { useCallback, useEffect, useRef, useState } from 'react';
import { lonLatToTile, tileToLonLat } from '../basemap/tiles';
import { bboxAreaKm2, bboxSizeKm, formatKm2 } from '../lib/area';
import type { LonLat, Ring } from '../lib/polygonArea';
import type { BBox } from '../network/types';

/** Start view before anything is searched (#140): the OSM map of Europe with Austria in the middle. */
export const START_VIEW = { lat: 47.6, lon: 13.35, zoom: 7 };

const TILE = 256;
const MIN_ZOOM = 3;
const MAX_ZOOM = 18;
const TILE_URL = 'https://tile.openstreetmap.org';

interface View {
  /** Fractional while pinching (#160); tiles come from the nearest whole level, scaled. */
  zoom: number;
  /** Centre in world pixels at `zoom`. */
  x: number;
  y: number;
}

function initialView(): View {
  const [tx, ty] = lonLatToTile(START_VIEW.lon, START_VIEW.lat, START_VIEW.zoom);
  return { zoom: START_VIEW.zoom, x: tx * TILE, y: ty * TILE };
}

/** Computes a crisp whole-level view framing `bbox` with comfortable padding. */
function viewForBbox(bbox: BBox, width: number, height: number): View {
  const [w, s, e, n] = bbox;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  let bestZoom = 14;
  for (let z = MAX_ZOOM - 1; z >= MIN_ZOOM; z--) {
    const [x0, y1] = lonLatToTile(w, s, z);
    const [x1, y0] = lonLatToTile(e, n, z);
    const bw = Math.abs(x1 - x0) * TILE;
    const bh = Math.abs(y1 - y0) * TILE;
    if (bw <= width * 0.65 && bh <= height * 0.65) {
      bestZoom = z;
      break;
    }
  }
  const [tx, ty] = lonLatToTile(cx, cy, bestZoom);
  return { zoom: bestZoom, x: tx * TILE, y: ty * TILE };
}

/** The view zoomed by `delta` levels, keeping the world point under `(px, py)` (offset from the centre) in place. */
function zoomAt(v: View, delta: number, px: number, py: number): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom + delta));
  const f = 2 ** (zoom - v.zoom);
  return { zoom, x: (v.x + px) * f - px, y: (v.y + py) * f - py };
}

function bboxFromCorners(a: LonLat, b: LonLat): BBox {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

export interface StartMapProps {
  /** Import polygon outline being drawn on this map (#142). */
  ring?: Ring | null;
  /** Selected/searched import rectangle shown directly on the crisp 2D OSM map. */
  bbox?: BBox | null;
  /** Active drawing tool on the 2D map: `'rect'` supports click-and-drag + 2-click rubber-band preview. */
  drawMode?: 'rect' | 'polygon' | null;
  /** While set, a click (not a drag) adds a corner at that point. */
  onPick?: ((point: LonLat) => void) | null;
  /** Called when a rectangle is finished via click-and-drag in `drawMode === 'rect'`. */
  onRect?: ((bbox: BBox) => void) | null;
}

/** Clicks that moved less than this (pixels) are picks, not drags. */
const CLICK_SLOP = 5;

interface Gesture {
  /** Last position of each finger or mouse button down on the map. */
  points: Map<number, { x: number; y: number }>;
  /** Pixels moved since the first pointer went down. */
  moved: number;
  /** Whether a second pointer joined (a pinch is never a pick). */
  multi: boolean;
  /** Non-null when left-dragging a rectangle in `drawMode === 'rect'`. */
  rectAnchor: LonLat | null;
}

function spread(points: Map<number, { x: number; y: number }>): { x: number; y: number; d: number } {
  const [a = { x: 0, y: 0 }, b = a] = [...points.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}

/** Pannable, zoomable OpenStreetMap raster map shown while selecting or drawing an import area. */
export function StartMap({ ring = null, bbox = null, drawMode = null, onPick = null, onRect = null }: StartMapProps = {}) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(initialView);
  const [size, setSize] = useState({ w: 1024, h: 768 });
  const [hoverPoint, setHoverPoint] = useState<LonLat | null>(null);
  const [dragRect, setDragRect] = useState<[LonLat, LonLat] | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const wheel = useRef(0);
  // Avoid auto-jumping the camera when the user themselves just drew this bbox on the map.
  const localBboxKey = useRef<string | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setSize({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Auto-frame externally proposed bboxes (e.g. from PlaceSearch) so the area sits clearly in view.
  const bboxKey = bbox ? bbox.join(',') : null;
  useEffect(() => {
    if (!bbox || !bboxKey) return;
    if (localBboxKey.current === bboxKey) {
      localBboxKey.current = null;
      return;
    }
    setView((prev) => {
      // Only re-frame if the bbox is outside the current view or tiny/huge on screen.
      const [x0, y1] = lonLatToTile(bbox[0], bbox[1], prev.zoom);
      const [x1, y0] = lonLatToTile(bbox[2], bbox[3], prev.zoom);
      const left = prev.x - size.w / 2;
      const top = prev.y - size.h / 2;
      const sx0 = x0 * TILE - left;
      const sx1 = x1 * TILE - left;
      const sy0 = y0 * TILE - top;
      const sy1 = y1 * TILE - top;
      const bw = Math.abs(sx1 - sx0);
      const bh = Math.abs(sy1 - sy0);
      const visible = sx0 >= 0 && sx1 <= size.w && sy0 >= 0 && sy1 <= size.h && bw >= 40 && bh >= 40 && bw <= size.w * 0.85 && bh <= size.h * 0.85;
      return visible ? prev : viewForBbox(bbox, size.w, size.h);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bboxKey, size.w, size.h]);

  // Clear transient hover/drag preview when exiting draw mode.
  useEffect(() => {
    if (!drawMode && !onPick) {
      setHoverPoint(null);
      setDragRect(null);
    }
  }, [drawMode, onPick]);

  // Wheel zoom by whole levels around the cursor (non-passive, so the page does not scroll).
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      wheel.current += e.deltaY;
      if (Math.abs(wheel.current) < 60) return;
      const delta = wheel.current < 0 ? 1 : -1;
      wheel.current = 0;
      const r = el.getBoundingClientRect();
      setView((v) => zoomAt(v, delta, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const screenToLonLat = useCallback(
    (clientX: number, clientY: number, el: Element): LonLat => {
      const r = el.getBoundingClientRect();
      const wx = view.x - size.w / 2 + (clientX - r.left);
      const wy = view.y - size.h / 2 + (clientY - r.top);
      return tileToLonLat(wx / TILE, wy / TILE, view.zoom);
    },
    [view, size],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const startRectDrag = drawMode === 'rect' && !e.shiftKey && e.button === 0 && !(ring && ring.length > 0);
      const anchor = startRectDrag ? screenToLonLat(e.clientX, e.clientY, e.currentTarget) : null;
      const g: Gesture = gesture.current ?? { points: new Map(), moved: 0, multi: false, rectAnchor: anchor };
      g.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (g.points.size > 1) {
        g.multi = true;
        g.rectAnchor = null;
        setDragRect(null);
      }
      gesture.current = g;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    [drawMode, ring, screenToLonLat],
  );

  // One pointer pans (or drags a rectangle in rect drawMode); two pinch-zoom around their midpoint (#160).
  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const g = gesture.current;
      const last = g?.points.get(e.pointerId);
      if (!g || !last) {
        // Track live hover cursor for rubber-band preview when drawing a rectangle or polygon.
        if (onPick && (drawMode === 'rect' || drawMode === 'polygon' || (ring && ring.length > 0))) {
          setHoverPoint(screenToLonLat(e.clientX, e.clientY, e.currentTarget));
        }
        return;
      }
      const before = g.points.size === 2 ? spread(g.points) : null;
      g.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      g.moved += Math.abs(e.clientX - last.x) + Math.abs(e.clientY - last.y);
      if (g.points.size === 1) {
        if (g.rectAnchor && g.moved >= CLICK_SLOP) {
          const cur = screenToLonLat(e.clientX, e.clientY, e.currentTarget);
          setDragRect([g.rectAnchor, cur]);
          setHoverPoint(cur);
          return;
        }
        if (g.rectAnchor) return; // wait until slop is crossed so click stays clean
        const dx = e.clientX - last.x;
        const dy = e.clientY - last.y;
        setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
        return;
      }
      if (!before || before.d < 1) return;
      const after = spread(g.points);
      const r = e.currentTarget.getBoundingClientRect();
      const px = after.x - r.left - r.width / 2;
      const py = after.y - r.top - r.height / 2;
      const delta = Math.log2(after.d / before.d);
      setView((v) => zoomAt({ ...v, x: v.x - (after.x - before.x), y: v.y - (after.y - before.y) }, delta, px, py));
    },
    [drawMode, onPick, ring, screenToLonLat],
  );

  const release = useCallback((e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return null;
    const wasPinch = g.points.size === 2;
    const at = wasPinch ? spread(g.points) : null;
    g.points.delete(e.pointerId);
    if (at) {
      // Settle on the nearest whole level so the tiles are sharp.
      const r = e.currentTarget.getBoundingClientRect();
      setView((v) => zoomAt(v, Math.round(v.zoom) - v.zoom, at.x - r.left - r.width / 2, at.y - r.top - r.height / 2));
    }
    if (g.points.size === 0) gesture.current = null;
    return g;
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      const g = release(e);
      if (!g || g.points.size > 0 || g.multi) return;
      const point = screenToLonLat(e.clientX, e.clientY, e.currentTarget);
      // Finish click-and-drag rectangle directly when dragged past slop.
      if (g.rectAnchor && g.moved >= CLICK_SLOP) {
        const anchor = g.rectAnchor;
        setDragRect(null);
        const drawn = bboxFromCorners(anchor, point);
        localBboxKey.current = drawn.join(',');
        if (onRect) {
          onRect(drawn);
        } else if (onPick) {
          onPick(anchor);
          onPick(point);
        }
        return;
      }
      setDragRect(null);
      if (!onPick || g.moved >= CLICK_SLOP) return;
      if (drawMode === 'rect' && ring && ring.length === 1) {
        localBboxKey.current = bboxFromCorners(ring[0]!, point).join(',');
      }
      onPick(point);
    },
    [drawMode, onPick, onRect, release, ring, screenToLonLat],
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent) => {
      setDragRect(null);
      release(e);
    },
    [release],
  );

  const onPointerLeave = useCallback(() => {
    if (!gesture.current) setHoverPoint(null);
  }, []);

  const onDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      if (onPick) return; // double clicks add corners while drawing
      const r = e.currentTarget.getBoundingClientRect();
      setView((v) => zoomAt(v, 1, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2));
    },
    [onPick],
  );

  const tz = Math.round(view.zoom);
  const n = 2 ** tz;
  const tile = TILE * 2 ** (view.zoom - tz);
  const toScreen = ([lon, lat]: LonLat): [number, number] => {
    const [tx, ty] = lonLatToTile(lon, lat, view.zoom);
    return [tx * TILE - (view.x - size.w / 2), ty * TILE - (view.y - size.h / 2)];
  };
  const outline = ring?.map(toScreen) ?? [];
  const left = view.x - size.w / 2;
  const top = view.y - size.h / 2;
  const tiles: { key: string; src: string; x: number; y: number }[] = [];
  for (let ty = Math.floor(top / tile); ty <= Math.floor((top + size.h) / tile); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left / tile); tx <= Math.floor((left + size.w) / tile); tx++) {
      const wx = ((tx % n) + n) % n;
      tiles.push({ key: `${tz}/${tx}/${ty}`, src: `${TILE_URL}/${tz}/${wx}/${ty}.png`, x: tx * tile - left, y: ty * tile - top });
    }
  }

  // Active preview rectangle (from live drag, live 2-click rubber-band, or committed bbox).
  const liveRectBbox: BBox | null = dragRect
    ? bboxFromCorners(dragRect[0], dragRect[1])
    : drawMode === 'rect' && ring && ring.length === 1 && hoverPoint
      ? bboxFromCorners(ring[0]!, hoverPoint)
      : bbox;
  const isLivePreview = dragRect !== null || (drawMode === 'rect' && ring !== null && ring.length === 1 && hoverPoint !== null);

  let rectScreen: { x: number; y: number; w: number; h: number; label: string } | null = null;
  if (liveRectBbox) {
    const [sx0, sy1] = toScreen([liveRectBbox[0], liveRectBbox[1]]);
    const [sx1, sy0] = toScreen([liveRectBbox[2], liveRectBbox[3]]);
    const rx = Math.min(sx0, sx1);
    const ry = Math.min(sy0, sy1);
    const rw = Math.abs(sx1 - sx0);
    const rh = Math.abs(sy1 - sy0);
    const sz = bboxSizeKm(liveRectBbox);
    rectScreen = {
      x: rx,
      y: ry,
      w: rw,
      h: rh,
      label: `${sz.widthKm.toFixed(2)} × ${sz.heightKm.toFixed(2)} km · ${formatKm2(bboxAreaKm2(liveRectBbox))} km²`,
    };
  }

  const hoverScreen = hoverPoint ? toScreen(hoverPoint) : null;
  const showPolygonRubberBand = drawMode === 'polygon' && outline.length > 0 && hoverScreen !== null;

  return (
    <div
      ref={host}
      className={onPick || drawMode ? 'start-map drawing' : 'start-map'}
      role="application"
      aria-label={
        drawMode === 'rect'
          ? 'Map: drag to draw an import rectangle (or click two opposite corners). Right-drag or Shift+drag to pan, wheel or pinch to zoom.'
          : onPick
            ? 'Map: click to add corners of the import area, drag to pan, wheel or pinch to zoom.'
            : 'Map of Europe. Drag to pan, wheel, pinch or double-click to zoom. Search a place or draw an area to import its road network.'
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerLeave={onPointerLeave}
      onContextMenu={drawMode === 'rect' ? (e) => e.preventDefault() : undefined}
      onDoubleClick={onDoubleClick}
    >
      {tiles.map((t) => (
        // CORS mode: the app is cross-origin isolated (COEP require-corp); OSM tiles allow any origin.
        <img key={t.key} src={t.src} alt="" crossOrigin="anonymous" draggable={false} style={{ left: t.x, top: t.y, width: tile, height: tile }} />
      ))}
      {(outline.length > 0 || rectScreen) && (
        <svg className="start-map-outline" aria-label="Import outline">
          {rectScreen && (
            <g className={isLivePreview ? 'start-map-rect preview' : 'start-map-rect'}>
              <rect x={rectScreen.x} y={rectScreen.y} width={rectScreen.w} height={rectScreen.h} />
              <circle cx={rectScreen.x} cy={rectScreen.y} r={4} />
              <circle cx={rectScreen.x + rectScreen.w} cy={rectScreen.y} r={4} />
              <circle cx={rectScreen.x + rectScreen.w} cy={rectScreen.y + rectScreen.h} r={4} />
              <circle cx={rectScreen.x} cy={rectScreen.y + rectScreen.h} r={4} />
            </g>
          )}
          {outline.length > 0 && !rectScreen && (
            <>
              {outline.length >= 3 ? <polygon points={outline.join(' ')} /> : <polyline points={outline.join(' ')} />}
              {showPolygonRubberBand && (
                <line
                  className="rubber-band"
                  x1={outline.at(-1)![0]}
                  y1={outline.at(-1)![1]}
                  x2={hoverScreen[0]}
                  y2={hoverScreen[1]}
                />
              )}
              {outline.map(([x, y], k) => (
                <circle key={k} cx={x} cy={y} r={4} />
              ))}
            </>
          )}
        </svg>
      )}
      {rectScreen && rectScreen.w >= 4 && rectScreen.h >= 4 && (
        <div
          className="start-map-badge"
          style={{ left: Math.max(8, Math.min(size.w - 220, rectScreen.x + rectScreen.w / 2)), top: Math.max(8, rectScreen.y - 30) }}
        >
          {rectScreen.label}
        </div>
      )}
      {/* Clicks on the buttons are no clicks on the map: they would add corners or zoom twice. */}
      <div className="start-map-zoom" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Zoom in" onClick={() => setView((v) => zoomAt(v, 1, 0, 0))}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => setView((v) => zoomAt(v, -1, 0, 0))}>
          −
        </button>
      </div>
      <div className="start-map-credit">
        ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          OpenStreetMap
        </a>{' '}
        contributors
      </div>
    </div>
  );
}
