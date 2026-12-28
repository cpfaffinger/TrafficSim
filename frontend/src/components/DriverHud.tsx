import type { DriverTelemetry } from '../lib/driverView';
import { VEHICLE_FLAGS } from '../sim/networkProtocol';

export interface DriverHudProps {
  telemetry: DriverTelemetry;
  /** Speed limit on the current road in km/h, when known. */
  speedLimitKmh?: number | null;
  /** Current road name, when known. */
  roadName?: string | null;
  /** Vehicle type label (e.g. "car", "bus"). */
  vehicleLabel?: string | null;
  routeVisible: boolean;
  onToggleRoute: () => void;
  onExit: () => void;
}

const PITCH_TICKS = [-15, -10, -5, 5, 10, 15] as const;
const BANK_TICKS = [-30, -20, -10, 0, 10, 20, 30] as const;

/**
 * First-person driver cockpit overlay with a live Artificial Horizon (pitch + cornering bank),
 * digital speedometer, speed-limit sign, compass heading, grade readout and exit control.
 */
export function DriverHud({ telemetry, speedLimitKmh = null, roadName = null, vehicleLabel = null, routeVisible, onToggleRoute, onExit }: DriverHudProps) {
  // Clamp visual attitude deflection inside the attitude sphere.
  const pitchOffset = Math.max(-28, Math.min(28, telemetry.pitchDeg * 2.4));
  const rollAngle = Math.max(-30, Math.min(30, telemetry.rollDeg));

  const braking = (telemetry.flags & VEHICLE_FLAGS.braking) !== 0;
  const yielding = (telemetry.flags & VEHICLE_FLAGS.holding) !== 0;
  const changing = (telemetry.flags & VEHICLE_FLAGS.changingLane) !== 0;
  const dwelling = (telemetry.flags & VEHICLE_FLAGS.dwelling) !== 0;

  return (
    <div className="driver-hud" role="region" aria-label="Driver view cockpit">
      <div className="driver-hud-top">
        <span className="driver-hud-title">
          Driver view · #{telemetry.vehicleId}
          {vehicleLabel ? ` (${vehicleLabel})` : ''}
          {roadName ? ` · ${roadName}` : ''}
        </span>
        <button type="button" className="driver-hud-exit" style={{ marginLeft: 'auto' }} onClick={onToggleRoute}>
          {routeVisible ? 'Hide route' : 'Show route'}
        </button>
        <button type="button" className="driver-hud-exit" onClick={onExit}>
          Exit driver view (Esc)
        </button>
      </div>

      <div className="driver-hud-cluster">
        {/* Artificial Horizon (Attitude Indicator) */}
        <svg
          className="artificial-horizon"
          viewBox="-60 -60 120 120"
          role="img"
          aria-label={`Artificial horizon: pitch ${telemetry.pitchDeg.toFixed(1)} degrees, bank ${telemetry.rollDeg.toFixed(1)} degrees`}
        >
          <defs>
            <clipPath id="ah-clip">
              <circle cx="0" cy="0" r="52" />
            </clipPath>
            <linearGradient id="ah-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#1d6fa5" />
              <stop offset="100%" stopColor="#5db5e8" />
            </linearGradient>
            <linearGradient id="ah-ground" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7a5738" />
              <stop offset="100%" stopColor="#3e2c1d" />
            </linearGradient>
          </defs>

          <g clipPath="url(#ah-clip)">
            {/* Sky & ground rotate with roll and shift with road pitch */}
            <g transform={`rotate(${(-rollAngle).toFixed(2)}) translate(0 ${pitchOffset.toFixed(2)})`}>
              <rect x="-120" y="-120" width="240" height="120" fill="url(#ah-sky)" />
              <rect x="-120" y="0" width="240" height="120" fill="url(#ah-ground)" />
              <line x1="-120" y1="0" x2="120" y2="0" stroke="#ffffff" strokeWidth="1.8" />
              {PITCH_TICKS.map((deg) => {
                const y = -deg * 2.4;
                const half = deg % 10 === 0 ? 15 : 8;
                return (
                  <g key={deg}>
                    <line x1={-half} y1={y} x2={half} y2={y} stroke="rgba(255,255,255,0.85)" strokeWidth="1.1" />
                    {deg % 10 === 0 && (
                      <text x={half + 3} y={y + 3} fill="rgba(255,255,255,0.85)" fontSize="7" fontFamily="monospace">
                        {Math.abs(deg)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>

            {/* Top bank scale arc */}
            <g className="ah-bank-scale">
              {BANK_TICKS.map((deg) => (
                <line
                  key={deg}
                  x1="0"
                  y1="-52"
                  x2="0"
                  y2={deg === 0 ? '-45' : '-47'}
                  stroke="#ffffff"
                  strokeWidth={deg === 0 ? '1.8' : '1'}
                  transform={`rotate(${deg})`}
                />
              ))}
              <polygon points="0,-45 -3.5,-39 3.5,-39" fill="#f59e0b" transform={`rotate(${(-rollAngle).toFixed(2)})`} />
            </g>

            {/* Fixed vehicle nose reticle */}
            <g stroke="#f59e0b" strokeWidth="2.4" fill="none" strokeLinecap="round">
              <line x1="-22" y1="0" x2="-7" y2="0" />
              <line x1="7" y1="0" x2="22" y2="0" />
              <polyline points="-7,0 0,5 7,0" />
              <circle cx="0" cy="0" r="1.6" fill="#f59e0b" stroke="none" />
            </g>
          </g>

          {/* Outer bezel */}
          <circle cx="0" cy="0" r="53" fill="none" stroke="#334155" strokeWidth="3.5" />
          <circle cx="0" cy="0" r="51.5" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="0.8" />
        </svg>

        {/* Speedometer, speed limit & road attitude telemetry */}
        <div className="driver-gauges">
          <div className="driver-speed-row">
            <div className="driver-speed">
              <strong>{Math.round(telemetry.speedKmh)}</strong>
              <span>km/h</span>
            </div>
            {speedLimitKmh !== null && speedLimitKmh > 0 && (
              <div className="driver-limit" aria-label={`Speed limit ${Math.round(speedLimitKmh)} km/h`}>
                {Math.round(speedLimitKmh)}
              </div>
            )}
          </div>
          <div className="driver-telemetry-row">
            <span>
              HDG <strong>{String(Math.round(telemetry.headingDeg) % 360).padStart(3, '0')}°</strong> {telemetry.cardinal}
            </span>
            <span>
              GRADE <strong>{telemetry.gradePercent >= 0 ? '+' : ''}{telemetry.gradePercent.toFixed(1)}%</strong>
            </span>
          </div>
          <div className="driver-status-row">
            {braking && <span className="driver-pill pill-brake">BRAKE</span>}
            {yielding && <span className="driver-pill pill-yield">YIELD / STOP</span>}
            {changing && <span className="driver-pill pill-lane">LANE CHG</span>}
            {dwelling && <span className="driver-pill pill-bus">STOP</span>}
            {!braking && !yielding && !changing && !dwelling && <span className="driver-pill pill-ok">CRUISE</span>}
          </div>
          <p className="driver-hint">Drag to look around · Double-click to centre</p>
        </div>
      </div>
    </div>
  );
}
