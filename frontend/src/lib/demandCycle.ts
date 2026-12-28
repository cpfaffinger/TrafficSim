import type { TimeCurve } from '../demand/curves';

/** One contiguous time window inside a 24-hour dynamic demand cycle. */
export interface DemandCycleBlock {
  /** Start hour of day in [0, 24), in 0.5 h steps (e.g. 0, 6, 6.5, 8). */
  startHour: number;
  /** End hour of day in (0, 24], strictly greater than `startHour`. */
  endHour: number;
  /** Demand percentage for this time window (0–500%, where 100% = full base road capacity). */
  percent: number;
}

/** Dynamic 24-hour demand schedule that automatically adapts over simulated time of day. */
export interface DemandCycle {
  enabled: boolean;
  blocks: DemandCycleBlock[];
}

export type DemandCyclePresetId = 'fullDay' | 'morningRush' | 'stressWave' | 'flat';

export interface DemandCyclePreset {
  id: DemandCyclePresetId;
  label: string;
  blocks: readonly DemandCycleBlock[];
}

export const DEMAND_CYCLE_PRESETS: readonly DemandCyclePreset[] = [
  {
    id: 'fullDay',
    label: 'Full day (24h commuter)',
    blocks: [
      { startHour: 0, endHour: 6, percent: 10 },
      { startHour: 6, endHour: 8, percent: 80 },
      { startHour: 8, endHour: 10, percent: 20 },
      { startHour: 10, endHour: 15, percent: 45 },
      { startHour: 15, endHour: 18, percent: 90 },
      { startHour: 18, endHour: 21, percent: 40 },
      { startHour: 21, endHour: 24, percent: 15 },
    ],
  },
  {
    id: 'morningRush',
    label: 'Morning rush',
    blocks: [
      { startHour: 0, endHour: 6, percent: 10 },
      { startHour: 6, endHour: 9, percent: 100 },
      { startHour: 9, endHour: 16, percent: 35 },
      { startHour: 16, endHour: 19, percent: 60 },
      { startHour: 19, endHour: 24, percent: 15 },
    ],
  },
  {
    id: 'stressWave',
    label: 'Peak stress wave',
    blocks: [
      { startHour: 0, endHour: 6, percent: 15 },
      { startHour: 6, endHour: 9, percent: 140 },
      { startHour: 9, endHour: 15, percent: 40 },
      { startHour: 15, endHour: 19, percent: 160 },
      { startHour: 19, endHour: 24, percent: 20 },
    ],
  },
  {
    id: 'flat',
    label: 'Constant 100%',
    blocks: [{ startHour: 0, endHour: 24, percent: 100 }],
  },
];

/** 30-minute resolution (48 slots per 24 h) so both whole hours and half-hours are exact. */
export const DEMAND_SLOT_SECONDS = 1800;
export const DEMAND_SLOT_COUNT = 48;
const MIN_BLOCK_HOURS = 0.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const snapHalfHour = (h: number) => Math.round(clamp(h, 0, 24) * 2) / 2;

export function presetBlocks(id: DemandCyclePresetId): DemandCycleBlock[] {
  const preset = DEMAND_CYCLE_PRESETS.find((p) => p.id === id) ?? DEMAND_CYCLE_PRESETS[0]!;
  return preset.blocks.map((b) => ({ ...b }));
}

export function defaultDemandCycle(): DemandCycle {
  return {
    enabled: false,
    blocks: presetBlocks('fullDay'),
  };
}

