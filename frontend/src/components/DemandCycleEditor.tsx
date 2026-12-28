import { useRef } from 'react';
import {
  cycleBlockAt,
  DEMAND_CYCLE_PRESETS,
  formatClockHHMM,
  formatHour,
  hourlyPercentages,
  presetBlocks,
  removeBlock,
  setBlockPercent,
  setHourPercent,
  splitBlock,
  updateBlockBoundary,
  type DemandCycle,
  type DemandCyclePresetId,
} from '../lib/demandCycle';

export interface DemandCycleEditorProps {
  demandScale: number;
  cycle: DemandCycle;
  timeOfDay: number | null;
  effectiveFactor: number | null;
  onDemandScale: (scale: number) => void;
  onCycle: (cycle: DemandCycle) => void;
}

const CHART_W = 240;
const CHART_H = 88;
const PAD_TOP = 10;
const PAD_BOTTOM = 16;
const PLOT_H = CHART_H - PAD_TOP - PAD_BOTTOM;

const HALF_HOURS = Array.from({ length: 49 }, (_, i) => i * 0.5);

function barColor(pct: number): string {
  if (pct <= 0) return 'var(--border)';
  if (pct <= 30) return '#0ea5e9';
  if (pct <= 85) return '#0d9488';
  if (pct <= 115) return '#f59e0b';
  return '#dc2626';
}

/**
 * Live demand multiplier and interactive 24-hour dynamic demand cycle editor.
 * Every control adjusts the running simulation live without resetting vehicles or time.
 */
