import { useMemo, useState } from 'react';
import type { SimLogEntry, SimLogKind, SmartSignalTelemetry } from '../sim/networkProtocol';

export interface SmartSignalsPanelProps {
  signals: readonly SmartSignalTelemetry[];
  log: readonly SimLogEntry[];
  checksum: string | null;
  ready: boolean;
  linkName?: (linkId: string) => string | null;
  onExportWorld?: () => void;
  onExportLog?: () => void;
}

const REASON_LABELS: Record<string, string> = {
  resting_main: 'Resting on main corridor',
  min_green: 'Holding minimum green',
  discharging_queue: 'Discharging active queue',
  extending: 'Extending for approaching platoon',
  gap_out_imminent: 'Gap-out imminent',
  gap_out: 'Gapped out (lane cleared)',
  max_out: 'Max green reached',
  spillback_priority: 'Cutting main early (turn spillback)',
  spillback_relief: 'Relieving turn-lane spillback',
  return_to_main: 'Turn cleared → returning to main',
  clearing_turn_lane: 'Clearing turn lane',
  amber_clearance: 'Amber clearance',
  all_red_clearance: 'All-red clearance',
  fixed_plan: 'Fixed-time schedule',
};

const ROLE_LABELS: Record<string, string> = {
  main: 'Main road',
  secondary: 'Side road',
  turn: 'Turn / Ramp',
};

export function formatSwitchCountdown(ctrl: SmartSignalTelemetry): string {
  if (ctrl.stage === 'amber') {
    return ctrl.estimatedSwitchIn !== null ? `Amber (${ctrl.estimatedSwitchIn.toFixed(1)} s)` : 'Amber';
  }
  if (ctrl.stage === 'allRed') {
    return ctrl.estimatedSwitchIn !== null ? `All-red (${ctrl.estimatedSwitchIn.toFixed(1)} s)` : 'All-red';
  }
  if (ctrl.estimatedSwitchIn === null) return 'Resting in green';
  return `Switch in ~${ctrl.estimatedSwitchIn.toFixed(1)} s`;
}

export function formatLogEntry(entry: SimLogEntry): string {
  const d = entry.details;
  switch (entry.kind) {
    case 'signalSwitch': {
      const fromRole = String(d.fromRole ?? d.fromPhase ?? '?');
      const toRole = String(d.toRole ?? d.toPhase ?? '?');
      const reason = String(d.reason ?? '');
      const dur = typeof d.greenDuration === 'number' ? `${d.greenDuration.toFixed(1)}s` : '';
      return `${String(d.cluster ?? '?')}: ${fromRole} → ${toRole} (${reason}${dur ? `, ${dur}` : ''})`;
    }
    case 'spillbackAlert': {
      const pct = typeof d.fillRatio === 'number' ? `${Math.round(d.fillRatio * 100)}%` : '?';
      return `${String(d.cluster ?? '?')} ${String(d.link ?? '?')}:${String(d.lane ?? 0)} spillback ${pct} (${String(d.queueVehicles ?? 0)} veh)`;
    }
    case 'forcedEntry':
      return `veh #${String(d.vehicle ?? '?')} forced entry at ${String(d.node ?? '?')} (${String(d.wait ?? 0)}s wait)`;
    case 'stuckRemoved':
      return `veh #${String(d.vehicle ?? '?')} removed stuck at ${String(d.segment ?? '?')}`;
    case 'stranded':
      return `veh #${String(d.vehicle ?? '?')} stranded at ${String(d.segment ?? '?')}`;
    case 'demandChanged': {
      const eff = typeof d.effectiveFactor === 'number' ? `${Math.round(d.effectiveFactor * 100)}%` : '?';
      if (d.kind === 'scale') {
        const sc = typeof d.scale === 'number' ? `${Math.round(d.scale * 100)}%` : '?';
        return `live demand scale → ${sc} (eff ${eff})`;
      }
      return `live 24h demand cycle ${d.active ? 'updated' : 'disabled'} (eff ${eff})`;
    }
  }
}

type LogFilter = 'all' | 'signals' | 'alerts';

const matchesFilter = (kind: SimLogKind, filter: LogFilter) =>
  filter === 'all'
    ? true
    : filter === 'signals'
      ? kind === 'signalSwitch'
      : kind === 'spillbackAlert' || kind === 'forcedEntry' || kind === 'stuckRemoved' || kind === 'stranded';

/**
 * Smart City junction telemetry dashboard, live simulation event log and full debug export controls.
 */
