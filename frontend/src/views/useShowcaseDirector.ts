import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { RtsCameraState } from '../lib/rtsCamera';
import {
  blendCameraState,
  evaluateShotCamera,
  extractShowcaseLocations,
  planNextShot,
  type ShowcaseShot,
  type ShowcaseShotKind,
} from '../lib/showcaseDirector';
import type { NetworkPackage } from '../network/types';
import { occluderRadiusForShot } from '../scene/buildingOccluder';
import type { NetworkScene } from '../scene/NetworkScene';

/** Default real-time duration (seconds) before the director starts a fresh simulation cycle. */
export const DEFAULT_RESTART_INTERVAL_SEC = 300;
const TRANSITION_SEC = 1.8;

export interface UseShowcaseDirectorArgs {
  pkg: NetworkPackage | null;
  networkTitle: string;
  sceneRef: RefObject<NetworkScene | null>;
  simReady: boolean;
  simRunning: boolean;
  simTime: number;
  simSpeed: number;
  vehicles: number;
  seed: number;
  heatmapEnabled: boolean;
  smartSignalsVisible: boolean;
  onPlay: () => void;
  onSetSpeed: (speed: number) => void;
  onSetHeatmap: (enabled: boolean) => void;
  onSetSmartSignals: (visible: boolean) => void;
  onEnterDriverView: (vehicleId: number) => void;
  onExitDriverView: (restoreCamera: boolean) => void;
  onClearSelection: () => void;
  onRestartWithNextSeed: () => void;
  onKioskChange?: (active: boolean) => void;
}

interface SavedViewerState {
  speed: number;
  heatmap: boolean;
  smartSignals: boolean;
  camera: RtsCameraState | null;
}

/**
 * Autonomous Kiosk / Demo Showcase Director hook: orchestrates dynamic transitions across aerial
 * overview orbits, POI orbits (smart signal junctions, roundabouts, bridges, interchanges),
 * first-person Driver View, dynamic Chase Cam, sweeping corridor flyovers, live traffic heatmaps
 * and busiest-cluster hotspots — with automatic periodic simulation restarts for endless display.
 */