export function DemandCycleEditor({
  demandScale,
  cycle,
  timeOfDay,
  effectiveFactor,
  onDemandScale,
  onCycle,
}: DemandCycleEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);

  const hourly = hourlyPercentages(cycle.blocks);
  const yMax = Math.max(100, Math.ceil(Math.max(...hourly, 100) / 50) * 50);
  const activeHit = timeOfDay !== null ? cycleBlockAt(cycle.blocks, timeOfDay) : null;
  const clockX = timeOfDay !== null ? ((((timeOfDay % 86_400) + 86_400) % 86_400) / 86_400) * CHART_W : null;

  const effectivePercent =
    effectiveFactor !== null
      ? Math.round(effectiveFactor * 100)
      : cycle.enabled && activeHit
        ? Math.round((demandScale * activeHit.block.percent) / 100)
        : Math.round(demandScale);

  const applyChartPointer = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
    const hour = Math.floor(nx * 24);
    const py = ((clientY - rect.top) / rect.height) * CHART_H;
    const ratio = Math.max(0, Math.min(1, (PAD_TOP + PLOT_H - py) / PLOT_H));
    const pct = Math.round((ratio * yMax) / 5) * 5;
    onCycle({ ...cycle, enabled: true, blocks: setHourPercent(cycle.blocks, hour, pct) });
  };

  return (
    <div className="demand-cycle-box">
      <div className="demand-cycle-head">
        <h2>Live demand</h2>
        <span className="live-badge">Live · no reset</span>
      </div>

      <div className="demand-live-summary">
        <span>
          Effective load: <strong>{effectivePercent}%</strong>
        </span>
        {timeOfDay !== null && (
          <span>
            Clock: <strong>{formatClockHHMM(timeOfDay)}</strong>
          </span>
        )}
      </div>

      <div className="sim-settings">
        <label className="demand-scale-label">
          <span>Demand level (%)</span>
          <input
            type="number"
            min={0}
            max={500}
            step={10}
            value={demandScale}
            onChange={(e) => onDemandScale(Number(e.target.value))}
          />
        </label>
        <input
          type="range"
          className="demand-scale-slider"
          aria-label="Demand level slider"
          min={0}
          max={300}
          step={5}
          value={Math.min(300, Math.max(0, demandScale))}
          onChange={(e) => onDemandScale(Number(e.target.value))}
        />
      </div>

      <label className="demand-cycle-toggle">
        <input
          type="checkbox"
          checked={cycle.enabled}
          onChange={(e) => onCycle({ ...cycle, enabled: e.target.checked })}
        />
        <span>Dynamic 24h demand cycle</span>
      </label>

      {cycle.enabled && (
        <div className="demand-cycle-body">
          <div className="demand-cycle-presets">
            <label>
              <span>Preset</span>
              <select
                aria-label="Demand cycle preset"
                value=""
                onChange={(e) => {
                  const id = e.target.value as DemandCyclePresetId;
                  if (!id) return;
                  onCycle({ enabled: true, blocks: presetBlocks(id) });
                }}
              >
                <option value="" disabled>
                  Load preset…
                </option>
                {DEMAND_CYCLE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <svg
            ref={svgRef}
            className="demand-cycle-chart"
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            role="img"
            aria-label="24-hour demand cycle chart. Click or drag to adjust block demand."
            onPointerDown={(e) => {
              dragging.current = true;
              e.currentTarget.setPointerCapture?.(e.pointerId);
              applyChartPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!dragging.current) return;
              applyChartPointer(e.clientX, e.clientY);
            }}
            onPointerUp={() => {
              dragging.current = false;
            }}
            onPointerCancel={() => {
              dragging.current = false;
            }}
          >
            {/* Reference grid lines at 50% and 100% */}
            {[50, 100].map((mark) => {
              if (mark > yMax) return null;
              const y = PAD_TOP + PLOT_H * (1 - mark / yMax);
              return (
                <g key={mark}>
                  <line x1={0} y1={y} x2={CHART_W} y2={y} stroke="currentColor" strokeOpacity={0.14} strokeDasharray="2 2" />
                  <text x={2} y={y - 2} fontSize="7" fill="currentColor" opacity={0.55}>
                    {mark}%
                  </text>
                </g>
              );
            })}

            {/* 24 hourly bars */}
            {hourly.map((pct, h) => {
              const barH = Math.max(1.5, (pct / yMax) * PLOT_H);
              const x = h * 10 + 0.8;
              const y = PAD_TOP + PLOT_H - barH;
              const isCurrent = timeOfDay !== null && Math.floor((((timeOfDay % 86_400) + 86_400) % 86_400) / 3600) === h;
              return (
                <rect
                  key={h}
                  x={x}
                  y={y}
                  width={8.4}
                  height={barH}
                  rx={1.2}
                  fill={barColor(pct)}
                  opacity={isCurrent ? 1 : 0.78}
                  stroke={isCurrent ? '#0f172a' : 'none'}
                  strokeWidth={isCurrent ? 0.9 : 0}
                />
              );
            })}

            {/* Live simulated clock marker */}
            {clockX !== null && (
              <g>
                <line x1={clockX} y1={PAD_TOP - 4} x2={clockX} y2={PAD_TOP + PLOT_H} stroke="#ef4444" strokeWidth={1.6} />
                <polygon points={`${clockX},${PAD_TOP - 1} ${clockX - 3},${PAD_TOP - 6} ${clockX + 3},${PAD_TOP - 6}`} fill="#ef4444" />
              </g>
            )}

            {/* Hour axis ticks */}
            {[0, 6, 12, 18, 24].map((h) => (
              <text
                key={h}
                x={h === 0 ? 2 : h === 24 ? CHART_W - 2 : h * 10}
                y={CHART_H - 3}
                fontSize="8"
                textAnchor={h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}
                fill="currentColor"
                opacity={0.65}
              >
                {String(h).padStart(2, '0')}h
              </text>
            ))}
          </svg>
          <p className="muted small demand-cycle-hint">Click or drag bars to edit live. Repeats every 24 h.</p>

          <ul className="demand-block-list">
            {cycle.blocks.map((block, index) => {
              const isActive = activeHit?.index === index;
              const canSplit = block.endHour - block.startHour >= 1;
              return (
                <li key={`${block.startHour}-${block.endHour}-${index}`} className={isActive ? 'demand-block active' : 'demand-block'}>
                  <span className="demand-block-start">{formatHour(block.startHour)}</span>
                  <span className="demand-block-dash">–</span>
                  {index < cycle.blocks.length - 1 ? (
                    <select
                      aria-label={`End time of block ${index + 1}`}
                      value={block.endHour}
                      onChange={(e) =>
                        onCycle({
                          ...cycle,
                          blocks: updateBlockBoundary(cycle.blocks, index, 'endHour', Number(e.target.value)),
                        })
                      }
                    >
                      {HALF_HOURS.filter(
                        (h) => h >= block.startHour + 0.5 && h <= cycle.blocks[index + 1]!.endHour - 0.5,
                      ).map((h) => (
                        <option key={h} value={h}>
                          {formatHour(h)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="demand-block-start">{formatHour(block.endHour)}</span>
                  )}
                  <input
                    type="number"
                    className="demand-block-pct"
                    aria-label={`Demand percent ${formatHour(block.startHour)} to ${formatHour(block.endHour)}`}
                    min={0}
                    max={500}
                    step={5}
                    value={block.percent}
                    onChange={(e) =>
                      onCycle({
                        ...cycle,
                        blocks: setBlockPercent(cycle.blocks, index, Number(e.target.value)),
                      })
                    }
                  />
                  <span className="demand-block-unit">%</span>
                  <button
                    type="button"
                    className="demand-block-btn"
                    title="Split interval"
                    aria-label={`Split block ${index + 1}`}
                    disabled={!canSplit}
                    onClick={() => onCycle({ ...cycle, blocks: splitBlock(cycle.blocks, index) })}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="demand-block-btn"
                    title="Remove interval"
                    aria-label={`Remove block ${index + 1}`}
                    disabled={cycle.blocks.length <= 1}
                    onClick={() => onCycle({ ...cycle, blocks: removeBlock(cycle.blocks, index) })}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