export function SmartSignalsPanel({
  signals,
  log,
  checksum,
  ready,
  linkName,
  onExportWorld,
  onExportLog,
}: SmartSignalsPanelProps) {
  const [filter, setFilter] = useState<LogFilter>('all');

  const recentLog = useMemo(() => {
    const filtered = log.filter((e) => matchesFilter(e.kind, filter));
    return filtered.slice(-60).reverse();
  }, [log, filter]);

  return (
    <section className="smart-panel" aria-label="Smart signals and debug">
      {(onExportWorld || onExportLog) && (
        <div className="smart-exports">
          <h2>Debug &amp; Reproducibility</h2>
          <div className="smart-export-buttons">
            {onExportWorld && (
              <button type="button" disabled={!ready} onClick={onExportWorld}>
                Export full world &amp; sim JSON
              </button>
            )}
            {onExportLog && (
              <button type="button" disabled={!ready} onClick={onExportLog}>
                Export log JSON ({log.length})
              </button>
            )}
          </div>
          {checksum && (
            <p className="muted small">
              State checksum: <code>{checksum}</code>
            </p>
          )}
        </div>
      )}

      {signals.length > 0 && (
        <details className="smart-section" open>
          <summary>
            Smart junction sensors ({signals.length})
          </summary>
          <div className="smart-cluster-list">
            {signals.map((ctrl) => {
              const sortedDetectors = [...ctrl.detectors].sort(
                (a, b) => Number(b.isTurnLane) - Number(a.isTurnLane) || b.fillRatio - a.fillRatio,
              );
              const stageClass =
                ctrl.stage === 'green' ? 'stage-green' : ctrl.stage === 'amber' ? 'stage-amber' : 'stage-red';
              return (
                <article key={ctrl.id} className="smart-card">
                  <header className="smart-card-header">
                    <strong>
                      Junction {ctrl.id}
                      {ctrl.nodes.length > 1 ? ` (${ctrl.nodes.length} nodes)` : ''}
                    </strong>
                    <span className={`smart-badge ${stageClass}`}>
                      {ROLE_LABELS[ctrl.phaseRole] ?? ctrl.phaseRole}
                    </span>
                  </header>
                  <div className="smart-card-meta">
                    <span>{formatSwitchCountdown(ctrl)}</span>
                    <span className="muted">{REASON_LABELS[ctrl.decisionReason] ?? ctrl.decisionReason}</span>
                  </div>
                  <div className="smart-card-kpis muted small">
                    <span>Mode: {ctrl.mode}</span>
                    <span>
                      Green: {ctrl.elapsed.toFixed(0)}/{ctrl.effectiveMaxGreen.toFixed(0)} s
                    </span>
                    <span>Switches: {ctrl.switches}</span>
                    {ctrl.skippedPhases > 0 && <span>Skipped empty: {ctrl.skippedPhases}</span>}
                  </div>
                  {sortedDetectors.length > 0 && (
                    <ul className="sensor-list">
                      {sortedDetectors.map((det) => {
                        const pct = Math.round(det.fillRatio * 100);
                        const name = linkName?.(det.linkId);
                        const label = name ? `${name} (${det.linkId}:${det.laneIndex})` : `${det.linkId}:${det.laneIndex}`;
                        const fillClass = pct >= 75 ? 'fill-high' : pct >= 45 ? 'fill-mid' : 'fill-low';
                        return (
                          <li key={`${det.linkId}:${det.laneIndex}`} className="sensor-row">
                            <div className="sensor-label">
                              <span
                                className={`sensor-dot ${det.occupied ? 'occupied' : ''}`}
                                title={det.occupied ? 'Vehicle on sensor loop' : 'Sensor clear'}
                              />
                              <span className="sensor-name" title={label}>
                                {label}
                              </span>
                              {det.isTurnLane && <span className="turn-tag">turn</span>}
                              <span className="sensor-pct">{pct}%</span>
                            </div>
                            <div className="sensor-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                              <div className={`sensor-fill ${fillClass}`} style={{ width: `${pct}%` }} />
                            </div>
                            <div className="sensor-sub muted small">
                              {det.queueVehicles} queued · {det.queueMeters.toFixed(0)} m · wait {det.maxWait.toFixed(0)} s
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </article>
              );
            })}
          </div>
        </details>
      )}

      <details className="smart-section">
        <summary>Simulation event log ({log.length})</summary>
        <div className="log-filters" role="group" aria-label="Filter simulation log">
          {(['all', 'signals', 'alerts'] as const).map((f) => (
            <button key={f} type="button" className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'signals' ? 'Signals' : 'Alerts'}
            </button>
          ))}
        </div>
        {recentLog.length === 0 ? (
          <p className="muted small">No events recorded yet. Play the simulation to stream logs.</p>
        ) : (
          <ol className="sim-log-list">
            {recentLog.map((entry) => (
              <li key={entry.seq} className={`log-item log-${entry.kind}`}>
                <span className="log-time">{entry.time.toFixed(1)}s</span>
                <span className="log-text">{formatLogEntry(entry)}</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </section>
  );
}
