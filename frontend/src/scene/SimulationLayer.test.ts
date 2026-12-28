import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NETWORK_SNAPSHOT_STRIDE } from '../sim/networkProtocol';
import { SimulationLayer } from './SimulationLayer';

/** Snapshot rows: x, y, z, heading, speed, length, class, flags, id. */
function snapshot(rows: number[][]): Float32Array {
  return new Float32Array(rows.flatMap((r) => r.concat(Array(NETWORK_SNAPSHOT_STRIDE - r.length).fill(0)).slice(0, NETWORK_SNAPSHOT_STRIDE)));
}

const rayDown = (east: number, north: number) => {
  const raycaster = new THREE.Raycaster();
  // Scene x = east, z = -north, y = up.
  raycaster.set(new THREE.Vector3(east, 100, -north), new THREE.Vector3(0, -1, 0));
  return raycaster;
};

describe('SimulationLayer (#125)', () => {
  it('finds the vehicle under a ray, also after vehicles moved', () => {
    const layer = new SimulationLayer();
    layer.updateVehicles(snapshot([[0, 0, 0, 0, 5, 4.5, 0, 0, 7], [50, 0, 0, 0, 5, 4.5, 0, 0, 8]]));
    expect(layer.vehicleAt(rayDown(0, 0))).toBe(7);
    expect(layer.vehicleAt(rayDown(50, 0))).toBe(8);
    expect(layer.vehicleAt(rayDown(25, 0))).toBeNull();
    // Moved far away from where the first pick saw them.
    layer.updateVehicles(snapshot([[500, 300, 0, 0, 5, 4.5, 0, 0, 7]]));
    expect(layer.vehicleAt(rayDown(500, 300))).toBe(7);
  });

  it('knows where a vehicle is (focus and follow, #130)', () => {
    const layer = new SimulationLayer();
    layer.updateVehicles(snapshot([[12, -4, 0, 0, 5, 4.5, 0, 0, 3]]));
    expect(layer.positionOf(3)).toEqual([12, -4]);
    expect(layer.positionOf(4)).toBeNull();
  });

  it('returns full pose and hides the ego vehicle without shifting other instances', () => {
    const layer = new SimulationLayer();
    layer.updateVehicles(snapshot([
      [10, 20, 3, 1.5, 12.5, 11.5, 3, 1, 7],
      [40, 0, 0, 0, 8, 4.5, 0, 0, 8],
    ]));
    expect(layer.poseOf(7)).toEqual({
      id: 7,
      x: 10,
      y: 20,
      z: 3,
      heading: 1.5,
      speed: 12.5,
      length: 11.5,
      vehicleClass: 'bus',
      flags: 1,
    });
    expect(layer.poseOf(99)).toBeNull();

    layer.hiddenId = 7;
    expect(layer.vehicleAt(rayDown(10, 20))).toBeNull();
    expect(layer.vehicleAt(rayDown(40, 0))).toBe(8);

    layer.hiddenId = null;
    expect(layer.vehicleAt(rayDown(10, 20))).toBe(7);
  });
});
