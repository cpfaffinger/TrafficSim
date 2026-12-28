// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatLogEntry, formatSwitchCountdown, SmartSignalsPanel } from './SmartSignalsPanel';
import type { SimLogEntry, SmartSignalTelemetry } from '../sim/networkProtocol';

afterEach(cleanup);

const ctrl: SmartSignalTelemetry = {
  id: 'n0',
  nodes: ['n0', 'n9'],
  position: [0, 0, 0],
  mode: 'smart',
  phaseIndex: 0,
  phaseCount: 2,
  phaseRole: 'main',
  stage: 'green',
  elapsed: 14,
  minGreen: 10,
  effectiveMaxGreen: 55,
  estimatedSwitchIn: 4.5,
  nextPhaseIndex: 1,
  decisionReason: 'discharging_queue',
  switches: 5,
  gapOuts: 3,
  maxOuts: 2,
  skippedPhases: 2,
  phases: [],
  detectors: [
    {
      linkId: 'l50',
      laneIndex: 2,
      phaseIndex: 1,
      isTurnLane: true,
      occupied: true,
      vehiclesInZone: 3,
      queueVehicles: 3,
      queueMeters: 22,
      fillRatio: 0.78,
      maxWait: 12,
      detectorLength: 35,
    },
  ],
};

const entries: SimLogEntry[] = [
  {
    seq: 1,
    step: 150,
    time: 15.0,
    kind: 'signalSwitch',
    details: { cluster: 'n0', fromRole: 'main', toRole: 'turn', reason: 'gap_out', greenDuration: 24.5 },
  },
  {
    seq: 2,
    step: 220,
    time: 22.0,
    kind: 'spillbackAlert',
    details: { cluster: 'n0', link: 'l50', lane: 2, fillRatio: 0.82, queueVehicles: 4 },
  },
];

describe('SmartSignalsPanel', () => {
  it('formats switch countdowns and log entries cleanly', () => {
    expect(formatSwitchCountdown(ctrl)).toBe('Switch in ~4.5 s');
    expect(formatSwitchCountdown({ ...ctrl, estimatedSwitchIn: null })).toBe('Resting in green');
    expect(formatLogEntry(entries[0]!)).toContain('n0: main → turn (gap_out, 24.5s)');
    expect(formatLogEntry(entries[1]!)).toContain('spillback 82%');
  });

  it('renders junction sensors, fill levels, filters logs and wires export buttons', () => {
    const onExportWorld = vi.fn();
    const onExportLog = vi.fn();
    render(
      <SmartSignalsPanel
        signals={[ctrl]}
        log={entries}
        checksum="abcdef0123456789"
        ready={true}
        linkName={(id) => (id === 'l50' ? 'B3' : null)}
        onExportWorld={onExportWorld}
        onExportLog={onExportLog}
      />,
    );
    expect(screen.getByText(/Junction n0 \(2 nodes\)/)).toBeTruthy();
    expect(screen.getByText('78%')).toBeTruthy();
    expect(screen.getByText('B3 (l50:2)')).toBeTruthy();
    expect(screen.getByText('abcdef0123456789')).toBeTruthy();

    fireEvent.click(screen.getByText('Export full world & sim JSON'));
    fireEvent.click(screen.getByText('Export log JSON (2)'));
    expect(onExportWorld).toHaveBeenCalledTimes(1);
    expect(onExportLog).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Alerts'));
    expect(screen.getByText(/spillback 82%/)).toBeTruthy();
    expect(screen.queryByText(/gap_out/)).toBeNull();
  });
});
