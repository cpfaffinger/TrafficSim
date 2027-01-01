import { clipGround, tunnelCut } from './tunnelCut';
import * as THREE from 'three';
import { buildBasemapMeshes } from '../basemap/basemapMeshes';
import { isRing, type Ring } from '../lib/polygonArea';
import { loadBasemap, loadBasemapRing } from '../basemap/loader';
import { expandBbox as expandBboxKm } from '../basemap/tiles';
import { lodFor, sameLod, type LodState } from '../lib/lod';
import { expandBbox } from '../lib/area';
import { stepDriverView, type DriverSmoother, type DriverTelemetry, type VehiclePose } from '../lib/driverView';
import { clampState, frameRect, limitsFor, type RtsCameraState } from '../lib/rtsCamera';
import { nextPick, uniqueOwners, type PreviousPick } from '../lib/picking';
import { fromScene, LocalTangentPlane, toScene } from '../network/geo';
import { MeshData, type PickTarget } from '../network/meshData';
import { offsetPolyline } from '../network/polyline';
import { buildNetworkMeshes, type NetworkMeshes } from '../network/networkMeshes';
import type { BBox, GeoOrigin, NetworkPackage, TerrainGrid } from '../network/types';
import { drapeOnTerrain, subdivide, terrainBounds, terrainHeightAt, terrainNormals, type TerrainBounds } from '../network/terrain';
import { TerrainLayer } from './TerrainLayer';
import { disposeGroup, subsetGeometry, toBufferGeometry } from './geometry';
import { RtsCameraController } from './RtsCameraController';
import { CrossingLayer } from './CrossingLayer';
import { HeatmapLayer } from './HeatmapLayer';
import { SignLayer } from './SignLayer';
import { SimulationLayer } from './SimulationLayer';
import { SmartSignalLayer } from './SmartSignalLayer';
import { TransitLayer } from './TransitLayer';
import { getBuildingMaterials } from './buildingMaterials';
import { applyBuildingOccluder, BUILDING_OCCLUDER_UNIFORMS } from './buildingOccluder';
import { loadPedestrianModels } from './pedestrianModels';
import { loadVehicleModels } from './vehicleModels';

/** Basemap ground layers in drawing order (see loadBasemapFor). */
const GROUND_ORDER = ['landuse', 'park', 'water'] as const;

/** Positron-inspired palette. */
/** The preview basemap covers this multiple of the proposed area's width/height. */
const PREVIEW_BASEMAP_FACTOR = 3;

/** Margin (km) of the detailed basemap around a network (`loadBasemap`'s default). */
const BASEMAP_MARGIN_KM = 0.3;

const COLORS = {
  sky: 0xdfe6ec,
  ground: 0xeceae4,
  landuse: 0xe2e0d9,
  park: 0xcfe0bd,
  water: 0xaecbe0,
  building: 0xf4f1ea,
  asphalt: 0x5a5f66,
  marking: 0xf7f7f2,
  concrete: 0xbab6ad,
  tunnel: 0x4f7cac,
  highlight: 0xff8a00,
  area: 0x3e63dd,
  route: 0x2a8cff,
};

/** Flat ribbon along a polyline (package ENU), `lift` metres above it, for overlays such as a vehicle's route. */
function addRibbon(data: MeshData, line: [number, number, number][], width: number, lift: number): void {
  const raise = (p: readonly number[]): [number, number, number] => [p[0]!, p[1]!, p[2]! + lift];
  data.strip(offsetPolyline(line, width / 2).map(raise), offsetPolyline(line, -width / 2).map(raise));
}

