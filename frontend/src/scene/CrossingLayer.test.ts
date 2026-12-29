import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PEDESTRIAN_STATES } from '../network/crossings';
import { loadGoldenFixture } from '../test/goldenFixture';
import { CrossingLayer } from './CrossingLayer';
import { PEDESTRIAN_VARIANTS } from './pedestrianCatalogue';

describe('CrossingLayer 3D pedestrians', () => {
  it('renders idle and walking 3D pedestrian variants and toggles models & textures cleanly', () => {
    const base = loadGoldenFixture();
    const pkg = {
      ...base,
      crossings: [
        {
          id: 'x0',
          osmId: null,
          kind: 'zebra' as const,
          node: null,
          signalGroup: null,
          signalMode: null,
          implicit: false,
          width: 8,
          depth: 3,
          demand: 60,
          geometry: [
            [0, -4, 0] as const,
            [0, 4, 0] as const,
          ] as readonly [readonly [number, number, number], readonly [number, number, number]],
          links: [{ link: base.links[0]!.id, position: 10, span: [0, 8] as const }],
        },
      ],
    };

    const layer = new CrossingLayer();
    layer.load(pkg);

    const idleGeo = new THREE.BoxGeometry(0.4, 1.7, 0.4);
    const walkGeo = new THREE.BoxGeometry(0.5, 1.7, 0.4);
    const texMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    layer.setPedestrianVariants(PEDESTRIAN_VARIANTS.map(() => ({ idleGeometry: idleGeo, walkGeometry: walkGeo, material: texMat })));

    // Stride-5 snapshot: [crossingIndex, progress, dir, state, slot]
    const snap = new Float32Array([
      0, 0.0, 1, PEDESTRIAN_STATES.waiting, 0,
      0, 0.5, 1, PEDESTRIAN_STATES.walking, 1,
      0, 0.7, -1, PEDESTRIAN_STATES.walking, 2,
    ]);
    layer.updatePedestrians(snap);

    const visibleInstances = () =>
      layer.pedestrians.children
        .filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.visible)
        .reduce((sum, m) => sum + m.count, 0);

    expect(visibleInstances()).toBe(3);

    // Disable textures -> swaps bucket materials to plain untextured material while keeping 3D figures.
    layer.pedestrianTextures = false;
    expect(visibleInstances()).toBe(3);
    const activeMats = layer.pedestrians.children
      .filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.visible)
      .map((m) => m.material);
    expect(activeMats.every((m) => m !== texMat)).toBe(true);

    // Re-enable textures -> restores textured material.
    layer.pedestrianTextures = true;
    const restoredMats = layer.pedestrians.children
      .filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.visible)
      .map((m) => m.material);
    expect(restoredMats.every((m) => m === texMat)).toBe(true);

    // Disable 3D models -> seamlessly falls back to classic cylinders.
    layer.use3dModels = false;
    expect(visibleInstances()).toBe(3);

    layer.dispose();
    idleGeo.dispose();
    walkGeo.dispose();
    texMat.dispose();
  });
});
