import * as THREE from 'three';
import { toScene } from '../network/geo';
import { MeshData } from '../network/meshData';
import { offsetPolyline } from '../network/polyline';
import type { NetworkPackage, Vec3 } from '../network/types';
import type { SmartSignalTelemetry } from '../sim/networkProtocol';
import { disposeGroup, toBufferGeometry } from './geometry';

export interface BeaconDisplay {
  title: string;
  subtitle: string;
  accent: string;
  fillPeak: number;
}

/** Extracts the last `lengthM` metres of a polyline, ending at the stop line (last point). */
export function tailSlice(line: readonly Vec3[], lengthM: number): Vec3[] {
  if (line.length < 2 || lengthM <= 0.1) return [];
  const out: Vec3[] = [line[line.length - 1]!];
  let remaining = lengthM;
  for (let i = line.length - 1; i > 0 && remaining > 0; i--) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (segLen <= 1e-6) continue;
    if (segLen <= remaining) {
      out.push(a);
      remaining -= segLen;
    } else {
      const f = remaining / segLen;
      out.push([b[0] + (a[0] - b[0]) * f, b[1] + (a[1] - b[1]) * f, b[2] + (a[2] - b[2]) * f]);
      remaining = 0;
    }
  }
  out.reverse();
  return out;
}

/** Colour for a detector lane's queue fill ratio (0 = free/cyan-green, 0.5 = amber, 0.8+ = crimson). */
export function fillColor(fillRatio: number, isTurnLane: boolean): number {
  const f = Math.min(1, Math.max(0, fillRatio));
  if (f >= 0.75) return 0xef4444;
  if (f >= 0.45) return 0xf59e0b;
  if (f >= 0.12) return isTurnLane ? 0x38bdf8 : 0x22c55e;
  return isTurnLane ? 0x0ea5e9 : 0x10b981;
}

/** Concise HUD text and colour for a 3D junction Smart City beacon. */
export function beaconSummary(ctrl: SmartSignalTelemetry): BeaconDisplay {
  const roleLabel = ctrl.phaseRole === 'main' ? 'MAIN' : ctrl.phaseRole === 'turn' ? 'TURN' : 'SIDE';
  const fillPeak = Math.round(Math.max(0, ...ctrl.detectors.map((d) => d.fillRatio)) * 100);
  const turnPeak = Math.round(Math.max(0, ...ctrl.detectors.filter((d) => d.isTurnLane).map((d) => d.fillRatio)) * 100);

  let title: string;
  let accent: string;
  if (ctrl.stage === 'amber') {
    const t = ctrl.estimatedSwitchIn !== null ? `${Math.ceil(ctrl.estimatedSwitchIn)}s` : '';
    title = `AMB ${t}`.trim();
    accent = '#f59e0b';
  } else if (ctrl.stage === 'allRed') {
    const t = ctrl.estimatedSwitchIn !== null ? `${Math.ceil(ctrl.estimatedSwitchIn)}s` : '';
    title = `CLR ${t}`.trim();
    accent = '#ef4444';
  } else {
    const sw = ctrl.estimatedSwitchIn === null ? 'REST' : `→ ${Math.ceil(ctrl.estimatedSwitchIn)}s`;
    title = `${roleLabel} · ${sw}`;
    accent = ctrl.phaseRole === 'main' ? '#22c55e' : '#38bdf8';
  }

  const modeTag = ctrl.mode === 'smart' ? 'SMART' : ctrl.mode === 'actuated' ? 'ACT' : 'FIX';
  const qText = turnPeak > 0 ? `T ${turnPeak}%` : fillPeak > 0 ? `Q ${fillPeak}%` : 'FREE';
  const subtitle = `${modeTag} · ${qText}`;
  return { title, subtitle, accent, fillPeak };
}

interface LaneGeom {
  geometry: readonly Vec3[];
  width: number;
  length: number;
}

interface BeaconEntry {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  key: string;
}

function drawBeacon(canvas: HTMLCanvasElement, display: BeaconDisplay): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  // Rounded dark pill background with crisp accent border.
  const r = 14;
  ctx.fillStyle = 'rgba(15, 23, 34, 0.88)';
  ctx.strokeStyle = display.accent;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(4, 4, width - 8, height - 8, r);
  ctx.fill();
  ctx.stroke();

  // Status dot.
  ctx.fillStyle = display.accent;
  ctx.beginPath();
  ctx.arc(24, 30, 8, 0, Math.PI * 2);
  ctx.fill();

  // Primary status & switch countdown.
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 24px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(display.title, 42, 30);

  // Mode & queue fill indicator.
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(display.subtitle, 20, 62);

  // Compact bottom fill gauge bar.
  const barX = 18;
  const barY = 78;
  const barW = width - 36;
  const barH = 10;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.fillRect(barX, barY, barW, barH);
  const fillW = Math.round((barW * Math.min(100, display.fillPeak)) / 100);
  if (fillW > 0) {
    ctx.fillStyle = display.fillPeak >= 75 ? '#ef4444' : display.fillPeak >= 45 ? '#f59e0b' : '#22c55e';
    ctx.fillRect(barX, barY, fillW, barH);
  }
}

