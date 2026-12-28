// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimulationSettings } from '../components/SimulationPanel';
import { defaultDemandCycle } from '../lib/demandCycle';
import type { NetworkPackage } from '../network/types';
import type { FromNetworkWorker, ToNetworkWorker } from '../sim/networkProtocol';
import { NetworkSimClient, type NetworkWorkerLike } from '../sim/networkSimClient';
import { useNetworkSimulation } from './useNetworkSimulation';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

class FakeWorker implements NetworkWorkerLike {
  sent: ToNetworkWorker[] = [];
  onmessage: ((event: MessageEvent<FromNetworkWorker>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: ToNetworkWorker): void {
    this.sent.push(message);
  }
  terminate(): void {}
}

const minimalPkg = {
  version: 1,
  bbox: [0, 0, 1, 1],
  origin: { lat: 0, lon: 0 },
  nodes: [],
  links: [],
  connectors: [],
  signals: [],
} as unknown as NetworkPackage;

describe('useNetworkSimulation live demand updates', () => {
  it('updates demandScale and 24h demandCycle live without restarting the simulation', () => {
    const workers: FakeWorker[] = [];
    vi.spyOn(NetworkSimClient, 'create').mockImplementation(() => {
      const w = new FakeWorker();
      workers.push(w);
      return new NetworkSimClient(w);
    });

    const sceneRef = { current: null };
    const initial: SimulationSettings = {
      demandScale: 100,
      demandCycle: defaultDemandCycle(),
      startTimeOfDay: 0,
      truckShare: 0.1,
      seed: 1,
    };

    const { rerender } = renderHook(({ settings }) => useNetworkSimulation(minimalPkg, settings, sceneRef), {
      initialProps: { settings: initial },
    });

    expect(workers).toHaveLength(1);
    const w = workers[0]!;
    expect(w.sent.filter((m) => m.type === 'init')).toHaveLength(1);

    // Worker reports ready.
    act(() => {
      w.onmessage?.({ data: { type: 'ready', timeStep: 0.1, signalGroupIds: [], entries: [] } } as unknown as MessageEvent<FromNetworkWorker>);
    });

    // Change demandScale live -> must NOT recreate worker or send another init.
    rerender({ settings: { ...initial, demandScale: 160 } });
    expect(workers).toHaveLength(1);
    expect(w.sent.filter((m) => m.type === 'init')).toHaveLength(1);
    expect(w.sent.at(-1)).toEqual({ type: 'demandScale', scale: 1.6 });

    // Enable and customize 24h cycle live -> must NOT recreate worker or send another init.
    rerender({
      settings: {
        ...initial,
        demandScale: 160,
        demandCycle: {
          enabled: true,
          blocks: [
            { startHour: 0, endHour: 6, percent: 10 },
            { startHour: 6, endHour: 8, percent: 80 },
            { startHour: 8, endHour: 24, percent: 20 },
          ],
        },
      },
    });
    expect(workers).toHaveLength(1);
    expect(w.sent.filter((m) => m.type === 'init')).toHaveLength(1);
    const last = w.sent.at(-1)!;
    expect(last.type).toBe('demandCycle');
    if (last.type === 'demandCycle') {
      const parsed = JSON.parse(last.profileJson!);
      expect(parsed.factors[0]).toBe(0.1);
      expect(parsed.factors[12]).toBe(0.8);
    }

    // Structural change (seed) DOES restart the worker.
    rerender({ settings: { ...initial, demandScale: 160, seed: 2 } });
    expect(workers).toHaveLength(2);
  });
});
