import { describe, expect, it } from 'vitest';
import {
  cycleBlockAt,
  cycleToTimeProfile,
  defaultDemandCycle,
  DEMAND_SLOT_COUNT,
  DEMAND_SLOT_SECONDS,
  formatClockHHMM,
  formatHour,
  hourlyPercentages,
  parseClockHHMM,
  presetBlocks,
  removeBlock,
  setBlockPercent,
  setHourPercent,
  splitBlock,
  updateBlockBoundary,
} from './demandCycle';

describe('demandCycle', () => {
  it('converts an enabled 24h cycle into exact 30-minute sim-core factors', () => {
    const cycle = {
      enabled: true,
      blocks: [
        { startHour: 0, endHour: 6, percent: 10 },
        { startHour: 6, endHour: 8, percent: 80 },
        { startHour: 8, endHour: 10, percent: 20 },
        { startHour: 10, endHour: 24, percent: 50 },
      ],
    };
    const profile = cycleToTimeProfile(cycle);
    expect(profile).not.toBeNull();
    expect(profile!.interval).toBe(DEMAND_SLOT_SECONDS);
    expect(profile!.factors).toHaveLength(DEMAND_SLOT_COUNT);
    expect(profile!.factors[0]).toBe(0.1); // 00:00-00:30
    expect(profile!.factors[11]).toBe(0.1); // 05:30-06:00
    expect(profile!.factors[12]).toBe(0.8); // 06:00-06:30
    expect(profile!.factors[15]).toBe(0.8); // 07:30-08:00
    expect(profile!.factors[16]).toBe(0.2); // 08:00-08:30
    expect(profile!.factors[20]).toBe(0.5); // 10:00-10:30
    expect(profile!.factors[47]).toBe(0.5); // 23:30-24:00

    expect(cycleToTimeProfile({ ...cycle, enabled: false })).toBeNull();
  });

  it('finds the active block at any time of day including wrapping past midnight', () => {
    const blocks = presetBlocks('fullDay');
    expect(cycleBlockAt(blocks, 3 * 3600)?.block.percent).toBe(10);
    expect(cycleBlockAt(blocks, 7 * 3600)?.block.percent).toBe(80);
    expect(cycleBlockAt(blocks, 9 * 3600)?.block.percent).toBe(20);
    expect(cycleBlockAt(blocks, 24 * 3600 + 7 * 3600)?.block.percent).toBe(80);
    expect(hourlyPercentages(blocks)[7]).toBe(80);
  });

  it('splits, edits boundaries, adjusts percentages, and removes blocks contiguously', () => {
    let blocks = presetBlocks('flat');
    expect(blocks).toEqual([{ startHour: 0, endHour: 24, percent: 100 }]);

    blocks = splitBlock(blocks, 0);
    expect(blocks).toEqual([
      { startHour: 0, endHour: 12, percent: 100 },
      { startHour: 12, endHour: 24, percent: 100 },
    ]);

    blocks = updateBlockBoundary(blocks, 0, 'endHour', 6);
    expect(blocks).toEqual([
      { startHour: 0, endHour: 6, percent: 100 },
      { startHour: 6, endHour: 24, percent: 100 },
    ]);

    blocks = setBlockPercent(blocks, 0, 10);
    blocks = setHourPercent(blocks, 14, 75);
    expect(blocks[0]!.percent).toBe(10);
    expect(blocks[1]!.percent).toBe(75);

    blocks = removeBlock(blocks, 1);
    expect(blocks).toEqual([{ startHour: 0, endHour: 24, percent: 10 }]);
    // Never removes the last remaining block.
    expect(removeBlock(blocks, 0)).toHaveLength(1);
  });

  it('formats and parses clock values cleanly', () => {
    expect(formatHour(0)).toBe('00:00');
    expect(formatHour(6.5)).toBe('06:30');
    expect(formatHour(24)).toBe('24:00');
    expect(formatClockHHMM(7 * 3600)).toBe('07:00');
    expect(parseClockHHMM('00:00')).toBe(0);
    expect(parseClockHHMM('06:30')).toBe(23400);
    expect(parseClockHHMM('24:00')).toBeNull();
    expect(defaultDemandCycle().enabled).toBe(false);
  });
});