/** Formats an hour value (`6.5` -> `"06:30"`, `24` -> `"24:00"`). */
export function formatHour(hour: number): string {
  const clamped = clamp(hour, 0, 24);
  const whole = Math.floor(clamped);
  const mins = Math.round((clamped - whole) * 60);
  if (mins === 60) return `${String(whole + 1).padStart(2, '0')}:00`;
  return `${String(whole).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/** Formats seconds since midnight (`25200` -> `"07:00"`). */
export function formatClockHHMM(seconds: number): string {
  const wrapped = ((seconds % 86_400) + 86_400) % 86_400;
  const h = Math.floor(wrapped / 3600);
  const m = Math.floor((wrapped % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Parses `"HH:MM"` into seconds since midnight in `[0, 86400)`, or null if invalid. */
export function parseClockHHMM(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 3600 + m * 60;
}

/** Converts an enabled `DemandCycle` into a sim-core 24h `TimeCurve`, or `null` when disabled. */
export function cycleToTimeProfile(cycle: DemandCycle | undefined | null): TimeCurve | null {
  if (!cycle || !cycle.enabled || cycle.blocks.length === 0) return null;
  const factors = new Array<number>(DEMAND_SLOT_COUNT).fill(0);
  for (let i = 0; i < DEMAND_SLOT_COUNT; i++) {
    const midHour = (i + 0.5) * 0.5;
    const hit = cycle.blocks.find((b) => midHour >= b.startHour && midHour < b.endHour);
    if (hit) {
      factors[i] = Math.round(clamp(hit.percent, 0, 500) * 100) / 10_000;
    }
  }
  return { interval: DEMAND_SLOT_SECONDS, factors };
}

/** Finds the active block at `timeOfDaySeconds` (wraps every 24 h). */
export function cycleBlockAt(
  blocks: readonly DemandCycleBlock[],
  timeOfDaySeconds: number,
): { index: number; block: DemandCycleBlock } | null {
  if (blocks.length === 0) return null;
  const wrapped = ((timeOfDaySeconds % 86_400) + 86_400) % 86_400;
  const hour = wrapped / 3600;
  const index = blocks.findIndex((b) => hour >= b.startHour && hour < b.endHour);
  if (index >= 0) return { index, block: blocks[index]! };
  return { index: blocks.length - 1, block: blocks[blocks.length - 1]! };
}

/** 24 hourly average percentages for rendering the 24-hour timeline bar chart. */
export function hourlyPercentages(blocks: readonly DemandCycleBlock[]): number[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const a = cycleBlockAt(blocks, (hour + 0.25) * 3600)?.block.percent ?? 0;
    const b = cycleBlockAt(blocks, (hour + 0.75) * 3600)?.block.percent ?? 0;
    return Math.round(((a + b) / 2) * 10) / 10;
  });
}

/** Updates one block's demand percentage (clamped to `[0, 500]`). */
export function setBlockPercent(blocks: readonly DemandCycleBlock[], index: number, percent: number): DemandCycleBlock[] {
  const clamped = Math.round(clamp(percent, 0, 500));
  return blocks.map((b, i) => (i === index ? { ...b, percent: clamped } : b));
}

/** Updates the demand percentage of the block covering `hour` (e.g. clicking a bar on the 24h chart). */
export function setHourPercent(blocks: readonly DemandCycleBlock[], hour: number, percent: number): DemandCycleBlock[] {
  const hit = cycleBlockAt(blocks, (clamp(hour, 0, 23.99) + 0.25) * 3600);
  if (!hit) return [...blocks];
  return setBlockPercent(blocks, hit.index, percent);
}

/**
 * Moves a block's start or end boundary while keeping neighbouring blocks contiguous and at least
 * 30 minutes wide.
 */
export function updateBlockBoundary(
  blocks: readonly DemandCycleBlock[],
  index: number,
  edge: 'startHour' | 'endHour',
  rawHour: number,
): DemandCycleBlock[] {
  const current = blocks[index];
  if (!current) return [...blocks];
  const next = blocks.map((b) => ({ ...b }));
  const snapped = snapHalfHour(rawHour);

  if (edge === 'startHour') {
    if (index === 0) return next;
    const prev = next[index - 1]!;
    const min = prev.startHour + MIN_BLOCK_HOURS;
    const max = current.endHour - MIN_BLOCK_HOURS;
    const clamped = clamp(snapped, min, max);
    prev.endHour = clamped;
    next[index]!.startHour = clamped;
  } else {
    if (index === next.length - 1) return next;
    const following = next[index + 1]!;
    const min = current.startHour + MIN_BLOCK_HOURS;
    const max = following.endHour - MIN_BLOCK_HOURS;
    const clamped = clamp(snapped, min, max);
    next[index]!.endHour = clamped;
    following.startHour = clamped;
  }
  return next;
}

/** Splits a block in two contiguous halves (snapped to 0.5 h). No-op if shorter than 1 h. */
export function splitBlock(blocks: readonly DemandCycleBlock[], index: number): DemandCycleBlock[] {
  const target = blocks[index];
  if (!target || target.endHour - target.startHour < MIN_BLOCK_HOURS * 2) return [...blocks];
  const mid = snapHalfHour((target.startHour + target.endHour) / 2);
  if (mid <= target.startHour || mid >= target.endHour) return [...blocks];
  return [
    ...blocks.slice(0, index),
    { startHour: target.startHour, endHour: mid, percent: target.percent },
    { startHour: mid, endHour: target.endHour, percent: target.percent },
    ...blocks.slice(index + 1),
  ];
}

/** Removes a block and seamlessly extends its neighbour so 00:00–24:00 stays fully covered. */
export function removeBlock(blocks: readonly DemandCycleBlock[], index: number): DemandCycleBlock[] {
  if (blocks.length <= 1 || index < 0 || index >= blocks.length) return [...blocks];
  const next = blocks.map((b) => ({ ...b }));
  const removed = next.splice(index, 1)[0]!;
  if (index > 0) {
    next[index - 1]!.endHour = removed.endHour;
  } else {
    next[0]!.startHour = removed.startHour;
  }
  return next;
}
