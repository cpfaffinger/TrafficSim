import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScenarioClient, type Scenario } from '../api/scenarioClient';
import { ImportPanel, type ViewerApi } from '../components/ImportPanel';
import { InspectorPanel } from '../components/InspectorPanel';
import { NetworkSummaryPanel } from '../components/NetworkSummaryPanel';
import { WorkspaceTabs, type Tool } from '../components/WorkspaceTabs';
import { Playback, SimulationPanel, type SimulationSettings } from '../components/SimulationPanel';
import { SmartSignalsPanel } from '../components/SmartSignalsPanel';
import { DataBasisPanel, type ActivityAnalysis } from '../components/DataBasisPanel';
import { DemandEditorHost } from '../demand/DemandEditorHost';
import { ViewToolbar } from '../components/ViewToolbar';
import { StartMap } from '../components/StartMap';
import { DemoIntro } from '../components/DemoIntro';
import { parseNetworkPackage } from '../network/parse';
import { SceneCameraPad } from '../components/SceneCameraPad';
import { SceneCompass } from '../components/SceneCompass';
import { SceneCredit } from '../components/SceneCredit';
import { DriverHud } from '../components/DriverHud';
import { ShowcaseHud } from '../components/ShowcaseHud';
import { defaultDemandCycle } from '../lib/demandCycle';
import type { DriverTelemetry } from '../lib/driverView';
import { DrawRoadPanel } from '../editor/components/DrawRoadPanel';
import { EditorPanel } from '../editor/components/EditorPanel';
import { EditorToolbar } from '../editor/components/EditorToolbar';
import { carrySelection } from '../editor/selection';
import { mergeAttributions } from '../lib/attribution';
import { inspect, PackageIndex } from '../network/inspect';
import { inspectVehicle } from '../network/vehicleInspect';
import type { PickTarget } from '../network/meshData';
import type { BBox, NetworkPackage } from '../network/types';
import { BUILDING_TEXTURE_ATTRIBUTIONS } from '../basemap/basemapMeshes';
import { NetworkScene, type BasemapStatus } from '../scene/NetworkScene';
import { PEDESTRIAN_MODEL_ATTRIBUTIONS } from '../scene/pedestrianCatalogue';
import { VEHICLE_MODEL_ATTRIBUTIONS } from '../scene/vehicleCatalogue';
import { useNetworkSimulation } from './useNetworkSimulation';
import { useShowcaseDirector } from './useShowcaseDirector';
import { useHeatmap } from './useHeatmap';
import { HeatmapPanel } from '../components/HeatmapPanel';
import { ScenarioPanel } from '../scenarios/ScenarioPanel';
import { SharedScenarioPanel } from '../scenarios/SharedScenarioPanel';
import { ComparePanel } from '../runs/ComparePanel';
import { RunsPanel, type SimResults } from '../runs/RunsPanel';
import { useNetworkEditor } from './useNetworkEditor';
import { confirmDiscard } from '../editor/discard';
import { isRing, type LonLat, type Ring } from '../lib/polygonArea';
import {
  debugFileName,
  debugReport,
  debugSelection,
  downloadText,
  simLogFileName,
  simLogReport,
  worldDebugFileName,
  worldDebugReport,
} from '../lib/debugReport';
import { BUILD_ID } from '../lib/version';
import '../editor/editor.css';

export interface NetworkViewerProps {
  api: ViewerApi;
  onDirty?: (dirty: boolean) => void;
  onAttributions: (attributions: string[]) => void;
  /** Opens a shared scenario read-only (#76): no import and no edit tools. */
  shareToken?: string | null;
  scenarioClient?: ScenarioClient;
  /** Opens the sources and licences page (#128). */
  onSources?: () => void;
  /** Shows the synthetic demo town (#145) instead of the import tools. */
  demo?: boolean;
  /** Automatically loads a network (if none loaded) and launches Kiosk Showcase mode (`?kiosk=1`). */
  autoShowcase?: boolean;
  /** Notifies the app shell when full-screen Kiosk Showcase mode is entered or exited. */
  onKioskChange?: (active: boolean) => void;
}

const language = () => (typeof navigator !== 'undefined' ? navigator.language.slice(0, 2) : undefined);

