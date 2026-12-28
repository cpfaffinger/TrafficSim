import type { SignalControlMode, SimStats } from '../sim/networkProtocol';

export interface SimulationSettings {
  /** Demand level in percent of the scenario / road-class profiles (#115). */
  demandScale: number;
  truckShare: number;
  seed: number;
  /** Traffic signal control strategy (`smart` adaptive sensors, `actuated`, or `fixed`). */
  signalMode?: SignalControlMode;
  /** Main-road priority bias in Smart mode (0.5–2.0). */
  priorityBias?: number;
}

export interface SimulationPanelProps {
  running: boolean;
  ready: boolean;
  speed: number;
  settings: SimulationSettings;
  stats: SimStats | null;
  time: number;
  /** Time of day in seconds, when known. */
  timeOfDay?: number | null;
  /** Name of the scenario whose demand is simulated, if any. */
  scenarioName?: string | null;
  vehicles: number;
  error: string | null;
  onPlay: () => void;
  onPause: () => void;
  onReset: () => void;
  onSpeed: (factor: number) => void;
  onSettings: (settings: SimulationSettings) => void;
}

const SPEEDS = [1, 2, 5, 10, 20];

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function Playback(props: Pick<SimulationPanelProps, 'running' | 'ready' | 'speed' | 'onPlay' | 'onPause' | 'onReset' | 'onSpeed' | 'time' | 'error'>) {
  return (
    <div className="playback">
      <div className="sim-buttons">
        {props.running ? (
          <button type="button" onClick={props.onPause} disabled={!props.ready}>
            Pause
          </button>
        ) : (
          <button type="button" onClick={props.onPlay} disabled={!props.ready}>
            Play
          </button>
        )}
        <button type="button" onClick={props.onReset}>
          Restart
        </button>
        <label>
          <span className="visually-hidden">Speed</span>
          <select value={props.speed} onChange={(e) => props.onSpeed(Number(e.target.value))}>
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
        </label>
        <strong>{formatClock(props.time)}</strong>
      </div>
      {props.error && <p className="error" role="alert">{props.error}</p>}
    </div>
  );
}

export function SimulationPanel(props: Pick<SimulationPanelProps, 'settings' | 'stats' | 'timeOfDay' | 'scenarioName' | 'vehicles' | 'onSettings'>) {
  const { settings, stats } = props;
  return (
    <section className="sim-panel" aria-label="Simulation">
      <h2>Live statistics</h2>
      <dl className="highlights">
        <div><dt>Vehicles</dt><dd>{stats?.active ?? props.vehicles}</dd></div>
        <div><dt>Mean speed</dt><dd>{stats ? (stats.meanSpeed * 3.6).toFixed(1) + ' km/h' : '–'}</dd></div>
        <div><dt>Waiting to enter</dt><dd>{stats?.waitingToEnter ?? '–'}</dd></div>
      </dl>
      <dl className="stats">
        {props.timeOfDay !== undefined && props.timeOfDay !== null && (
          <>
            <dt>Time of day</dt>
            <dd>{formatClock(props.timeOfDay % 86400)}</dd>
          </>
        )}
        {stats && (
          <>
            <dt>Spawned / arrived</dt>
            <dd>
              {stats.spawned} / {stats.arrived}
            </dd>
            <dt>Mean travel time</dt>
            <dd>{stats.meanTravelTime.toFixed(0)} s</dd>
            {stats.pedestrians && (
              <>
                <dt>Pedestrians crossed / waiting</dt>
                <dd>
                  {stats.pedestrians.served} / {stats.pedestrians.waiting}
                </dd>
                <dt>Pedestrian delay</dt>
                <dd>{stats.pedestrians.meanDelay.toFixed(0)} s</dd>
              </>
            )}
          </>
        )}
      </dl>
      <h2>Simulation settings</h2>
      <p className="muted small">Changing these values restarts the simulation.</p>
      <div className="sim-settings">
        <label>
          Demand level (%)
          <input
            type="number"
            min={0}
            max={500}
            step={10}
            value={settings.demandScale}
            onChange={(e) => props.onSettings({ ...settings, demandScale: Number(e.target.value) })}
          />
        </label>
        <label>
          Truck share (%)
          <input
            type="number"
            min={0}
            max={50}
            value={Math.round(settings.truckShare * 100)}
            onChange={(e) => props.onSettings({ ...settings, truckShare: Number(e.target.value) / 100 })}
          />
        </label>
        <label>
          Seed
          <input type="number" min={0} value={settings.seed} onChange={(e) => props.onSettings({ ...settings, seed: Number(e.target.value) })} />
        </label>
        <label>
          Signal control
          <select
            value={settings.signalMode ?? 'smart'}
            onChange={(e) => props.onSettings({ ...settings, signalMode: e.target.value as SignalControlMode })}
          >
            <option value="smart">Smart adaptive (sensors)</option>
            <option value="actuated">Vehicle-actuated</option>
            <option value="fixed">Fixed-time plan</option>
          </select>
        </label>
        {(settings.signalMode ?? 'smart') === 'smart' && (
          <label>
            Main road priority
            <input
              type="number"
              min={0.5}
              max={2.0}
              step={0.05}
              value={settings.priorityBias ?? 1.25}
              onChange={(e) => props.onSettings({ ...settings, priorityBias: Number(e.target.value) })}
            />
          </label>
        )}
      </div>
      <p className="muted sim-demand-source">
        {props.scenarioName ? `Demand: scenario “${props.scenarioName}”` : 'Demand from road-class profiles'}
      </p>
    </section>
  );
}