/** Vertex-colored gradient sky dome shown around the horizon in first-person driver view. */
function createSkyDome(): THREE.Mesh {
  // Radius matches the RTS camera far plane (5000 m) so the dome never clips into view at
  // altitude; driver view uses a shorter far plane (3500 m) but stays well inside this.
  const geo = new THREE.SphereGeometry(5500, 28, 18);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const zenith = new THREE.Color(0x3b7eb8);
  const midSky = new THREE.Color(0x8bc2e6);
  const horizon = new THREE.Color(0xeaf2f8);
  const earth = new THREE.Color(0xcfcac0);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / 2600;
    if (ny >= 0) {
      const t = Math.pow(Math.min(1, ny), 0.55);
      if (t < 0.35) {
        c.copy(horizon).lerp(midSky, t / 0.35);
      } else {
        c.copy(midSky).lerp(zenith, (t - 0.35) / 0.65);
      }
    } else {
      const t = Math.min(1, Math.pow(-ny, 0.45) * 1.4);
      c.copy(horizon).lerp(earth, t);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -10;
  mesh.visible = false;
  mesh.frustumCulled = false;
  return mesh;
}

const GROUND_COLORS = { landuse: COLORS.landuse, park: COLORS.park, water: COLORS.water } as const;

/** Lights a mesh draped on the terrain like the terrain itself (smooth normals from the height field). */
function smoothOnTerrain(mesh: THREE.Mesh, heightAt: (east: number, north: number) => number, bounds: TerrainBounds): void {
  const position = mesh.geometry.getAttribute('position');
  mesh.geometry.setAttribute('normal', new THREE.BufferAttribute(terrainNormals(position.array, heightAt, 10, bounds), 3));
}

export type BasemapStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

export interface NetworkSceneCallbacks {
  onPick?: (target: PickTarget | null) => void;
  /** A vehicle was clicked (#125); takes precedence over roads. */
  onPickVehicle?: (id: number) => void;
  onBasemap?: (status: BasemapStatus, attribution: string | null) => void;
}

/** A click on the scene: the ground point under the cursor in package ENU metres (null above the horizon). */
export interface SceneClick {
  ground: [east: number, north: number] | null;
  /** WGS84 position of the click, when the scene has an origin. */
  geo: [lon: number, lat: number] | null;
}

/** Returns true when the click was consumed (e.g. by a drawing tool) and must not pick. */
export type SceneClickHandler = (click: SceneClick) => boolean;

interface Pickable {
  mesh: THREE.Mesh;
  data: MeshData;
}

/**
 * Imperative Three.js scene for imported networks (ADR-0008): ground and basemap, merged road,
 * marking and structure meshes, picking with highlight, RTS camera. Rebuilt per package; all GPU
 * resources of the previous package are disposed.
 */
/** Tilt of the 3D view button (#144): 50° above the horizon. */
const VIEW_3D_PITCH = (50 * Math.PI) / 180;

export class NetworkScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 1, 5000);
  private readonly controls: RtsCameraController;
  private readonly basemapGroup = new THREE.Group();
  private readonly networkGroup = new THREE.Group();
  private tunnelMask: ReturnType<typeof tunnelCut> = null;
  private tunnelOverlay = false;
  private readonly tunnelGroup = new THREE.Group();
  private readonly overlayGroup = new THREE.Group();
  private readonly highlightGroup = new THREE.Group();
  private readonly simulation = new SimulationLayer();
  private readonly smartSignals = new SmartSignalLayer();
  private readonly signs = new SignLayer();
  private readonly transit = new TransitLayer();
  private readonly crossings = new CrossingLayer();
  private readonly heatmap = new HeatmapLayer();
  private readonly terrain = new TerrainLayer();
  private currentPackage: NetworkPackage | null = null;
  private lodMeshes: { markings: THREE.Object3D[]; buildings: THREE.Object3D[] } = { markings: [], buildings: [] };
  private buildingTexturesEnabled = true;
  private plainBuildings: THREE.Object3D | null = null;
  private texturedBuildings: THREE.Object3D | null = null;
  private occluderFocus: { target: [number, number, number]; radius: number } | null = null;
  private lod: LodState = lodFor(0);
  private readonly lastCamera = new THREE.Matrix4();
  private readonly ground: THREE.Mesh;
  private readonly skyDome: THREE.Mesh;
  private readonly resizeObserver: ResizeObserver;
  private readonly raycaster = new THREE.Raycaster();
  /** Route of the selected vehicle (#125). */
  private readonly routeGroup = new THREE.Group();
  /** Vehicle the camera follows (#130). */
  private followed: number | null = null;
  /** First-person driver view state. */
  private driverId: number | null = null;
  private driverSmoother: DriverSmoother | null = null;
  private driverCallback: ((telemetry: DriverTelemetry | null) => void) | null = null;
  private driverLastReport = 0;
  private savedCameraState: RtsCameraState | null = null;
  private driverLook = { yaw: 0, pitch: 0 };
  private driverDrag: { id: number; x: number; y: number } | null = null;
  private readonly clock = new THREE.Timer();
  private frameHandle = 0;
  private disposed = false;
  private dirty = true;
  private meshes: NetworkMeshes | null = null;
  private pickables: Pickable[] = [];
  private previousPick: PreviousPick | null = null;
  private basemapAbort: AbortController | null = null;
  private origin: GeoOrigin | null = null;
  private basemapKey = '';
  /** How far (km) the basemap surroundings reach around the loaded network (#122). */
  private surroundingsKm = 0;
  /** Geo box the current basemap covers. */
  private basemapBbox: BBox | null = null;
  private basemapLoading = false;
  /** While choosing an import area the camera pans freely and the basemap follows the view (#124). */
  private followView = false;
  private followChecked = 0;
  /** Extent of the loaded network in scene coordinates (for its camera limits). */
  private networkRect: [number, number, number, number] | null = null;
  private clickHandler: SceneClickHandler | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: NetworkSceneCallbacks = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.setAttribute('aria-label', 'Road network 3D view. Drag to pan, right-drag to rotate, wheel to zoom, click to inspect.');
    this.renderer.domElement.setAttribute('role', 'application');
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(COLORS.sky);
    this.scene.fog = new THREE.Fog(COLORS.sky, 4000, 12000);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb0b4a8, 2.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-300, 600, 250);
    this.scene.add(sun);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial({ color: COLORS.ground }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.y = -0.3;
    // Drawn before the terrain and the basemap ground layers, which do not write depth.
    this.ground.renderOrder = -5;
    this.ground.scale.set(20_000, 20_000, 1);
    this.skyDome = createSkyDome();
    this.scene.add(this.skyDome, this.ground, this.basemapGroup, this.networkGroup, this.tunnelGroup, this.overlayGroup, this.highlightGroup, this.routeGroup, this.simulation.group, this.smartSignals.group, this.signs.group, this.transit.group, this.heatmap.group, this.terrain.group);
    this.scene.add(this.crossings.markings, this.crossings.pedestrians);

    this.controls = new RtsCameraController(this.camera, this.renderer.domElement, (x, y) => this.pick(x, y));
    this.renderer.domElement.addEventListener('pointerdown', this.onDriverPointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.onDriverPointerMove);
    this.renderer.domElement.addEventListener('pointerup', this.onDriverPointerUp);
    this.renderer.domElement.addEventListener('pointercancel', this.onDriverPointerUp);
    this.renderer.domElement.addEventListener('dblclick', this.onDriverDblClick);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.animate();
    void loadVehicleModels().then((variants) => {
      if (this.disposed || !variants.some((v) => v !== null)) return;
      this.simulation.setVehicleVariants(variants);
      this.dirty = true;
    });
    void loadPedestrianModels().then((variants) => {
      if (this.disposed || !variants.some((v) => v !== null)) return;
      this.crossings.setPedestrianVariants(variants);
      this.dirty = true;
    });
  }

  /** Prepares the live simulation overlay (signal heads + Smart City sensors) for the loaded package. */
  prepareSimulation(pkg: NetworkPackage, signalGroupIds: readonly string[]): void {
    this.simulation.prepare(pkg, signalGroupIds);
    this.smartSignals.prepare(pkg);
    this.dirty = true;
  }

  /** Updates live Smart City sensor bars and junction switch-countdown beacons. */
  updateSmartSignals(signals: readonly import('../sim/networkProtocol').SmartSignalTelemetry[]): void {
    this.smartSignals.update(signals);
    this.dirty = true;
  }

  setSmartSignalsVisible(visible: boolean): void {
    this.smartSignals.setVisible(visible);
    this.dirty = true;
  }

  /** Updates vehicles (stride-9 snapshot) and signal aspects from a simulation frame. */
  updateSimulation(snapshot: Float32Array, signals: Uint8Array): void {
    this.simulation.updateVehicles(snapshot);
    this.simulation.updateSignals(signals);
    this.dirty = true;
  }

  /** Draws the pedestrians of a simulation frame (`pedestrianSnapshot()`, ADR-0020). */
  updatePedestrians(snapshot: Float32Array): void {
    this.crossings.updatePedestrians(snapshot);
    this.dirty = true;
  }

  /** Prepares heatmap ribbons for a lane-cell layout (#59); returns the colour array to fill. */
  prepareHeatmap(lanes: readonly import('../metrics/laneCells').LaneRow[], cellCount: number, cellLength: number): Float32Array | null {
    if (!this.currentPackage) return null;
    this.heatmap.prepare(this.currentPackage, lanes, cellCount, cellLength);
    return this.heatmap.colorArray;
  }

  /** Uploads heatmap colours written into the array returned by `prepareHeatmap`. */
  commitHeatmap(): void {
    this.heatmap.commit();
    this.dirty = true;
  }

  setHeatmapVisible(visible: boolean): void {
    this.heatmap.setVisible(visible);
    this.dirty = true;
  }

  clearSimulation(): void {
    if (this.driverId !== null) this.setDriverView(null);
    this.simulation.clear();
    this.smartSignals.clear();
    this.simulation.selected = null;
    disposeGroup(this.routeGroup);
    this.crossings.clearPedestrians();
    this.dirty = true;
  }

  /**
   * Replaces the displayed network. Basemap tiles are (re)loaded around it in the background.
   * `keepCamera` keeps the view (e.g. when showing an edited version of the same area).
   */
  private networkBbox: BBox | null = null;

  loadPackage(pkg: NetworkPackage, options: { keepCamera?: boolean } = {}): void {
    if (this.driverId !== null) this.setDriverView(null);
    this.networkBbox = pkg.bbox;
    this.currentPackage = pkg;
    this.heatmap.clear();
    const keepCamera = options.keepCamera === true && this.meshes !== null;
    this.clearNetwork();
    this.simulation.clear();
    this.origin = pkg.origin;
    this.meshes = buildNetworkMeshes(pkg);
    const m = this.meshes;

    const surface = this.addMesh(this.networkGroup, m.surface, new THREE.MeshLambertMaterial({ color: COLORS.asphalt }));
    const markings = this.addMesh(
      this.networkGroup,
      m.markings,
      new THREE.MeshLambertMaterial({ color: COLORS.marking, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    );
    markings.renderOrder = 1;
    this.lodMeshes.markings = [markings, this.signs.group, this.transit.group, this.crossings.markings];
    this.signs.load(pkg);
    this.transit.load(pkg);
    this.crossings.load(pkg);
    const structures = this.addMesh(this.networkGroup, m.structures, new THREE.MeshLambertMaterial({ color: COLORS.concrete, flatShading: true }));
    // The physical tunnel is always present. Only its map overlay is optional.
    this.addMesh(this.networkGroup, m.tunnelShell, new THREE.MeshLambertMaterial({
      color: 0x858380, side: THREE.DoubleSide, flatShading: true,
    }));
    const floor = this.addMesh(this.networkGroup, m.tunnelSurface, new THREE.MeshLambertMaterial({ color: COLORS.asphalt, side: THREE.DoubleSide }));
    this.addMesh(this.networkGroup, m.tunnelMarkings, new THREE.MeshBasicMaterial({ color: COLORS.marking, side: THREE.DoubleSide }));
    this.tunnelGroup.visible = this.tunnelOverlay;
    const ghost = (opacity: number, color: number) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: this.driverId !== null, side: THREE.DoubleSide });
    const tunnel = this.addMesh(this.tunnelGroup, m.tunnelSurface, ghost(0.35, COLORS.tunnel));
    tunnel.renderOrder = 5;
    const tunnelMarkings = this.addMesh(this.tunnelGroup, m.tunnelMarkings, ghost(0.5, COLORS.marking));
    tunnelMarkings.renderOrder = 6;
    this.pickables = [
      { mesh: surface, data: m.surface },
      { mesh: structures, data: m.structures },
      { mesh: floor, data: m.tunnelSurface },
    ];

    const [minE, minN, maxE, maxN] = m.extent;
    const rect: [number, number, number, number] = [minE, -maxN, maxE, -minN];
    this.networkRect = rect;
    const { margin, ...limits } = limitsFor(rect, this.controls.limits);
    this.controls.limits = limits;
    this.surroundingsKm = margin / 1000 + 1;
    if (!keepCamera) this.controls.setState(frameRect(rect, (this.camera.fov * Math.PI) / 180, this.camera.aspect, this.controls.limits));
    // Terrain (#87): height field under the network, carved along non-tunnel road corridors so
    // decimated hillside triangles never poke through smoothed roads; far ground sits below its min.
    this.terrain.load(pkg.terrain, { links: pkg.links, connectors: pkg.connectors });
    this.tunnelMask = tunnelCut(m.tunnelSurface);
    this.simulation.tunnelPitch = this.tunnelMask?.pitch;
    for (const mesh of [...this.crossings.markings.children, ...this.signs.group.children]) {
      if (mesh instanceof THREE.Mesh) clipGround(mesh.material, this.tunnelMask);
    }
    // Some legacy surface junction caps extend across the descending approach.
    clipGround(surface.material as THREE.Material, this.tunnelMask);
    clipGround(markings.material as THREE.Material, this.tunnelMask);
    clipGround(this.ground.material as THREE.Material, this.tunnelMask);
    for (const mesh of this.terrain.group.children) {
      if (mesh instanceof THREE.Mesh) clipGround(mesh.material, this.tunnelMask);
    }
    this.ground.position.y = Math.min(-0.3, (this.terrain.minHeight ?? 0) - 1);
    this.loadBasemapFor(pkg.bbox, pkg.origin, pkg.terrain, this.surroundingsKm);
    this.dirty = true;
  }

  /** Shows a proposed import area (outline) with basemap around it; replaces nothing if a package is shown. */
  showAreaPreview(area: BBox | Ring | null, closed = true): void {
    disposeGroup(this.overlayGroup);
    this.dirty = true;
    this.followView = !!area && area.length > 0;
    if (!area) {
      // Preview ended: back to the network's limits and surroundings.
      if (this.networkRect) this.controls.limits = limitsFor(this.networkRect, this.controls.limits);
      // Show the loaded network's surroundings again.
      if (this.networkBbox && this.origin) this.loadBasemapFor(this.networkBbox, this.origin, this.currentPackage?.terrain, this.surroundingsKm);
      return;
    }
    if (area.length === 0) return;
    if (isRing(area)) {
      this.showRingPreview(area, closed);
      return;
    }
    const bbox = area;
    if (!this.meshes) {
      this.origin = { lat: (bbox[1] + bbox[3]) / 2, lon: (bbox[0] + bbox[2]) / 2 };
    }
    const plane = new LocalTangentPlane(this.origin!);
    const [w, s] = plane.toLocal(bbox[0], bbox[1]);
    const [e, n] = plane.toLocal(bbox[2], bbox[3]);
    const corners = [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s],
    ].map(([x, y]) => new THREE.Vector3(...toScene([x!, y!, 1])));
    const outline = new THREE.Line(new THREE.BufferGeometry().setFromPoints(corners), new THREE.LineBasicMaterial({ color: COLORS.area }));
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(e - w, n - s),
      new THREE.MeshBasicMaterial({ color: COLORS.area, transparent: true, opacity: 0.08, depthWrite: false }),
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.set((w + e) / 2, 0.5, -(s + n) / 2);
    this.overlayGroup.add(outline, fill);
    this.controls.limits = { ...limitsFor([w, -n, e, -s], this.controls.limits), bounds: null };
    this.controls.setState(frameRect([w, -n, e, -s], (this.camera.fov * Math.PI) / 180, this.camera.aspect, this.controls.limits));
    // Basemap around the proposed area (with room to draw a custom shape), also over a loaded network.
    this.loadBasemapFor(expandBbox(bbox, PREVIEW_BASEMAP_FACTOR), this.origin!);
  }

  setTunnelsVisible(visible: boolean): void {
    this.tunnelOverlay = visible;
    this.tunnelGroup.visible = visible && this.driverId === null;
    this.dirty = true;
  }

  setTerrainVisible(visible: boolean): void {
    this.terrain.setVisible(visible);
    this.dirty = true;
  }

  setBasemapVisible(visible: boolean): void {
    this.basemapGroup.visible = visible;
    this.dirty = true;
  }

  setVehicleModelsEnabled(enabled: boolean): void {
    this.simulation.use3dModels = enabled;
    this.dirty = true;
  }

  setVehicleTexturesEnabled(enabled: boolean): void {
    this.simulation.vehicleTextures = enabled;
    this.dirty = true;
  }

  setVehicleStatusColors(enabled: boolean): void {
    this.simulation.statusColors = enabled;
    this.dirty = true;
  }

  setBuildingTexturesEnabled(enabled: boolean): void {
    this.buildingTexturesEnabled = enabled;
    this.syncBuildingTextureVisibility();
    this.dirty = true;
  }

  setPedestrianModelsEnabled(enabled: boolean): void {
    this.crossings.use3dModels = enabled;
    this.dirty = true;
  }

  setPedestrianTexturesEnabled(enabled: boolean): void {
    this.crossings.pedestrianTextures = enabled;
    this.dirty = true;
  }

  private syncBuildingTextureVisibility(): void {
    if (this.plainBuildings) this.plainBuildings.visible = !this.buildingTexturesEnabled;
    if (this.texturedBuildings) this.texturedBuildings.visible = this.buildingTexturesEnabled;
  }

  /** Highlights the target (or clears the highlight). */
  select(target: PickTarget | null): void {
    disposeGroup(this.highlightGroup);
    this.dirty = true;
    if (!target || !this.meshes) return;
    const owner = this.meshes.registry.indexOf(target);
    if (owner === undefined) return;
    const material = new THREE.MeshBasicMaterial({
      color: COLORS.highlight,
      transparent: true,
      opacity: 0.55,
      depthTest: this.driverId !== null,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    for (const { data } of this.pickables) {
      const tris = data.trianglesOf(owner);
      if (tris.length === 0) continue;
      const mesh = new THREE.Mesh(subsetGeometry(data, tris), material.clone());
      mesh.renderOrder = 10;
      this.highlightGroup.add(mesh);
    }
    material.dispose();
  }

  /** Outline (and fill when closed) of a polygon import area (#110). */
  private showRingPreview(ring: Ring, closed: boolean): void {
    if (ring.length === 0 || !this.origin) return;
    const plane = new LocalTangentPlane(this.origin);
    const local = ring.map(([lon, lat]) => plane.toLocal(lon, lat));
    const points = (closed ? [...local, local[0]!] : local).map(([x, y]) => new THREE.Vector3(...toScene([x, y, 1.2])));
    const material = new THREE.LineBasicMaterial({ color: COLORS.area });
    this.overlayGroup.add(
      points.length > 1 ? new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material) : new THREE.Points(new THREE.BufferGeometry().setFromPoints(points), new THREE.PointsMaterial({ color: COLORS.area, size: 8, sizeAttenuation: false })),
    );
    if (closed && local.length >= 3) {
      const shape = new THREE.Shape(local.map(([x, y]) => new THREE.Vector2(x, y)));
      const fill = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({ color: COLORS.area, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide }),
      );
      // Shape is built in the ENU x/y plane; lay it on the ground (x = east, z = -north).
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = 0.5;
      this.overlayGroup.add(fill);
    }
  }

  /** Highlights a vehicle (#125). */
  selectVehicle(id: number | null): void {
    this.simulation.selected = id;
    if (id !== this.followed) this.followed = null;
    this.dirty = true;
  }

  /** Centres the camera on a vehicle, closer than 400 m (#130); false when it is not on the network. */
  focusVehicle(id: number): boolean {
    const p = this.simulation.positionOf(id);
    if (!p) return false;
    const s = this.controls.state;
    this.controls.setState({ ...s, target: [p[0], -p[1]], distance: Math.min(s.distance, 400) });
    this.dirty = true;
    return true;
  }

  /** Keeps a vehicle at the centre of the view (null stops following, #130). */
  followVehicle(id: number | null): void {
    this.followed = id;
    if (id !== null) this.focusVehicle(id);
  }

  // The map intentionally reveals underground features. In the cockpit, terrain must occlude them.
  private setOverlayDepthTest(enabled: boolean): void {
    this.tunnelGroup.visible = this.tunnelOverlay && !enabled;
    for (const group of [this.highlightGroup, this.routeGroup]) {
      for (const child of group.children) {
        if (child instanceof THREE.Mesh) child.material.depthTest = enabled;
      }
    }
  }

  /**
   * Enters or exits first-person ego Driver View for a vehicle. Renders from the seated driver's
   * eye position with a sky horizon dome, drag-to-look-around, and live attitude telemetry for the
   * cockpit Artificial Horizon HUD.
   */
  setDriverView(
    id: number | null,
    onTelemetry?: (telemetry: DriverTelemetry | null) => void,
    options: { restoreCamera?: boolean } = {},
  ): void {
    if (id === null) {
      const cb = onTelemetry ?? this.driverCallback;
      if (this.driverId === null) {
        cb?.(null);
        return;
      }
      this.driverId = null;
      this.setOverlayDepthTest(false);
      this.driverSmoother = null;
      this.driverCallback = null;
      this.driverDrag = null;
      this.driverLook = { yaw: 0, pitch: 0 };
      this.simulation.hiddenId = null;
      this.skyDome.visible = false;
      this.camera.fov = 45;
      this.camera.near = 1;
      this.camera.far = 5000;
      this.camera.up.set(0, 1, 0);
      this.camera.updateProjectionMatrix();
      this.controls.enabled = true;
      if (options.restoreCamera !== false && this.savedCameraState) {
        this.controls.setState(this.savedCameraState);
      }
      this.savedCameraState = null;
      this.applyLod(true);
      this.dirty = true;
      cb?.(null);
      return;
    }

    if (this.driverId === null) {
      this.savedCameraState = {
        ...this.controls.state,
        target: [this.controls.state.target[0], this.controls.state.target[1]],
      };
    }
    this.driverId = id;
    this.setOverlayDepthTest(true);
    this.driverSmoother = null;
    this.driverCallback = onTelemetry ?? null;
    this.driverLastReport = 0;
    this.driverLook = { yaw: 0, pitch: 0 };
    this.driverDrag = null;
    this.followed = null;
    this.controls.enabled = false;
    this.simulation.hiddenId = id;
    this.simulation.vehicleScale = 1;
    for (const m of this.lodMeshes.markings) m.visible = true;
    for (const m of this.lodMeshes.buildings) m.visible = true;
    this.camera.fov = 65;
    this.camera.near = 0.25;
    this.camera.far = 3500;
    this.camera.updateProjectionMatrix();
    this.skyDome.visible = true;

    const pose = this.simulation.poseOf(id);
    if (pose) this.applyDriverCamera(pose, 0.016, true);
    this.dirty = true;
  }

  /**
   * Draws a vehicle's trip (#125, #129): the links still ahead bright, the links driven so far faint,
   * and the rest of its original route, where it no longer follows it, in a second colour; null clears it.
   */
  showRoute(trip: { ahead: readonly string[]; driven: readonly string[]; original: readonly string[] } | null): void {
    disposeGroup(this.routeGroup);
    this.dirty = true;
    if (!trip || !this.currentPackage) return;
    const links = new Map(this.currentPackage.links.map((l) => [l.id, l]));
    const lines = (ids: readonly string[]) =>
      ids.map((id) => links.get(id)?.geometry).filter((g): g is [number, number, number][] => !!g && g.length > 1) as [number, number, number][][];
    const ribbon = (ids: readonly string[], color: number, opacity: number, lift: number, width: number) => {
      const data = new MeshData();
      for (const line of lines(ids)) addRibbon(data, line, width, lift);
      if (data.triangleCount === 0) return;
      const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: this.driverId !== null, depthWrite: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(toBufferGeometry(data), material);
      mesh.renderOrder = 9;
      this.routeGroup.add(mesh);
    };
    const used = new Set([...trip.ahead, ...trip.driven]);
    ribbon(
      trip.original.filter((id) => !used.has(id)),
      COLORS.highlight,
      0.55,
      0.5,
      1.2,
    );
    ribbon(trip.driven, COLORS.route, 0.3, 0.55, 1.6);
    ribbon(trip.ahead, COLORS.route, 0.85, 0.6, 1.6);
  }

  /** Routes clicks to a tool before picking (null restores plain picking). */
  setClickHandler(handler: SceneClickHandler | null): void {
    this.clickHandler = handler;
  }

  /** Adds editor overlays (drawn above the network, disposed by their owner). */
  addOverlay(object: THREE.Object3D): void {
    this.scene.add(object);
    this.dirty = true;
  }

  removeOverlay(object: THREE.Object3D): void {
    this.scene.remove(object);
    this.dirty = true;
  }

  /** Requests a redraw after overlays changed. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Turns and tilts the view by the given angles in radians (camera buttons, #144). */
  orbitBy(dYaw: number, dPitch: number): void {
    this.controls.orbitBy(dYaw, dPitch);
    this.dirty = true;
  }

  /** Top-down 2D view or a tilted 3D view; `north` also turns north up (#144). */
  setViewMode(mode: '2d' | '3d', north = false): void {
    this.controls.orbitTo(mode === '2d' ? this.controls.limits.maxPitch : VIEW_3D_PITCH, north ? 0 : undefined);
    this.dirty = true;
  }

  /** Current camera turn (radians, 0 = north up) for the compass (#156). */
  cameraYaw(): number {
    if (this.driverId !== null && this.driverSmoother) {
      return Math.PI / 2 - (this.driverSmoother.heading + this.driverLook.yaw);
    }
    return this.controls.state.yaw;
  }

  /** Turns the view north up, keeping the tilt. */
  northUp(): void {
    this.controls.orbitTo(this.controls.state.pitch, 0);
    this.dirty = true;
  }

  /** Snapshot of all active vehicle poses for the autonomous Kiosk Showcase Director. */
  getVehiclePoses(): VehiclePose[] {
    return this.simulation.allPoses();
  }

  /** Latest pose of a specific vehicle, or null if not currently on the network. */
  getVehiclePose(id: number): VehiclePose | null {
    return this.simulation.poseOf(id);
  }

  /** Copy of the current RTS camera state. */
  getCameraState(): RtsCameraState {
    const s = this.controls.state;
    return { ...s, target: [s.target[0], s.target[1]] };
  }

  /** Moves the RTS camera immediately (clamped to network limits), used by the Showcase Director. */
  setCameraState(state: RtsCameraState): void {
    this.controls.setState(clampState(state, this.controls.limits));
    this.applyLod(false);
    this.dirty = true;
  }

  /** Enables or disables manual RTS camera controls (disabled while Showcase Director drives). */
  setCameraControlsEnabled(enabled: boolean): void {
    if (this.driverId === null) this.controls.enabled = enabled;
  }

  /**
   * Configures camera-to-target building X-ray translucency during low-altitude Showcase Director
   * shots (`target` in Three.js scene coords `[x = east, y = up, z = -north]`, or `null` to disable).
   */
  setShowcaseOccluder(focus: { target: [number, number, number]; radius: number; snapToTerrain?: boolean } | null): void {
    if (focus && focus.snapToTerrain && this.currentPackage?.terrain) {
      const ground = terrainHeightAt(this.currentPackage.terrain, focus.target[0], -focus.target[2]);
      this.occluderFocus = { target: [focus.target[0], ground + focus.target[1], focus.target[2]], radius: focus.radius };
    } else {
      this.occluderFocus = focus ? { target: focus.target, radius: focus.radius } : null;
    }
    this.dirty = true;
  }

  resetView(): void {
    if (!this.meshes) return;
    const [minE, minN, maxE, maxN] = this.meshes.extent;
    this.controls.setState(frameRect([minE, -maxN, maxE, -minN], (this.camera.fov * Math.PI) / 180, this.camera.aspect, this.controls.limits));
    this.dirty = true;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    this.clock.dispose();
    this.simulation.dispose();
    this.smartSignals.dispose();
    this.crossings.dispose();
    this.signs.clear();
    this.tunnelMask?.texture.dispose();
    this.terrain.clear();
    this.transit.clear();
    this.basemapAbort?.abort();
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.onDriverPointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.onDriverPointerMove);
    this.renderer.domElement.removeEventListener('pointerup', this.onDriverPointerUp);
    this.renderer.domElement.removeEventListener('pointercancel', this.onDriverPointerUp);
    this.renderer.domElement.removeEventListener('dblclick', this.onDriverDblClick);
    this.controls.dispose();
    for (const g of [this.basemapGroup, this.networkGroup, this.tunnelGroup, this.overlayGroup, this.highlightGroup]) disposeGroup(g);
    this.ground.geometry.dispose();
    (this.ground.material as THREE.Material).dispose();
    this.skyDome.geometry.dispose();
    (this.skyDome.material as THREE.Material).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private addMesh(group: THREE.Group, data: MeshData, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(toBufferGeometry(data), material);
    mesh.matrixAutoUpdate = false;
    mesh.visible = data.triangleCount > 0;
    group.add(mesh);
    return mesh;
  }

  private clearNetwork(): void {
    this.tunnelMask?.texture.dispose();
    this.tunnelMask = null;
    disposeGroup(this.networkGroup);
    disposeGroup(this.tunnelGroup);
    disposeGroup(this.highlightGroup);
    disposeGroup(this.overlayGroup);
    this.pickables = [];
    this.meshes = null;
    this.previousPick = null;
  }

  /** Loads basemap tiles around `bbox`; with `terrain` the ground polygons and buildings are draped onto it. */
  /**
   * Land, parks and water around a loaded network out to where the camera may pan (#122), after
   * the detailed basemap; ground layers only, drawn below the detailed ones.
   */
  private loadSurroundings(bbox: BBox, origin: GeoOrigin, km: number, signal: AbortSignal, terrain?: TerrainGrid): void {
    const inner = expandBboxKm(bbox, BASEMAP_MARGIN_KM);
    loadBasemapRing({ inner, outer: expandBboxKm(bbox, km), origin, signal })
      .then((result) => {
        if (signal.aborted) return;
        const meshes = buildBasemapMeshes(result.polygons);
        if (terrain) {
          for (const kind of GROUND_ORDER) {
            meshes[kind] = subdivide(meshes[kind], terrain.cellSize * 4);
            drapeOnTerrain(meshes[kind], terrain);
          }
        }
        GROUND_ORDER.forEach((kind, order) => {
          const mat = terrain
            ? new THREE.MeshLambertMaterial({ color: GROUND_COLORS[kind], depthWrite: false, side: THREE.DoubleSide })
            : new THREE.MeshBasicMaterial({ color: GROUND_COLORS[kind], depthWrite: false, side: THREE.DoubleSide });
          const mesh = this.addMesh(this.basemapGroup, meshes[kind], mat);
          if (terrain) smoothOnTerrain(mesh, (east, north) => terrainHeightAt(terrain, east, north), terrainBounds(terrain));
          mesh.renderOrder = -3.5 + order * 0.1;
        });
        this.dirty = true;
      })
      .catch(() => {
        // The surroundings are decoration: the network and its own basemap are already shown.
      });
  }

  private loadBasemapFor(bbox: BBox, origin: GeoOrigin, terrain?: TerrainGrid, surroundings = 0): void {
    const key = `${bbox.join(',')}@${origin.lat},${origin.lon}${terrain ? '+terrain' : ''}+${surroundings}`;
    if (key === this.basemapKey) return;
    this.basemapKey = key;
    this.basemapAbort?.abort();
    const abort = new AbortController();
    this.basemapAbort = abort;
    this.basemapLoading = true;
    this.callbacks.onBasemap?.('loading', null);
    loadBasemap({ bbox, origin, signal: abort.signal })
      .then((result) => {
        if (abort.signal.aborted) return;
        // The previous basemap stays until this one is ready (no blank map while panning, #124).
        disposeGroup(this.basemapGroup);
        this.basemapBbox = bbox;
        this.basemapLoading = false;
        const surfaceHeight = (east: number, north: number) => this.terrain.heightAt(east, north) ?? terrainHeightAt(terrain!, east, north);
        const buildingDatumAt = terrain ? surfaceHeight : undefined;
        const buildingGroundAt = terrain
          ? (east: number, north: number) => (this.terrain.heightAt(east, north) ?? terrainHeightAt(terrain, east, north)) - 1
          : () => this.ground.position.y;
        const meshes = buildBasemapMeshes(result.polygons, { buildingDatumAt, buildingGroundAt });
        if (terrain) {
          // Ground polygons follow the terrain at its sample spacing (#87); buildings are anchored
          // directly to the rendered terrain surface during extrusion so walls never float.
          // Use the same carved/decimated surface as buildings (this.terrain.heightAt) so ground
          // and building footprints share one consistent height source (bug fix: was raw terrainHeightAt
          // which differs from the decimated mesh on hilly terrain, causing seams).
          for (const kind of ['landuse', 'park', 'water'] as const) {
            meshes[kind] = subdivide(meshes[kind], terrain.cellSize);
            drapeOnTerrain(meshes[kind], terrain, surfaceHeight);
          }
        }
        // Ground layers never hide roads, vehicles or markings: drawn first (terrain, landuse, park,
        // water) without writing depth, so on slopes where they rise above a road the road stays visible.
        const ground = (color: number, order: number) => {
          const mat = terrain
            ? new THREE.MeshLambertMaterial({ color, depthWrite: false, side: THREE.DoubleSide })
            : new THREE.MeshBasicMaterial({ color, depthWrite: false, side: THREE.DoubleSide });
          const mesh = this.addMesh(this.basemapGroup, meshes[GROUND_ORDER[order]!], mat);
          if (terrain) smoothOnTerrain(mesh, surfaceHeight, terrainBounds(terrain));
          mesh.renderOrder = -3 + order;
        };
        ground(COLORS.landuse, 0);
        ground(COLORS.park, 1);
        ground(COLORS.water, 2);
        const buildingsRoot = new THREE.Group();
        const plain = this.addMesh(
          buildingsRoot,
          meshes.building,
          applyBuildingOccluder(new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, flatShading: true })),
        );
        const textured = new THREE.Group();
        const mats = getBuildingMaterials(() => {
          this.dirty = true;
        });
        meshes.buildingWalls.forEach((data, i) => {
          const mat = mats.walls[i];
          if (mat && data.triangleCount > 0) this.addMesh(textured, data, mat);
        });
        meshes.buildingRoofs.forEach((data, i) => {
          const mat = mats.roofs[i];
          if (mat && data.triangleCount > 0) this.addMesh(textured, data, mat);
        });
        buildingsRoot.add(textured);
        this.basemapGroup.add(buildingsRoot);
        this.plainBuildings = plain;
        this.texturedBuildings = textured;
        this.syncBuildingTextureVisibility();
        this.lodMeshes.buildings = [buildingsRoot];
        this.applyLod(true);
        this.dirty = true;
        this.callbacks.onBasemap?.('ready', result.attribution);
        if (surroundings) this.loadSurroundings(bbox, origin, surroundings, abort.signal, terrain);
      })
      .catch(() => {
        if (abort.signal.aborted) return;
        this.basemapLoading = false;
        this.basemapKey = '';
        this.callbacks.onBasemap?.('unavailable', null);
      });
  }

  private pick(clientX: number, clientY: number): void {
    if (this.clickHandler) {
      const g = this.controls.groundAt(clientX, clientY);
      const ground = g ? fromScene(g[0], 0, g[1]) : null;
      const geo = ground && this.origin ? new LocalTangentPlane(this.origin).toGeo(ground[0], ground[1]) : null;
      if (this.clickHandler({ ground: ground ? [ground[0], ground[1]] : null, geo: geo ? [geo[0], geo[1]] : null })) return;
    }
    if (!this.meshes) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const vehicle = this.callbacks.onPickVehicle ? this.simulation.vehicleAt(this.raycaster) : null;
    if (vehicle !== null) {
      this.select(null);
      this.callbacks.onPickVehicle!(vehicle);
      return;
    }
    const targets = this.pickables.filter((p) => p.mesh.visible && (p.mesh.parent?.visible ?? true));
    const hits = this.raycaster.intersectObjects(
      targets.map((p) => p.mesh),
      false,
    );
    const owners = uniqueOwners(
      hits.map((h) => {
        const p = targets.find((t) => t.mesh === h.object);
        return { owner: p && h.faceIndex != null ? (p.data.owners[h.faceIndex] ?? -1) : -1, distance: h.distance };
      }),
    );
    const owner = nextPick(owners, { x: clientX, y: clientY }, this.previousPick);
    this.previousPick = owner === null ? null : { x: clientX, y: clientY, owner };
    const target = owner === null ? null : (this.meshes.registry.targets[owner] ?? null);
    this.select(target);
    this.callbacks.onPick?.(target);
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.container;
    if (clientWidth === 0 || clientHeight === 0) return;
    this.renderer.setSize(clientWidth, clientHeight, false);
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private animate = (): void => {
    this.frameHandle = requestAnimationFrame(this.animate);
    this.clock.update();
    const dt = Math.min(this.clock.getDelta(), 0.1);
    const fog = this.scene.fog as THREE.Fog;
    if (this.driverId !== null) {
      const pose = this.simulation.poseOf(this.driverId);
      if (!pose) {
        this.setDriverView(null);
      } else {
        this.applyDriverCamera(pose, dt, false);
        if (fog.far !== 3200 || fog.near !== 1400) {
          fog.near = 1400;
          fog.far = 3200;
          this.dirty = true;
        }
      }
    } else {
      if (this.controls.update(dt)) this.dirty = true;
      this.applyLod(false);
      if (this.followView) this.followBasemap();
      if (this.followed !== null) {
        const p = this.simulation.positionOf(this.followed);
        const t = this.controls.state.target;
        if (!p) this.followed = null;
        else if (Math.hypot(p[0] - t[0], -p[1] - t[1]) > 0.05) this.controls.setState({ ...this.controls.state, target: [p[0], -p[1]] });
      }
      // Render on demand: camera movement, new content or resize. Pointer moves mark dirty via the camera.
      const fogFar = Math.max(6000, this.controls.state.distance * 14);
      if (fog.far !== fogFar) {
        fog.far = fogFar;
        fog.near = fogFar * 0.72;
        this.dirty = true;
      }
    }
    this.stepBuildingOccluder(dt);
    if (this.dirty || this.cameraMoved()) {
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    }
  };

  private stepBuildingOccluder(dt: number): void {
    const focus = this.driverId === null ? this.occluderFocus : null;
    const goal = focus ? 1 : 0;
    const cur = BUILDING_OCCLUDER_UNIFORMS.uOccActive.value;
    const next = Math.abs(goal - cur) < 0.005 ? goal : cur + (goal - cur) * (1 - Math.exp(-dt * 8));
    if (next !== cur) {
      BUILDING_OCCLUDER_UNIFORMS.uOccActive.value = next;
      this.dirty = true;
    }
    if (focus) {
      BUILDING_OCCLUDER_UNIFORMS.uOccCam.value.copy(this.camera.position);
      BUILDING_OCCLUDER_UNIFORMS.uOccTarget.value.set(focus.target[0], focus.target[1], focus.target[2]);
      BUILDING_OCCLUDER_UNIFORMS.uOccRadius.value = focus.radius;
    } else if (next > 0.001) {
      BUILDING_OCCLUDER_UNIFORMS.uOccCam.value.copy(this.camera.position);
    }
  }

  private applyDriverCamera(pose: VehiclePose, dt: number, forceReport: boolean): void {
    const { smoother, camera, telemetry } = stepDriverView(pose, this.driverSmoother, dt, this.driverLook.yaw, this.driverLook.pitch);
    this.driverSmoother = smoother;
    this.camera.position.set(camera.eye[0], camera.eye[1], camera.eye[2]);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(camera.lookAt[0], camera.lookAt[1], camera.lookAt[2]);
    if (Math.abs(camera.roll) > 1e-4) this.camera.rotateZ(camera.roll);
    this.camera.updateMatrixWorld();
    this.skyDome.position.copy(this.camera.position);
    this.dirty = true;

    const now = performance.now();
    if (this.driverCallback && (forceReport || now - this.driverLastReport >= 66)) {
      this.driverLastReport = now;
      this.driverCallback(telemetry);
    }
  }

  private onDriverPointerDown = (e: PointerEvent): void => {
    if (this.driverId === null) return;
    this.driverDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.renderer.domElement.setPointerCapture?.(e.pointerId);
  };

  private onDriverPointerMove = (e: PointerEvent): void => {
    if (this.driverId === null || !this.driverDrag || this.driverDrag.id !== e.pointerId) return;
    const dx = e.clientX - this.driverDrag.x;
    const dy = e.clientY - this.driverDrag.y;
    this.driverDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.driverLook.yaw = Math.max(-1.6, Math.min(1.6, this.driverLook.yaw - dx * 0.0055));
    this.driverLook.pitch = Math.max(-0.35, Math.min(0.35, this.driverLook.pitch - dy * 0.0045));
    this.dirty = true;
  };

  private onDriverPointerUp = (e: PointerEvent): void => {
    if (this.driverDrag?.id === e.pointerId) this.driverDrag = null;
  };

  private onDriverDblClick = (): void => {
    if (this.driverId === null) return;
    this.driverLook = { yaw: 0, pitch: 0 };
    this.dirty = true;
  };

  /**
   * Reloads the basemap around the view once it leaves the loaded area (#124): while choosing an
   * import area the map continues in every direction. Checked twice a second, one load at a time.
   */
  private followBasemap(): void {
    const now = performance.now();
    if (now - this.followChecked < 500 || this.basemapLoading || !this.origin || !this.basemapBbox) return;
    this.followChecked = now;
    const { target, distance } = this.controls.state;
    const half = distance * 1.2;
    const plane = new LocalTangentPlane(this.origin);
    const [east, north] = [target[0], -target[1]];
    const [w, s] = plane.toGeo(east - half, north - half);
    const [e, n] = plane.toGeo(east + half, north + half);
    const b = this.basemapBbox;
    if (w >= b[0] && s >= b[1] && e <= b[2] && n <= b[3]) return;
    this.loadBasemapFor(expandBbox([w, s, e, n], 1.5), this.origin);
  }

  private applyLod(force: boolean): void {
    const next = lodFor(this.controls.state.distance);
    if (!force && sameLod(next, this.lod)) return;
    this.lod = next;
    for (const m of this.lodMeshes.markings) m.visible = next.markings;
    for (const m of this.lodMeshes.buildings) m.visible = next.buildings;
    this.simulation.vehicleScale = next.vehicleScale;
    this.dirty = true;
  }

  private cameraMoved(): boolean {
    if (this.lastCamera.equals(this.camera.matrixWorld)) return false;
    this.lastCamera.copy(this.camera.matrixWorld);
    return true;
  }
}
