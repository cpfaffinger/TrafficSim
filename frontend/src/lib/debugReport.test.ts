import { describe, expect, it } from 'vitest';
import { loadGoldenFixture } from '../test/goldenFixture';
import { PackageIndex } from '../network/inspect';
import { debugFileName, debugReport, debugSelection, packageExcerpt, simLogFileName, simLogReport, worldDebugFileName, worldDebugReport } from './debugReport';

const index = new PackageIndex(loadGoldenFixture());

describe('debug reports (#129)', () => {
  it('maps the selection to a debug request', () => {
    expect(debugSelection(7, { kind: 'lane', linkId: 'l1', laneIndex: 0 }, index)).toEqual({ kind: 'vehicle', id: '7', lane: -1 });
    expect(debugSelection(null, { kind: 'lane', linkId: 'l1', laneIndex: 1 }, index)).toEqual({ kind: 'lane', id: 'l1', lane: 1 });
    expect(debugSelection(null, { kind: 'link', linkId: 'l1' }, index)).toEqual({ kind: 'link', id: 'l1', lane: -1 });
    const connector = [...index.connectors.values()][0]!;
    expect(debugSelection(null, { kind: 'connector', connectorId: connector.id }, index)).toEqual({ kind: 'node', id: connector.node, lane: -1 });
    expect(debugSelection(null, null, index)).toBeNull();
  });

  it('adds context and the package excerpt', () => {
    const link = [...index.links.values()][0]!;
    const selection = { kind: 'link' as const, id: link.id, lane: -1 };
    const report = debugReport(selection, '{"kind":"link","time":12}', { build: 'abc', baselineId: 'b1', scenario: null, settings: { seed: 1 } }, index);
    expect(report.format).toBe('trafficsim-debug-v1');
    expect(report.simulation).toEqual({ kind: 'link', time: 12 });
    expect((report.package as { link: { id: string } }).link.id).toBe(link.id);
    const node = packageExcerpt({ kind: 'node', id: link.to, lane: -1 }, index) as { connectors: unknown[] };
    expect(node.connectors.length).toBeGreaterThan(0);
    expect(debugFileName({ kind: 'lane', id: 'l3', lane: 1 }, 61.4)).toBe('trafficsim-debug-lane-l3-1-t61.json');
  });

  it('builds complete world debug and simulation log reports', () => {
    const pkg = loadGoldenFixture();
    const ctx = { build: 'abc', baselineId: 'b1', scenario: null, settings: { seed: 42 } };
    const worldJson = JSON.stringify({
      kind: 'world',
      reproducibility: { seed: 42, step: 600, time: 60, stateChecksum: 'deadbeef00000001' },
      log: [{ seq: 1, step: 100, time: 10, kind: 'signalSwitch', details: { cluster: 'n0' } }],
    });
    const report = worldDebugReport(worldJson, pkg, ctx);
    expect(report.format).toBe('trafficsim-world-debug-v1');
    expect(report.reproducibility).toEqual({ seed: 42, step: 600, time: 60, stateChecksum: 'deadbeef00000001' });
    expect(report.world).toBe(pkg);
    expect(worldDebugFileName('Krems an der Donau', 42, 123.7)).toBe('trafficsim-world-debug-krems-an-der-donau-seed42-t124.json');

    const logReport = simLogReport(
      [{ seq: 1, step: 100, time: 10, kind: 'signalSwitch', details: { cluster: 'n0' } }],
      { seed: 42, stateChecksum: 'deadbeef00000001' },
      ctx,
    );
    expect(logReport.format).toBe('trafficsim-log-v1');
    expect(logReport.entryCount).toBe(1);
    expect(simLogFileName('Krems', 42, 60)).toBe('trafficsim-log-krems-seed42-t60.json');
  });
});
