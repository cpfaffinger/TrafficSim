import { describe, expect, it } from 'vitest';
import { MeshData } from '../network/meshData';
import { tunnelCut } from './tunnelCut';

describe('tunnel clearance', () => {
  it('samples the sloping roadway and distinguishes traffic on the overpass', () => {
    const floor = new MeshData();
    floor.strip([[0, 3, 0], [30, 3, -6]], [[0, -3, 0], [30, -3, -6]]);
    const cut = tunnelCut(floor)!;
    expect(cut.pitch(15, -3, 0, 0)).toBeCloseTo(Math.atan(-0.2), 2);
    expect(cut.pitch(15, -3, 0, Math.PI)).toBeCloseTo(Math.atan(0.2), 2);
    expect(cut.pitch(15, 4, 0, 0)).toBeNull();
    expect(cut.pitch(15, -3, 5, 0)).toBeNull();
    cut.texture.dispose();
  });

  it('does not allocate a texture for networks without tunnels', () => {
    expect(tunnelCut(new MeshData())).toBeNull();
  });
});