export function useShowcaseDirector(args: UseShowcaseDirectorArgs) {
  const [active, setActive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [restartIntervalSec, setRestartIntervalSec] = useState(DEFAULT_RESTART_INTERVAL_SEC);
  const [shot, setShot] = useState<ShowcaseShot | null>(null);
  const [shotProgress, setShotProgress] = useState(0);
  const [nextRestartInSec, setNextRestartInSec] = useState<number | null>(DEFAULT_RESTART_INTERVAL_SEC);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const catalogue = useMemo(() => (args.pkg ? extractShowcaseLocations(args.pkg) : null), [args.pkg]);

  // Keep latest callbacks & values in a ref so the 60 fps RAF loop never stales or restarts unnecessarily.
  const latestRef = useRef(args);
  latestRef.current = args;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const restartIntervalRef = useRef(restartIntervalSec);
  restartIntervalRef.current = restartIntervalSec;

  const savedRef = useRef<SavedViewerState | null>(null);
  const pendingAutoPlayRef = useRef(false);

  // Mutable runtime state for the RAF camera director.
  const rtRef = useRef<{
    shotIndex: number;
    currentShot: ShowcaseShot | null;
    shotElapsed: number;
    cycleElapsed: number;
    emptyElapsed: number;
    transitionFrom: RtsCameraState | null;
    smoothedChase: RtsCameraState | null;
    recentKinds: ShowcaseShotKind[];
    recentPois: string[];
    recentVehicles: number[];
    recentCorridors: string[];
    lastUiSync: number;
  }>({
    shotIndex: 0,
    currentShot: null,
    shotElapsed: 0,
    cycleElapsed: 0,
    emptyElapsed: 0,
    transitionFrom: null,
    smoothedChase: null,
    recentKinds: [],
    recentPois: [],
    recentVehicles: [],
    recentCorridors: [],
    lastUiSync: 0,
  });

  const applyShot = useCallback(
    (next: ShowcaseShot) => {
      const a = latestRef.current;
      const scene = a.sceneRef.current;
      const rt = rtRef.current;
      const prev = rt.currentShot;

      // Capture current camera before switching away from an aerial shot so transitions glide smoothly.
      const prevWasDriver = prev?.kind === 'driver';
      const fromCamera = !prevWasDriver && scene ? scene.getCameraState() : null;

      if (prevWasDriver && next.kind !== 'driver') {
        a.onExitDriverView(false);
      }

      rt.currentShot = next;
      rt.shotElapsed = 0;
      rt.smoothedChase = null;
      rt.transitionFrom = next.kind === 'driver' ? null : fromCamera;
      rt.recentKinds = [...rt.recentKinds.slice(-5), next.kind];
      if (next.vehicleId !== undefined) rt.recentVehicles = [...rt.recentVehicles.slice(-6), next.vehicleId];
      if (next.kind === 'poi_orbit' && catalogue) {
        const match = catalogue.pois.find((p) => p.title === next.title);
        if (match) rt.recentPois = [...rt.recentPois.slice(-5), match.id];
      }
      if (next.kind === 'flyover' && catalogue) {
        const match = catalogue.corridors.find((c) => c.title === next.title);
        if (match) rt.recentCorridors = [...rt.recentCorridors.slice(-4), match.id];
      }

      a.onSetHeatmap(next.showHeatmap);
      a.onSetSmartSignals(next.showSmartSignals);
      a.onSetSpeed(next.recommendedSpeed);

      if (next.kind === 'driver' && next.vehicleId !== undefined) {
        scene?.setShowcaseOccluder(null);
        a.onEnterDriverView(next.vehicleId);
      } else if (scene) {
        scene.setCameraControlsEnabled(pausedRef.current);
        const initialPose =
          next.kind === 'chase' && next.vehicleId !== undefined
            ? evaluateShotCamera(next, 0, scene.getVehiclePose(next.vehicleId))
            : evaluateShotCamera(next, 0);
        if (initialPose && !fromCamera) {
          scene.setCameraState(initialPose);
        }
        const radius = occluderRadiusForShot(next.kind);
        if (radius !== null && initialPose) {
          scene.setShowcaseOccluder({ target: [initialPose.target[0], 2, initialPose.target[1]], radius, snapToTerrain: true });
        } else {
          scene.setShowcaseOccluder(null);
        }
      }

      setShot(next);
      setShotProgress(0);
    },
    [catalogue],
  );

  const cutToNextShot = useCallback(() => {
    if (!catalogue) return;
    const a = latestRef.current;
    const scene = a.sceneRef.current;
    const rt = rtRef.current;
    const vehicles = scene ? scene.getVehiclePoses() : [];
    const next = planNextShot({
      catalogue,
      vehicles,
      recentShotKinds: rt.recentKinds,
      recentPoiIds: rt.recentPois,
      recentVehicleIds: rt.recentVehicles,
      recentCorridorIds: rt.recentCorridors,
      shotIndex: rt.shotIndex,
      seed: a.seed,
      networkTitle: a.networkTitle,
    });
    rt.shotIndex += 1;
    applyShot(next);
  }, [catalogue, applyShot]);

  const restartCycle = useCallback(() => {
    const a = latestRef.current;
    const rt = rtRef.current;
    if (rt.currentShot?.kind === 'driver') {
      a.onExitDriverView(false);
    }
    rt.cycleElapsed = 0;
    rt.emptyElapsed = 0;
    rt.shotIndex = 0;
    rt.recentVehicles = [];
    pendingAutoPlayRef.current = true;
    setNextRestartInSec(restartIntervalRef.current > 0 ? restartIntervalRef.current : null);
    a.onRestartWithNextSeed();
    cutToNextShot();
  }, [cutToNextShot]);

  const start = useCallback(() => {
    const a = latestRef.current;
    if (!a.pkg || !catalogue) return;
    if (!savedRef.current) {
      savedRef.current = {
        speed: a.simSpeed,
        heatmap: a.heatmapEnabled,
        smartSignals: a.smartSignalsVisible,
        camera: a.sceneRef.current?.getCameraState() ?? null,
      };
    }
    a.onClearSelection();
    const rt = rtRef.current;
    rt.shotIndex = 0;
    rt.currentShot = null;
    rt.shotElapsed = 0;
    rt.cycleElapsed = 0;
    rt.emptyElapsed = 0;
    rt.recentKinds = [];
    rt.recentPois = [];
    rt.recentVehicles = [];
    rt.recentCorridors = [];
    rt.lastUiSync = 0;

    setPaused(false);
    pausedRef.current = false;
    setActive(true);
    a.onKioskChange?.(true);

    if (a.simReady) {
      if (!a.simRunning) a.onPlay();
    } else {
      pendingAutoPlayRef.current = true;
    }
    cutToNextShot();
  }, [catalogue, cutToNextShot]);

  const stop = useCallback(() => {
    const a = latestRef.current;
    const scene = a.sceneRef.current;
    const rt = rtRef.current;
    pendingAutoPlayRef.current = false;
    if (rt.currentShot?.kind === 'driver') {
      a.onExitDriverView(false);
    }
    rt.currentShot = null;
    setActive(false);
    setPaused(false);
    setShot(null);
    a.onKioskChange?.(false);

    const saved = savedRef.current;
    savedRef.current = null;
    scene?.setShowcaseOccluder(null);
    if (saved) {
      a.onSetSpeed(saved.speed);
      a.onSetHeatmap(saved.heatmap);
      a.onSetSmartSignals(saved.smartSignals);
      if (scene) {
        if (saved.camera) scene.setCameraState(saved.camera);
        scene.setCameraControlsEnabled(true);
      }
    } else if (scene) {
      scene.setCameraControlsEnabled(true);
    }

    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  }, []);

  const togglePause = useCallback(() => {
    setPaused((p) => {
      const next = !p;
      pausedRef.current = next;
      const scene = latestRef.current.sceneRef.current;
      if (scene && rtRef.current.currentShot?.kind !== 'driver') {
        scene.setCameraControlsEnabled(next);
      }
      return next;
    });
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  // Track browser fullscreen state.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const { pkg, simReady, simRunning, onPlay } = args;

  // Auto-play the simulation whenever it becomes ready while Showcase is active (including after endless restarts).
  useEffect(() => {
    if (!active) return;
    if (simReady && (!simRunning || pendingAutoPlayRef.current)) {
      pendingAutoPlayRef.current = false;
      onPlay();
    }
  }, [active, simReady, simRunning, onPlay]);

  // If the package is unloaded while active, cleanly exit Showcase mode.
  useEffect(() => {
    if (active && !pkg) stop();
  }, [active, pkg, stop]);

  // Keyboard shortcuts while Showcase mode is active.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
        if (e.key !== 'Escape') return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        stop();
      } else if (e.key === 'ArrowRight' || e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        cutToNextShot();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePause();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, stop, cutToNextShot, togglePause, toggleFullscreen]);

  // 60 fps autonomous director & camera animation loop.
  useEffect(() => {
    if (!active || !catalogue) return;
    let frameId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      frameId = requestAnimationFrame(tick);
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const a = latestRef.current;
      const scene = a.sceneRef.current;
      const rt = rtRef.current;
      const cur = rt.currentShot;
      if (!cur || !scene) return;

      if (!pausedRef.current) {
        rt.shotElapsed += dt;
        rt.cycleElapsed += dt;

        // Self-healing: if traffic ever runs completely dry after warm-up, start a fresh cycle.
        if (a.simReady && a.simRunning && a.simTime > 30 && a.vehicles === 0) {
          rt.emptyElapsed += dt;
          if (rt.emptyElapsed > 12) {
            restartCycle();
            return;
          }
        } else {
          rt.emptyElapsed = 0;
        }

        // Periodic endless auto-restart with fresh seed.
        const interval = restartIntervalRef.current;
        if (interval > 0 && rt.cycleElapsed >= interval) {
          restartCycle();
          return;
        }

        // Handle shot completion or early exit of a tracked/driven vehicle.
        if (cur.kind === 'driver') {
          const alive = cur.vehicleId !== undefined && scene.getVehiclePose(cur.vehicleId) !== null;
          if (rt.shotElapsed >= cur.durationSec || (!alive && rt.shotElapsed > 0.35)) {
            cutToNextShot();
            return;
          }
        } else {
          const vehiclePose = cur.kind === 'chase' && cur.vehicleId !== undefined ? scene.getVehiclePose(cur.vehicleId) : null;
          if (cur.kind === 'chase' && !vehiclePose && rt.shotElapsed > 0.35) {
            cutToNextShot();
            return;
          }
          if (rt.shotElapsed >= cur.durationSec) {
            cutToNextShot();
            return;
          }
          const rawTarget = evaluateShotCamera(cur, rt.shotElapsed, vehiclePose);
          if (rawTarget) {
            let desired = rawTarget;
            // Smooth chase cam tracking so vehicle lane changes and turns feel cinematic.
            if (cur.kind === 'chase') {
              if (!rt.smoothedChase) {
                rt.smoothedChase = rawTarget;
              } else {
                const alpha = 1 - Math.exp(-dt * 4.5);
                rt.smoothedChase = blendCameraState(rt.smoothedChase, rawTarget, alpha);
              }
              desired = rt.smoothedChase;
            }
            const nextCam =
              rt.transitionFrom && rt.shotElapsed < TRANSITION_SEC
                ? blendCameraState(rt.transitionFrom, desired, rt.shotElapsed / TRANSITION_SEC)
                : desired;
            scene.setCameraState(nextCam);

            // Fade foreground buildings blocking the sightline to the focus target on low/mid shots.
            const occRadius = occluderRadiusForShot(cur.kind);
            if (occRadius !== null) {
              const hasExactZ = cur.kind === 'chase' && vehiclePose !== null;
              const targetY = hasExactZ ? vehiclePose.z + 1.2 : 2.5;
              scene.setShowcaseOccluder({
                target: [nextCam.target[0], targetY, nextCam.target[1]],
                radius: occRadius,
                snapToTerrain: !hasExactZ,
              });
            } else {
              scene.setShowcaseOccluder(null);
            }
          }
        }
      }

      // Update React HUD progress ~4 times per second to keep frame time minimal.
      if (now - rt.lastUiSync >= 220) {
        rt.lastUiSync = now;
        setShotProgress(Math.min(1, rt.shotElapsed / Math.max(1, cur.durationSec)));
        const interval = restartIntervalRef.current;
        setNextRestartInSec(interval > 0 ? Math.max(0, interval - rt.cycleElapsed) : null);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [active, catalogue, cutToNextShot, restartCycle]);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      if (savedRef.current) {
        latestRef.current.onKioskChange?.(false);
      }
    };
  }, []);

  return {
    active,
    paused,
    shot,
    shotProgress,
    nextRestartInSec,
    restartIntervalSec,
    isFullscreen,
    start,
    stop,
    togglePause,
    nextShot: cutToNextShot,
    restartCycle,
    setRestartIntervalSec: (seconds: number) => {
      setRestartIntervalSec(seconds);
      restartIntervalRef.current = seconds;
      setNextRestartInSec(seconds > 0 ? Math.max(0, seconds - rtRef.current.cycleElapsed) : null);
    },
    toggleFullscreen,
  };
}
