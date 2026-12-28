// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ShowcaseShot } from '../lib/showcaseDirector';
import { ShowcaseHud } from './ShowcaseHud';

const sampleShot: ShowcaseShot = {
  id: 3,
  kind: 'poi_orbit',
  badge: 'SMART JUNCTION',
  title: 'B37 / Austraße',
  subtitle: 'Adaptive smart traffic signals',
  durationSec: 13,
  recommendedSpeed: 2,
  showHeatmap: false,
  showSmartSignals: true,
};

describe('ShowcaseHud', () => {
  it('renders current shot metadata, progress and dispatches director actions', () => {
    const onTogglePause = vi.fn();
    const onNextShot = vi.fn();
    const onRestartCycle = vi.fn();
    const onRestartInterval = vi.fn();
    const onToggleFullscreen = vi.fn();
    const onExit = vi.fn();

    render(
      <ShowcaseHud
        shot={sampleShot}
        shotProgress={0.42}
        nextRestartInSec={185}
        restartIntervalSec={300}
        paused={false}
        simTime={125}
        vehicles={48}
        seed={2}
        isFullscreen={false}
        onTogglePause={onTogglePause}
        onNextShot={onNextShot}
        onRestartCycle={onRestartCycle}
        onRestartInterval={onRestartInterval}
        onToggleFullscreen={onToggleFullscreen}
        onExit={onExit}
      />,
    );

    expect(screen.getByText('SMART JUNCTION')).toBeTruthy();
    expect(screen.getByText('B37 / Austraße')).toBeTruthy();
    expect(screen.getByText(/48 veh/)).toBeTruthy();
    expect(screen.getByText('3:05')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next shot →' }));
    fireEvent.click(screen.getByRole('button', { name: 'New cycle' }));
    fireEvent.change(screen.getByLabelText('Auto-restart interval'), { target: { value: '600' } });
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));

    expect(onTogglePause).toHaveBeenCalledOnce();
    expect(onNextShot).toHaveBeenCalledOnce();
    expect(onRestartCycle).toHaveBeenCalledOnce();
    expect(onRestartInterval).toHaveBeenCalledWith(600);
    expect(onToggleFullscreen).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });
});
