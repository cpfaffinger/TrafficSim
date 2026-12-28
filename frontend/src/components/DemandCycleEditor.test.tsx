// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultDemandCycle } from '../lib/demandCycle';
import { DemandCycleEditor } from './DemandCycleEditor';

afterEach(cleanup);

describe('DemandCycleEditor', () => {
  it('enables the 24h cycle and edits block percentage and splits live', () => {
    const onDemandScale = vi.fn();
    const onCycle = vi.fn();

    const { rerender } = render(
      <DemandCycleEditor
        demandScale={100}
        cycle={defaultDemandCycle()}
        timeOfDay={7 * 3600}
        effectiveFactor={0.8}
        onDemandScale={onDemandScale}
        onCycle={onCycle}
      />,
    );

    expect(screen.getByText('80%')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dynamic 24h demand cycle'));
    expect(onCycle).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));

    const enabled = { ...defaultDemandCycle(), enabled: true };
    rerender(
      <DemandCycleEditor
        demandScale={100}
        cycle={enabled}
        timeOfDay={7 * 3600}
        effectiveFactor={0.8}
        onDemandScale={onDemandScale}
        onCycle={onCycle}
      />,
    );

    // Edit 00:00–06:00 block from 10% to 25%.
    fireEvent.change(screen.getByLabelText('Demand percent 00:00 to 06:00'), { target: { value: '25' } });
    const updated = onCycle.mock.calls.at(-1)![0];
    expect(updated.blocks[0].percent).toBe(25);

    // Split first block into two 3h halves.
    fireEvent.click(screen.getByLabelText('Split block 1'));
    const split = onCycle.mock.calls.at(-1)![0];
    expect(split.blocks.length).toBe(enabled.blocks.length + 1);
    expect(split.blocks[0]).toEqual({ startHour: 0, endHour: 3, percent: 10 });
    expect(split.blocks[1]).toEqual({ startHour: 3, endHour: 6, percent: 10 });
  });
});
