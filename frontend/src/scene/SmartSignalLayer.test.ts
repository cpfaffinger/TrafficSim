// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { beaconSummary, fillColor, SmartSignalLayer, tailSlice } from './SmartSignalLayer';
import type { SmartSignalTelemetry } from '../sim/networkProtocol';

const sampleCtrl = (over: Partial<SmartSignalTelemetry> = {}): SmartSignalTelemetry => ({
  id: 'n0',
  nodes: ['n0'],
  position: [0, 0, 0],
  mode: 'smart',
  phaseIndex: 0,
  phaseCount: 2,
  phaseRole: 'main',
  stage: 'green',
  elapsed: 12,
  minGreen: 10,
  effectiveMaxGreen: 55,
  estimatedSwitchIn: null,
  nextPhaseIndex: 1,
  decisionReason: 'resting_main',
  switches: 3,
  gapOuts: 2,
  maxOuts: 1,
  skippedPhases: 1,
  phases: [],
  detectors: [
    {
      linkId: 'l1',
      laneIndex: 2,
      phaseIndex: 1,
      isTurnLane: true,
      occupied: true,
      vehiclesInZone: 4,
      queueVehicles: 4,
      queueMeters: 30,
      fillRatio: 0.82,
      maxWait: 18,
      detectorLength: 35,
    },
  ],
  ...over,
});

describe('SmartSignalLayer helpers', () => {
  it('slices the tail of a lane polyline accurately', () => {
    const line: [number, number, number][] = [
      [0, 0, 0],
      [50, 0, 0],
      [100, 0, 0],
    ];
    expect(tailSlice(line, 25)).toEqual([
      [75, 0, 0],
      [100, 0, 0],
    ]);
    expect(tailSlice(line, 200)).toEqual(line);
    expect(tailSlice(line, 0)).toEqual([]);
  });

  it('colours fill ratios from green/cyan to amber to crimson', () => {
    expect(fillColor(0.05, false)).toBe(0x10b981);
    expect(fillColor(0.05, true)).toBe(0x0ea5e9);
    expect(fillColor(0.55, true)).toBe(0xf59e0b);
    expect(fillColor(0.85, true)).toBe(0xef4444);
  });

  it('formats beacon summaries for resting main, switching turn and amber stages', () => {
    expect(beaconSummary(sampleCtrl())).toMatchObject({ title: 'MAIN · REST', subtitle: 'SMART · T 82%', fillPeak: 82 });
    expect(beaconSummary(sampleCtrl({ phaseRole: 'turn', estimatedSwitchIn: 3.4 }))).toMatchObject({ title: 'TURN · → 4s' });
    expect(beaconSummary(sampleCtrl({ stage: 'amber', estimatedSwitchIn: 1.6 }))).toMatchObject({ title: 'AMB 2s', accent: '#f59e0b' });
  });

  it('depth-tests beacon sprites so foreground buildings occlude them', () => {
    const layer = new SmartSignalLayer();
    layer.update([sampleCtrl()]);
    const sprites: THREE.Sprite[] = [];
    layer.group.traverse((obj) => {
      if (obj instanceof THREE.Sprite) sprites.push(obj);
    });
    expect(sprites).toHaveLength(1);
    expect(sprites[0]!.material.depthTest).toBe(true);
    expect(sprites[0]!.material.depthWrite).toBe(false);
    layer.dispose();
  });
});