function addRibbon(data: MeshData, line: Vec3[], width: number, lift: number): void {
  if (line.length < 2) return;
  const raise = (p: readonly number[]): Vec3 => [p[0]!, p[1]!, p[2]! + lift];
  data.strip(offsetPolyline(line, width / 2).map(raise), offsetPolyline(line, -width / 2).map(raise));
}

/**
 * 3D Smart City visualization overlay:
 * - Inductive-loop sensor zones & live queue fill-level bars on every monitored approach/turn lane
 * - Floating junction HUD beacons showing active phase role, switch countdown and peak turn-lane fill
 */
export class SmartSignalLayer {
  readonly group = new THREE.Group();
  private readonly ribbonsGroup = new THREE.Group();
  private readonly beaconsGroup = new THREE.Group();
  private lanes = new Map<string, LaneGeom>();
  private beacons = new Map<string, BeaconEntry>();
  private visible = true;

  constructor() {
    this.group.add(this.ribbonsGroup, this.beaconsGroup);
  }

  prepare(pkg: NetworkPackage): void {
    this.clear();
    this.lanes = new Map();
    for (const link of pkg.links) {
      for (const lane of link.lanes) {
        this.lanes.set(`${link.id}:${lane.index}`, {
          geometry: lane.geometry,
          width: lane.width,
          length: lane.length,
        });
      }
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
  }

  update(signals: readonly SmartSignalTelemetry[]): void {
    disposeGroup(this.ribbonsGroup);
    if (!this.visible || signals.length === 0) return;

    // Group lane sensor ribbons by colour bucket to keep draw calls minimal.
    const zoneTrack = new MeshData();
    const zoneActive = new MeshData();
    const fillBuckets = new Map<number, MeshData>();
    const bucket = (color: number) => {
      let data = fillBuckets.get(color);
      if (!data) {
        data = new MeshData();
        fillBuckets.set(color, data);
      }
      return data;
    };

    const seenBeacons = new Set<string>();

    for (const ctrl of signals) {
      for (const det of ctrl.detectors) {
        const lane = this.lanes.get(`${det.linkId}:${det.laneIndex}`);
        if (!lane || lane.geometry.length < 2) continue;

        const zoneLen = Math.min(lane.length, det.detectorLength);
        const zoneLine = tailSlice(lane.geometry, zoneLen);
        const stripWidth = Math.max(0.9, lane.width * (det.isTurnLane ? 0.62 : 0.45));
        addRibbon(det.occupied ? zoneActive : zoneTrack, zoneLine, stripWidth, 0.14);

        if (det.queueMeters > 0.5 || det.fillRatio > 0.02) {
          const fillLen = Math.min(lane.length, Math.max(det.queueMeters, zoneLen * det.fillRatio));
          const fillLine = tailSlice(lane.geometry, fillLen);
          const color = fillColor(det.fillRatio, det.isTurnLane);
          addRibbon(bucket(color), fillLine, Math.max(1.1, lane.width * 0.72), 0.22);
        }
      }

      // Update floating cluster HUD beacon.
      seenBeacons.add(ctrl.id);
      const display = beaconSummary(ctrl);
      const key = `${display.title}|${display.subtitle}|${display.accent}|${display.fillPeak}`;
      let entry = this.beacons.get(ctrl.id);
      if (!entry && typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 100;
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        const material = new THREE.SpriteMaterial({
          map: texture,
          transparent: true,
          depthTest: true,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(material);
        sprite.renderOrder = 12;
        sprite.scale.set(22, 8.6, 1);
        this.beaconsGroup.add(sprite);
        entry = { sprite, canvas, texture, key: '' };
        this.beacons.set(ctrl.id, entry);
      }
      if (entry) {
        entry.sprite.position.set(...toScene([ctrl.position[0], ctrl.position[1], ctrl.position[2] + 10]));
        if (entry.key !== key) {
          entry.key = key;
          drawBeacon(entry.canvas, display);
          entry.texture.needsUpdate = true;
        }
      }
    }

    // Remove beacons for clusters no longer present.
    for (const [id, entry] of this.beacons) {
      if (!seenBeacons.has(id)) {
        this.beaconsGroup.remove(entry.sprite);
        entry.texture.dispose();
        entry.sprite.material.dispose();
        this.beacons.delete(id);
      }
    }

    const addOverlay = (data: MeshData, color: number, opacity: number, order: number) => {
      if (data.triangleCount === 0) return;
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(toBufferGeometry(data), mat);
      mesh.renderOrder = order;
      this.ribbonsGroup.add(mesh);
    };

    addOverlay(zoneTrack, 0x38bdf8, 0.22, 7);
    addOverlay(zoneActive, 0x38bdf8, 0.45, 7.5);
    for (const [color, data] of fillBuckets) {
      addOverlay(data, color, 0.78, 8);
    }
  }

  clear(): void {
    disposeGroup(this.ribbonsGroup);
    for (const entry of this.beacons.values()) {
      this.beaconsGroup.remove(entry.sprite);
      entry.texture.dispose();
      entry.sprite.material.dispose();
    }
    this.beacons.clear();
  }

  dispose(): void {
    this.clear();
    this.lanes.clear();
  }
}
