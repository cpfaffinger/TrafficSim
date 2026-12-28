// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DriverHud } from './DriverHud';
import { VEHICLE_FLAGS } from '../sim/networkProtocol';

afterEach(cleanup);

describe('DriverHud', () => {
  it('renders artificial horizon, speed, speed limit, grade, status pills and exit action', () => {
    const onToggleRoute = vi.fn();
    const onExit = vi.fn();
    render(
      <DriverHud
        telemetry={{
          vehicleId: 42,
          speedKmh: 73.4,
          headingDeg: 92,
          cardinal: 'E',
          pitchDeg: 2.5,
          rollDeg: -4.2,
          gradePercent: 4.4,
          flags: VEHICLE_FLAGS.braking | VEHICLE_FLAGS.changingLane,
          vehicleClass: 'car',
        }}
        speedLimitKmh={80}
        roadName="B3"
        vehicleLabel="car"
        routeVisible={false}
        onToggleRoute={onToggleRoute}
        onExit={onExit}
      />,
    );
    expect(screen.getByText('73')).toBeTruthy();
    expect(screen.getByLabelText('Speed limit 80 km/h')).toBeTruthy();
    expect(screen.getByText('+4.4%')).toBeTruthy();
    expect(screen.getByText('BRAKE')).toBeTruthy();
    expect(screen.getByText('LANE CHG')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Artificial horizon/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show route' }));
    expect(onToggleRoute).toHaveBeenCalledOnce();
    expect(onExit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Exit driver view/i }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
