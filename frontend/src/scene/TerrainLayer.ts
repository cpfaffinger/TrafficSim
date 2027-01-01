import * as THREE from 'three';
import { buildTerrainSurface, fadeNormalsAtEdge, refineFor, terrainBounds, terrainRange, type TerrainCarveSources, type TerrainSurface } from '../network/terrain';
import type { TerrainGrid } from '../network/types';
import { disposeGroup, toBufferGeometry } from './geometry';

const TERRAIN_COLOR = 0xd8d3c4;

/** Metres the terrain mesh sits below the terrain heights, so roads and the draped basemap stay on top. */
const TERRAIN_OFFSET = 1;

/**
 * Shaded height-field mesh of the package terrain (#87, ADR-0018), toggleable. One indexed mesh of at
 * most ~300 k vertices (the grid itself, or up to 3x finer for small grids so the carving under roads stays
 * narrow); rebuilt per package.
 */
export class TerrainLayer {
  readonly group = new THREE.Group();
  private range: [number, number] | null = null;
  private surface: TerrainSurface | null = null;

  /** Shows the terrain of a package (null removes it), carving vertices under road corridors. */
  load(terrain: TerrainGrid | undefined | null, carve?: TerrainCarveSources): void {
    this.clear();
    if (!terrain) return;
    const surface = buildTerrainSurface(terrain, TERRAIN_OFFSET, 257, carve, refineFor(terrain));
    const material = new THREE.MeshLambertMaterial({ color: TERRAIN_COLOR, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
    const geometry = toBufferGeometry(surface.mesh);
    const normal = geometry.getAttribute('normal');
    fadeNormalsAtEdge(geometry.getAttribute('position').array, normal.array as Float32Array, terrainBounds(terrain));
    normal.needsUpdate = true;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = -4;
    this.group.add(mesh);
    this.surface = surface;
    this.range = terrainRange(terrain);
  }

  /** Exact rendered terrain height in metres (scene y / ENU z) at `(east, north)`, or null without terrain. */
  heightAt(east: number, north: number): number | null {
    return this.surface ? this.surface.heightAt(east, north) : null;
  }

  /** Lowest terrain height in metres (scene y), or null without terrain. */
  get minHeight(): number | null {
    return this.range ? this.range[0] - TERRAIN_OFFSET : null;
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  clear(): void {
    disposeGroup(this.group);
    this.range = null;
    this.surface = null;
  }
}
