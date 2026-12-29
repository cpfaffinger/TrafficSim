import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NETWORK_SNAPSHOT_STRIDE } from '../sim/networkProtocol';
import { SimulationLayer } from './SimulationLayer';
import { VEHICLE_VARIANTS } from './vehicleCatalogue';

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

  it('distributes vehicles across loaded 3D model variants and picks accurately across meshes', () => {
    const layer = new SimulationLayer();
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const sharedMat = new THREE.MeshLambertMaterial();
    layer.setVehicleVariants(VEHICLE_VARIANTS.map(() => ({ geometry: sharedGeo, material: sharedMat })));

    layer.updateVehicles(
      snapshot([
        [0, 0, 0, 0, 12, 4.5, 0, 0, 101], // car
        [30, 0, 0, 0, 10, 5.5, 1, 0, 202], // van
        [60, 0, 0, 0, 15, 12.0, 2, 0, 303], // truck
        [90, 0, 0, 0, 9, 12.0, 3, 0, 404], // bus
        [120, 0, 0, 0, 18, 2.2, 4, 0, 505], // motorcycle
      ]),
    );

    expect(layer.vehicleAt(rayDown(0, 0))).toBe(101);
    expect(layer.vehicleAt(rayDown(30, 0))).toBe(202);
    expect(layer.vehicleAt(rayDown(60, 0))).toBe(303);
    expect(layer.vehicleAt(rayDown(90, 0))).toBe(404);
    expect(layer.vehicleAt(rayDown(120, 0))).toBe(505);

    // Toggling vehicle textures swaps bucket materials cleanly while preserving picking.
    layer.vehicleTextures = false;
    expect(layer.vehicleAt(rayDown(0, 0))).toBe(101);
    layer.vehicleTextures = true;
    expect(layer.vehicleAt(rayDown(0, 0))).toBe(101);

    // Toggling off 3D models seamlessly falls back to boxes without breaking picking.
    layer.use3dModels = false;
    expect(layer.vehicleAt(rayDown(60, 0))).toBe(303);
    layer.dispose();
    sharedGeo.dispose();
    sharedMat.dispose();
  });
});