/** Network viewer and editor: import panel, 3D scene, inspector, scenarios and edit tools (glue only; logic lives in lib/, network/, editor/). */
export function NetworkViewer({
  api,
  onDirty,
  onAttributions,
  shareToken = null,
  scenarioClient,
  onSources,
  demo = false,
  autoShowcase = false,
  onKioskChange,
}: NetworkViewerProps) {
  const [tool, setTool] = useState<Tool>('map');
  const [compact, setCompact] = useState(false);
  const [networkName, setNetworkName] = useState('');
  const demandVisible = useRef(false);
  const openTool = useCallback((next: Tool) => {
    setTool(next);
    setCompact(false);
  }, []);
  const sceneHost = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<NetworkScene | null>(null);
  const [pkg, setPkg] = useState<NetworkPackage | null>(null);
  const [target, setTarget] = useState<PickTarget | null>(null);
  /** Clicked vehicle (#125): its state, route and trip in the inspector. */
  const [vehicleId, setVehicleId] = useState<number | null>(null);
  const [following, setFollowing] = useState(false);
  const [driverRoute, setDriverRoute] = useState(false);
  const [driverView, setDriverView] = useState(false);
  const [driverTelemetry, setDriverTelemetry] = useState<DriverTelemetry | null>(null);
  const restoreCameraOnDriverExitRef = useRef(true);
  const [basemap, setBasemap] = useState<{ status: BasemapStatus; attribution: string | null }>({ status: 'idle', attribution: null });
  const [geocoderAttribution, setGeocoderAttribution] = useState<string | null>(null);
  const [showTunnels, setShowTunnels] = useState(false);
  // The demo town is not a real place: no basemap under it by default.
  const [showBasemap, setShowBasemap] = useState(!demo);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [showTerrain, setShowTerrain] = useState(true);
  const [showSmartSignals, setShowSmartSignals] = useState(true);
  const [showBuildingTextures, setShowBuildingTextures] = useState(true);
  const [showVehicleModels, setShowVehicleModels] = useState(true);
  const [showVehicleTextures, setShowVehicleTextures] = useState(true);
  const [showStatusColors, setShowStatusColors] = useState(false);
  const [showPedestrianModels, setShowPedestrianModels] = useState(true);
  const [showPedestrianTextures, setShowPedestrianTextures] = useState(true);
  const [simSettings, setSimSettings] = useState<SimulationSettings>({
    demandScale: 100,
    demandCycle: defaultDemandCycle(),
    startTimeOfDay: 7 * 3600,
    truckShare: 0.08,
    seed: 1,
    signalMode: 'smart',
    priorityBias: 1.25,
  });
  const [analysis, setAnalysis] = useState<ActivityAnalysis | null>(null);
  const [demandOpen, setDemandOpen] = useState(false);
  useEffect(() => {
    demandVisible.current = demandOpen;
  }, [demandOpen]);
  const [demandDirty, setDemandDirty] = useState(false);
  // An area preview hides the start map (#140); an outline drawn without a search stays on it (#142).
  const [previewing, setPreviewing] = useState(false);
  const previewingRef = useRef(false);
  const [startRing, setStartRing] = useState<Ring | null>(null);
  const [startBbox, setStartBbox] = useState<BBox | null>(null);
  const [drawMode, setDrawMode] = useState<'rect' | 'polygon' | null>(null);
  const [drawHandler, setDrawHandler] = useState<((point: LonLat) => void) | null>(null);
  const hasPackage = useRef(false);
  useEffect(() => {
    hasPackage.current = pkg !== null;
  }, [pkg]);
  const [sharedScenario, setSharedScenario] = useState<Scenario | null>(null);
  const readOnly = shareToken !== null;
  const scenarios = useMemo(() => scenarioClient ?? new ScenarioClient(), [scenarioClient]);

  useEffect(() => {
    if (!sceneHost.current) return;
    const scene = new NetworkScene(sceneHost.current, {
      onPick: (t) => {
        if (t && !demandVisible.current) openTool('edit');
        setTarget(t);
        setVehicleId(null);
      },
      onPickVehicle: (id) => {
        setTarget(null);
        if (id !== null && !demandVisible.current) openTool('edit');
        setVehicleId(id);
      },
      onBasemap: (status, attribution) => setBasemap((b) => ({ status, attribution: attribution ?? (status === 'ready' ? b.attribution : null) })),
    });
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [openTool]);

  useEffect(() => sceneRef.current?.setTunnelsVisible(showTunnels), [showTunnels]);
  useEffect(() => sceneRef.current?.setBasemapVisible(showBasemap), [showBasemap]);
  useEffect(() => sceneRef.current?.setTerrainVisible(showTerrain), [showTerrain, pkg]);
  useEffect(() => sceneRef.current?.setSmartSignalsVisible(showSmartSignals), [showSmartSignals]);
  useEffect(() => sceneRef.current?.setBuildingTexturesEnabled(showBuildingTextures), [showBuildingTextures]);
  useEffect(() => sceneRef.current?.setVehicleModelsEnabled(showVehicleModels), [showVehicleModels]);
  useEffect(() => sceneRef.current?.setVehicleTexturesEnabled(showVehicleTextures), [showVehicleTextures]);
  useEffect(() => sceneRef.current?.setVehicleStatusColors(showStatusColors), [showStatusColors]);
  useEffect(() => sceneRef.current?.setPedestrianModelsEnabled(showPedestrianModels), [showPedestrianModels]);
  useEffect(() => sceneRef.current?.setPedestrianTexturesEnabled(showPedestrianTextures), [showPedestrianTextures]);

  const index = useMemo(() => (pkg ? new PackageIndex(pkg) : null), [pkg]);
  const model = useMemo(() => (index && target ? inspect(index, target) : null), [index, target]);

  useEffect(() => {
    onAttributions(
      mergeAttributions(
        pkg?.attribution,
        basemap.attribution ? [basemap.attribution] : [],
        geocoderAttribution ? [geocoderAttribution] : [],
        VEHICLE_MODEL_ATTRIBUTIONS,
        BUILDING_TEXTURE_ATTRIBUTIONS,
        PEDESTRIAN_MODEL_ATTRIBUTIONS,
      ),
    );
  }, [pkg, basemap.attribution, geocoderAttribution, onAttributions]);

  // Edited packages replace the displayed one in place: camera and (by OSM ids) selection are kept.
  const shown = useRef<{ index: PackageIndex | null; target: PickTarget | null }>({ index: null, target: null });
  useEffect(() => {
    shown.current = { index, target };
  }, [index, target]);
  const showPackage = useCallback((p: NetworkPackage, keepCamera: boolean) => {
    const before = shown.current;
    const next = keepCamera && before.index ? carrySelection(before.index, new PackageIndex(p), before.target) : null;
    sceneRef.current?.loadPackage(p, { keepCamera });
    sceneRef.current?.select(next);
    setPkg(p);
    setTarget(next);
  }, []);

  // Demo town (#145): loaded once from the backend, shown like an import.
  useEffect(() => {
    if (!demo || !api.getDemoPackage) return;
    const controller = new AbortController();
    api
      .getDemoPackage(controller.signal)
      .then((raw) => showPackage(parseNetworkPackage(raw), false))
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setDemoError(e instanceof Error ? e.message : 'The demo town could not be loaded.');
      });
    return () => controller.abort();
  }, [demo, api, showPackage]);

  const editor = useNetworkEditor({ sceneRef, index, client: scenarios, enabled: !readOnly && !demo && index !== null, showPackage });
  const openScenario = editor.session.scenario;
  // The open scenario, or the shared one read-only.
  const demandScenario = readOnly ? sharedScenario : openScenario;
  const dirty = editor.session.dirty || demandDirty || editor.draft.points.length > 0;
  useEffect(() => onDirty?.(dirty), [dirty, onDirty]);
  useEffect(() => {
    if (!demandDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [demandDirty]);
  const heat = useHeatmap(sceneRef, pkg);
  // Browser run results for saving (#73): the worker answers a `results` request once.
  const pendingResults = useRef<((r: SimResults) => void) | null>(null);
  const onResults = useCallback((r: SimResults) => {
    pendingResults.current?.(r);
    pendingResults.current = null;
  }, []);
  const sim = useNetworkSimulation(pkg, simSettings, sceneRef, demandScenario?.demand ?? undefined, heat.onCells, onResults);
  const { requestResults, watchVehicle, requestDebug } = sim;

  // Vehicle inspector (#125): the worker reports the watched vehicle with every stats frame. A new
  // run (restart, other package or structural settings) has other vehicles: the selection ends.
  // Live demand adjustments do NOT restart the run and preserve the selected/driven vehicle.
  const run = `${sim.generation}:${pkg?.baselineId ?? ''}:${simSettings.seed}:${simSettings.truckShare}:${simSettings.signalMode ?? 'smart'}:${simSettings.priorityBias ?? 1.25}:${simSettings.startTimeOfDay ?? 25200}`;
  const [selectedRun, setSelectedRun] = useState(run);
  if (selectedRun !== run) {
    setSelectedRun(run);
    setVehicleId(null);
  }
  useEffect(() => {
    watchVehicle(vehicleId);
    sceneRef.current?.selectVehicle(vehicleId);
    if (vehicleId === null) sceneRef.current?.showRoute(null);
  }, [vehicleId, watchVehicle]);
  // Following a vehicle (#130) or driver view ends with another selection or when it leaves the network.
  const [followedId, setFollowedId] = useState(vehicleId);
  if (followedId !== vehicleId) {
    setFollowedId(vehicleId);
    setFollowing(false);
    setDriverView(false);
    setDriverTelemetry(null);
  }
  const left = sim.vehicle?.left ?? false;
  useEffect(() => {
    sceneRef.current?.followVehicle(following && !driverView && vehicleId !== null && !left ? vehicleId : null);
  }, [following, driverView, vehicleId, left]);
  useEffect(() => {
    const active = driverView && vehicleId !== null && !left;
    const restoreCamera = restoreCameraOnDriverExitRef.current;
    restoreCameraOnDriverExitRef.current = true;
    sceneRef.current?.setDriverView(
      active ? vehicleId : null,
      (telemetry) => {
        setDriverTelemetry(telemetry);
        if (telemetry === null && active) setDriverView(false);
      },
      { restoreCamera },
    );
  }, [driverView, vehicleId, left]);

  const displayTitle = demo ? 'Demo town' : sharedScenario?.name || networkName || 'Road network';

  const onEnterShowcaseDriver = useCallback((id: number) => {
    setFollowedId(id);
    setVehicleId(id);
    setFollowing(false);
    setDriverView(true);
  }, []);

  const onExitShowcaseDriver = useCallback((restoreCamera: boolean) => {
    restoreCameraOnDriverExitRef.current = restoreCamera;
    setDriverView(false);
    setDriverTelemetry(null);
    setVehicleId(null);
  }, []);

  const onClearShowcaseSelection = useCallback(() => {
    setTarget(null);
    setVehicleId(null);
    setFollowing(false);
    setDriverView(false);
    setDriverTelemetry(null);
    sceneRef.current?.select(null);
  }, []);

  const onRestartWithNextSeed = useCallback(() => {
    setSimSettings((prev) => ({ ...prev, seed: (prev.seed % 9999) + 1 }));
  }, []);

  const showcase = useShowcaseDirector({
    pkg,
    networkTitle: displayTitle,
    sceneRef,
    simReady: sim.ready,
    simRunning: sim.running,
    simTime: sim.time,
    simSpeed: sim.speed,
    vehicles: sim.vehicles,
    seed: simSettings.seed,
    heatmapEnabled: heat.enabled,
    smartSignalsVisible: showSmartSignals,
    onPlay: sim.play,
    onSetSpeed: sim.setSpeed,
    onSetHeatmap: heat.setEnabled,
    onSetSmartSignals: setShowSmartSignals,
    onEnterDriverView: onEnterShowcaseDriver,
    onExitDriverView: onExitShowcaseDriver,
    onClearSelection: onClearShowcaseSelection,
    onRestartWithNextSeed,
    onKioskChange,
  });

  // Unattended kiosk launch (`?kiosk=1` / `?showcase=1`): auto-load latest saved network (or demo) and start director.
  const autoKioskStarted = useRef(false);
  useEffect(() => {
    if (!autoShowcase || pkg || demo || readOnly) return;
    const controller = new AbortController();
    api
      .listNetworks(1, controller.signal)
      .then(async (list) => {
        if (controller.signal.aborted) return;
        const first = list[0];
        if (first) {
          const raw = await api.getPackage(first.id, controller.signal);
          if (!controller.signal.aborted) showPackage(parseNetworkPackage(raw), false);
        } else if (api.getDemoPackage) {
          const raw = await api.getDemoPackage(controller.signal);
          if (!controller.signal.aborted) showPackage(parseNetworkPackage(raw), false);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [autoShowcase, pkg, demo, readOnly, api, showPackage]);

  useEffect(() => {
    if (!autoShowcase || autoKioskStarted.current || !pkg || !sim.ready) return;
    autoKioskStarted.current = true;
    showcase.start();
  }, [autoShowcase, pkg, sim.ready, showcase]);

  useEffect(() => {
    if (!driverView || showcase.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDriverView(false);
        setDriverTelemetry(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [driverView, showcase.active]);
  const vehicleActions = useMemo(
    () =>
      vehicleId === null || left
        ? undefined
        : [
            {
              label: 'Focus',
              onClick: () => {
                setDriverView(false);
                void sceneRef.current?.focusVehicle(vehicleId);
              },
            },
            {
              label: following ? 'Stop following' : 'Follow',
              onClick: () => {
                setDriverView(false);
                setFollowing((f) => !f);
              },
              pressed: following,
            },
            {
              label: driverView ? 'Exit driver view' : 'Driver view',
              onClick: () => {
                setFollowing(false);
                setDriverView((d) => !d);
              },
              pressed: driverView,
            },
          ],
    [vehicleId, following, driverView, left],
  );
  const watched = sim.vehicle;
  const routeKey = watched
    ? `${watched.info.id}:${watched.info.routePos}:${watched.info.route.join()}:${watched.info.trail.length}:${watched.left}`
    : '';
  useEffect(() => {
    if (!watched || vehicleId === null) return;
    const info = watched.info;
    sceneRef.current?.showRoute(watched.left || (driverView && !driverRoute) ? null : { ahead: info.route.slice(info.routePos), driven: info.trail.slice(0, -1), original: info.originalRoute });
    // Redraw only when the vehicle moves on to another link (routeKey), not on every frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, vehicleId, driverView, driverRoute]);
  const linkName = useCallback((id: string) => index?.links.get(id)?.name ?? null, [index]);
  // Debug download (#129): the simulation's view of the selection plus its package data.
  const selection = useMemo(() => debugSelection(vehicleId, target, index), [vehicleId, target, index]);
  const simTime = sim.time;
  const downloadDebug = useCallback(async () => {
    if (!selection) return;
    try {
      const json = await requestDebug(selection.kind, selection.id, selection.lane);
      const context = {
        build: BUILD_ID,
        baselineId: pkg?.baselineId ?? null,
        scenario: openScenario ? { id: openScenario.id, name: openScenario.name } : null,
        settings: simSettings,
      };
      downloadText(debugFileName(selection, simTime), JSON.stringify(debugReport(selection, json, context, index), null, 2));
    } catch (error) {
      window.alert(`No debug data: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [selection, requestDebug, pkg, simSettings, simTime, index, openScenario]);
  const downloadWorldDebug = useCallback(async () => {
    try {
      const json = await requestDebug('world', '', -1);
      const context = {
        build: BUILD_ID,
        baselineId: pkg?.baselineId ?? null,
        scenario: openScenario ? { id: openScenario.id, name: openScenario.name } : null,
        settings: simSettings,
      };
      const name = openScenario?.name || networkName || (demo ? 'demo-town' : 'world');
      downloadText(worldDebugFileName(name, simSettings.seed, simTime), JSON.stringify(worldDebugReport(json, pkg, context), null, 2));
    } catch (error) {
      window.alert(`World debug export failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [requestDebug, pkg, simSettings, simTime, openScenario, networkName, demo]);
  const downloadSimLog = useCallback(() => {
    const context = {
      build: BUILD_ID,
      baselineId: pkg?.baselineId ?? null,
      scenario: openScenario ? { id: openScenario.id, name: openScenario.name } : null,
      settings: simSettings,
    };
    const name = openScenario?.name || networkName || (demo ? 'demo-town' : 'world');
    const repro = { seed: simSettings.seed, time: simTime, stateChecksum: sim.checksum };
    downloadText(simLogFileName(name, simSettings.seed, simTime), JSON.stringify(simLogReport(sim.simLog, repro, context), null, 2));
  }, [pkg, openScenario, simSettings, networkName, demo, simTime, sim.checksum, sim.simLog]);
  const shownModel = useMemo(
    () => (vehicleId !== null && watched ? inspectVehicle(watched.info, linkName, watched.left) : model),
    [vehicleId, watched, linkName, model],
  );
  const collectResults = useCallback(
    () =>
      new Promise<SimResults>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingResults.current = null;
          reject(new Error('The simulation did not answer; play it first.'));
        }, 10000);
        pendingResults.current = (r) => {
          clearTimeout(timer);
          resolve(r);
        };
        requestResults();
      }),
    [requestResults],
  );
  const [runsVersion, setRunsVersion] = useState(0);
  const onRunsChanged = useCallback(() => setRunsVersion((v) => v + 1), []);

  // Demand editor (#54).
  const openScenarioId = openScenario?.id;
  const { setScenario } = editor.session;
  const saveDemand = useCallback(
    async (demand: Record<string, unknown>) => {
      if (openScenarioId) setScenario(await scenarios.updateScenario(openScenarioId, { demand }));
    },
    [openScenarioId, scenarios, setScenario],
  );
  const showSharedDemand = useCallback(() => setDemandOpen(true), []);

  // Data basis of the generated scenarios (#115).
  const baselineForAnalysis = pkg?.baselineId ?? null;
  useEffect(() => {
    setAnalysis(null);
    setNetworkName('');
    if (demo || !baselineForAnalysis || !api.getNetwork) return;
    const controller = new AbortController();
    api
      .getNetwork(baselineForAnalysis, controller.signal)
      .then((n) => {
        if (controller.signal.aborted) return;
        setAnalysis((n.analysis as ActivityAnalysis | undefined) ?? null);
        setNetworkName(n.name ?? '');
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, baselineForAnalysis, demo]);
  const { cancel: cancelDraft } = editor.draft;
  const { startBaseline } = editor.session;

  const onPackage = useCallback(
    (p: NetworkPackage) => {
      if (!confirmDiscard(dirty, (m) => window.confirm(m))) return false;
      cancelDraft();
      setDemandOpen(false);
      setDemandDirty(false);
      openTool('run');
      showPackage(p, false);
      if (p.baselineId) startBaseline(p, p.baselineId);
    },
    [showPackage, startBaseline, dirty, openTool, cancelDraft],
  );
  const onSharedPackage = useCallback((p: NetworkPackage) => showPackage(p, false), [showPackage]);

  const onArea = useCallback((area: BBox | Ring | null, closed?: boolean) => {
    // Before any network is loaded, keep ALL import previews (both drawn rectangles/polygons and
    // searched bboxes) on the crisp 2D OpenStreetMap StartMap instead of switching to a 3D preview.
    if (!hasPackage.current) {
      if (!area) {
        setStartRing(null);
        setStartBbox(null);
      } else if (area.length === 0 || isRing(area)) {
        setStartBbox(null);
        setStartRing(area as Ring);
      } else {
        setStartRing(null);
        setStartBbox(area as BBox);
      }
      previewingRef.current = false;
      setPreviewing(false);
      return;
    }
    setStartRing(null);
    setStartBbox(null);
    // An outline started (or cleared) over a shown area keeps that area on screen.
    previewingRef.current = !!area && (area.length > 0 || previewingRef.current);
    setPreviewing(previewingRef.current);
    sceneRef.current?.showAreaPreview(area, closed ?? true);
  }, []);
  const onDraw = useCallback((handler: ((point: LonLat) => void) | null, mode?: 'rect' | 'polygon') => {
    setDrawHandler(() => handler);
    setDrawMode(handler ? (mode ?? 'polygon') : null);
  }, []);
  useEffect(() => {
    if (tool !== 'map' || demandOpen) return;
    sceneRef.current?.setClickHandler(
      drawHandler
        ? (click) => {
            if (click.geo) drawHandler(click.geo);
            return true;
          }
        : null,
    );
    return () => sceneRef.current?.setClickHandler(null);
  }, [drawHandler, tool, pkg, demandOpen]);

  const closeInspector = useCallback(() => {
    setTarget(null);
    setVehicleId(null);
    sceneRef.current?.select(null);
  }, []);

  const editing = !readOnly && editor.session.baselineId !== null;
  const drawing = editing && editor.mode === 'draw';

  function changeTool(next: Tool) {
    if (next !== 'edit' && drawing) editor.setMode('select');
    openTool(next);
  }

  // Keep the forms mounted so switching tabs preserves inputs and scroll positions.
  const pane = (id: Tool) => ({
    className: 'tool-pane',
    hidden: tool !== id,
    ...(pkg ? { role: 'tabpanel', id: 'pane-' + id, 'aria-labelledby': 'tool-' + id, tabIndex: 0 } : {}),
  });

  return (
    <div className={showcase.active ? 'viewer kiosk' : compact ? 'viewer compact' : 'viewer'}>
      <aside className="panel" aria-label="Network tools">
        {pkg && (
          <Playback
            running={sim.running}
            ready={sim.ready}
            speed={sim.speed}
            time={sim.time}
            error={sim.error}
            onPlay={sim.play}
            onPause={sim.pause}
            onReset={sim.restart}
            onSpeed={sim.setSpeed}
            onShowcase={showcase.start}
          />
        )}
        <div className="workspace-nav">
          {pkg ? <WorkspaceTabs active={tool} editing={editing} onChange={changeTool} /> : (
            <strong>{demo ? 'Demo town' : readOnly ? 'Shared scenario' : 'Road networks'}</strong>
          )}
          <button type="button" className="collapse" aria-expanded={!compact}
            aria-label={compact ? 'Show tools' : 'Expand map'} onClick={() => setCompact(!compact)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d={compact ? 'M5 15l7-7 7 7' : 'M5 9l7 7 7-7'} />
            </svg>
          </button>
        </div>
        <div {...pane('map')}>
          {readOnly ? (
            <SharedScenarioPanel api={scenarios} token={shareToken} onPackage={onSharedPackage} onScenario={setSharedScenario} onShowDemand={showSharedDemand} />
          ) : demo ? (
            <DemoIntro error={demoError} />
          ) : (
            <ImportPanel
              api={api}
              onArea={onArea}
              onDraw={onDraw}
              onPackage={onPackage}
              onGeocoderAttribution={setGeocoderAttribution}
              language={language()}
            />
          )}
          {pkg && <NetworkSummaryPanel pkg={pkg} />}
          {pkg && analysis && <DataBasisPanel analysis={analysis} />}
        </div>
        <div {...pane('run')}>
          {pkg && (
            <>
              <SimulationPanel
                settings={simSettings}
                stats={sim.stats}
                timeOfDay={sim.timeOfDay}
                demandFactor={sim.demandFactor}
                scenarioName={demandScenario?.name ?? null}
                vehicles={sim.vehicles}
                onSettings={setSimSettings}
              />
              <SmartSignalsPanel
                signals={sim.smartSignals}
                log={sim.simLog}
                checksum={sim.checksum}
                ready={sim.ready}
                linkName={linkName}
                onExportWorld={() => void downloadWorldDebug()}
                onExportLog={downloadSimLog}
              />
            </>
          )}
          {editing && (
            <ScenarioPanel api={scenarios} session={{ ...editor.session, dirty }} onEditDemand={() => setDemandOpen(true)} />
          )}
        </div>
        <div {...pane('view')}>
          {pkg && (
            <HeatmapPanel
              enabled={heat.enabled}
              metric={heat.metric}
              smooth={heat.smooth}
              range={heat.range}
              bucket={heat.bucket}
              live={heat.live}
              replaying={heat.replaying}
              timeOfDay={heat.timeOfDay}
              onEnabled={heat.setEnabled}
              onMetric={heat.setMetric}
              onSmooth={heat.setSmooth}
              onBucket={heat.setBucket}
              onLive={heat.goLive}
              onReplay={heat.replay}
              comparing={heat.diff?.label ?? null}
              onExitCompare={() => heat.setDiff(null)}
            />
          )}
          <ViewToolbar
            showBasemap={showBasemap}
            showTunnels={showTunnels}
            basemapStatus={basemap.status}
            canReset={pkg !== null}
            onShowBasemap={setShowBasemap}
            onShowTunnels={setShowTunnels}
            showTerrain={showTerrain}
            onShowTerrain={pkg?.terrain ? setShowTerrain : undefined}
            showSmartSignals={showSmartSignals}
            onShowSmartSignals={pkg ? setShowSmartSignals : undefined}
            showBuildingTextures={showBuildingTextures}
            onShowBuildingTextures={setShowBuildingTextures}
            showVehicleModels={showVehicleModels}
            onShowVehicleModels={pkg ? setShowVehicleModels : undefined}
            showVehicleTextures={showVehicleTextures}
            onShowVehicleTextures={pkg ? setShowVehicleTextures : undefined}
            showStatusColors={showStatusColors}
            onShowStatusColors={pkg ? setShowStatusColors : undefined}
            showPedestrianModels={showPedestrianModels}
            onShowPedestrianModels={pkg ? setShowPedestrianModels : undefined}
            showPedestrianTextures={showPedestrianTextures}
            onShowPedestrianTextures={pkg ? setShowPedestrianTextures : undefined}
            onShowcase={pkg ? showcase.start : undefined}
            onReset={() => sceneRef.current?.resetView()}
          />
        </div>
        <div {...pane('edit')}>
          {editing && (
            <EditorToolbar session={editor.session} mode={editor.mode} onMode={editor.setMode} onSave={() => void editor.session.save()} />
          )}
          {!drawing && !shownModel && <p className="muted">Select a vehicle, road or junction on the map to inspect it.</p>}
          {drawing && <DrawRoadPanel draft={editor.draft} onFinish={editor.finishRoad} />}
          {editing && !drawing && index && (
            <EditorPanel index={index} target={target} session={editor.session} scope={editor.scope} onScope={editor.setScope} />
          )}
          {pkg && (
            <InspectorPanel
              model={shownModel}
              onClose={closeInspector}
              onDebug={sim.ready && selection ? () => void downloadDebug() : undefined}
              actions={vehicleActions}
            />
          )}
        </div>
        {editing && (
          <div {...pane('results')}>
            {!openScenario && <p className="muted">Open a scenario in Run to save simulation results.</p>}
            {openScenario && (
              <RunsPanel
                api={scenarios}
                scenario={openScenario}
                seed={simSettings.seed}
                collectResults={sim.ready ? collectResults : null}
                onRunsChanged={onRunsChanged}
              />
            )}
            {pkg && editor.session.baselineId && (
              <ComparePanel key={editor.session.baselineId} api={scenarios} baselineId={editor.session.baselineId} pkg={pkg} onDiff={heat.setDiff} refreshKey={runsVersion} />
            )}
          </div>
        )}
      </aside>
      <div className="scene-wrap">
        <div className="scene" ref={sceneHost} />
        {!pkg && !previewing && !readOnly && !demo && (
          <StartMap ring={startRing} bbox={startBbox} drawMode={drawMode} onPick={drawHandler} />
        )}
        {(pkg || previewing) && !driverView && !showcase.active && (
          <>
            <SceneCameraPad scene={() => sceneRef.current} />
            <SceneCompass scene={() => sceneRef.current} />
          </>
        )}
        {pkg && !driverView && !showcase.active && <div className="scene-title">{displayTitle}</div>}
        {driverView && driverTelemetry && (
          <DriverHud
            routeVisible={driverRoute}
            onToggleRoute={() => setDriverRoute((visible) => !visible)}
            telemetry={driverTelemetry}
            speedLimitKmh={watched ? watched.info.speedLimit * 3.6 : null}
            roadName={watched ? linkName(watched.info.link) : null}
            vehicleLabel={watched?.info.vehicleType ?? null}
            onExit={() => {
              if (showcase.active) {
                showcase.stop();
              } else {
                setDriverView(false);
                setDriverTelemetry(null);
              }
            }}
          />
        )}
        {showcase.active && showcase.shot && (
          <ShowcaseHud
            shot={showcase.shot}
            shotProgress={showcase.shotProgress}
            nextRestartInSec={showcase.nextRestartInSec}
            restartIntervalSec={showcase.restartIntervalSec}
            paused={showcase.paused}
            simTime={sim.time}
            vehicles={sim.vehicles}
            seed={simSettings.seed}
            isFullscreen={showcase.isFullscreen}
            onTogglePause={showcase.togglePause}
            onNextShot={showcase.nextShot}
            onRestartCycle={showcase.restartCycle}
            onRestartInterval={showcase.setRestartIntervalSec}
            onToggleFullscreen={showcase.toggleFullscreen}
            onExit={showcase.stop}
          />
        )}
        {onSources && (pkg || previewing || demo || readOnly) && <SceneCredit onSources={onSources} />}
      </div>
      {pkg && demandOpen && demandScenario && (
        <DemandEditorHost
          scenario={demandScenario}
          pkg={pkg}
          sceneRef={sceneRef}
          target={target}
          readOnly={readOnly}
          onSave={readOnly ? undefined : saveDemand}
          onClose={() => setDemandOpen(false)}
          onDirty={setDemandDirty}
        />
      )}
    </div>
  );
}
