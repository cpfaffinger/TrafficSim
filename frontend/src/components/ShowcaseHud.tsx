import type { ShowcaseShot } from '../lib/showcaseDirector';
import { formatClock } from './SimulationPanel';

export interface ShowcaseHudProps {
  shot: ShowcaseShot;
  /** Current shot progress ratio in `[0, 1]`. */
  shotProgress: number;
  /** Seconds remaining until the next automatic simulation restart (null when auto-restart is off). */
  nextRestartInSec: number | null;
  /** Selected auto-restart cycle interval in seconds (`0` = manual only). */
  restartIntervalSec: number;
  /** Director paused state (holds current camera view without cutting). */
  paused: boolean;
  /** Current simulation elapsed seconds. */
  simTime: number;
  /** Active vehicles currently on the network. */
  vehicles: number;
  /** Current deterministic simulation seed. */
  seed: number;
  /** Whether the browser is currently in fullscreen mode. */
  isFullscreen: boolean;
  onTogglePause: () => void;
  onNextShot: () => void;
  onRestartCycle: () => void;
  onRestartInterval: (seconds: number) => void;
  onToggleFullscreen: () => void;
  onExit: () => void;
}

const RESTART_INTERVALS: readonly { label: string; seconds: number }[] = [
  { label: '3 min', seconds: 180 },
  { label: '5 min', seconds: 300 },
  { label: '10 min', seconds: 600 },
  { label: '15 min', seconds: 900 },
  { label: 'Off', seconds: 0 },
];

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

/**
 * Minimal, translucent cinema overlay shown during autonomous Kiosk / Demo Showcase mode.
 * Sits in the bottom-left corner so it never obstructs the Driver View cockpit HUD.
 */
export function ShowcaseHud({
  shot,
  shotProgress,
  nextRestartInSec,
  restartIntervalSec,
  paused,
  simTime,
  vehicles,
  seed,
  isFullscreen,
  onTogglePause,
  onNextShot,
  onRestartCycle,
  onRestartInterval,
  onToggleFullscreen,
  onExit,
}: ShowcaseHudProps) {
  const pct = Math.max(0, Math.min(100, shotProgress * 100));

  return (
    <aside className="showcase-hud" role="region" aria-label="Kiosk showcase director">
      <div className="showcase-hud-head">
        <span className={paused ? 'showcase-live paused' : 'showcase-live'}>
          <span className="showcase-live-dot" aria-hidden="true" />
          {paused ? 'PAUSED' : 'SHOWCASE'}
        </span>
        <span className="showcase-badge">{shot.badge}</span>
        <span className="showcase-meta">
          {formatClock(simTime)} · {vehicles} veh · #{seed}
        </span>
      </div>

      <div className="showcase-hud-body">
        <strong className="showcase-title">{shot.title}</strong>
        <span className="showcase-subtitle">{shot.subtitle}</span>
      </div>

      <div className="showcase-progress" role="progressbar" aria-label="Shot progress" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="showcase-progress-fill" style={{ width: `${pct.toFixed(1)}%` }} />
      </div>

      <div className="showcase-hud-controls">
        <button type="button" onClick={onTogglePause} title="Pause or resume director (Space)">
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" onClick={onNextShot} title="Cut to next camera shot (→)">
          Next shot →
        </button>
        <button type="button" onClick={onRestartCycle} title="Start a fresh traffic cycle immediately">
          New cycle
        </button>
        <label className="showcase-cycle-select" title="Automatic endless restart interval">
          <span>Loop</span>
          <select
            aria-label="Auto-restart interval"
            value={restartIntervalSec}
            onChange={(e) => onRestartInterval(Number(e.target.value))}
          >
            {RESTART_INTERVALS.map((opt) => (
              <option key={opt.seconds} value={opt.seconds}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={onToggleFullscreen} title="Toggle fullscreen (F)">
          {isFullscreen ? 'Window' : 'Fullscreen'}
        </button>
        <button type="button" className="showcase-exit" onClick={onExit} title="Exit showcase mode (Esc)">
          Exit
        </button>
      </div>

      {nextRestartInSec !== null && (
        <div className="showcase-footer">
          Auto-restart in <strong>{formatCountdown(nextRestartInSec)}</strong> · Space pause · → next · Esc exit
        </div>
      )}
    </aside>
  );
}
