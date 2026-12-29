import * as THREE from 'three';
import { BUILDING_FACADE_STYLES, BUILDING_ROOF_STYLES } from '../basemap/basemapMeshes';
import { applyBuildingOccluder } from './buildingOccluder';

export interface BuildingMaterialSet {
  readonly walls: readonly THREE.MeshLambertMaterial[];
  readonly roofs: readonly THREE.MeshLambertMaterial[];
}

let cached: BuildingMaterialSet | null = null;

/**
 * Loads and caches shared `MeshLambertMaterial`s for the CC0 ambientCG building facade and roof
 * textures. Marked `userData.shared = true` so `disposeGroup` preserves them across basemap reloads.
 */
export function getBuildingMaterials(onTextureLoad?: () => void): BuildingMaterialSet {
  if (cached) return cached;
  const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/');
  const canLoad =
    typeof window !== 'undefined' &&
    typeof Image !== 'undefined' &&
    Boolean(window.location?.origin) &&
    window.location.origin !== 'null';
  const loader = canLoad ? new THREE.TextureLoader() : null;

  const makeMat = (file: string, fallbackColor: number): THREE.MeshLambertMaterial => {
    const mat = applyBuildingOccluder(
      new THREE.MeshLambertMaterial({ color: canLoad ? 0xffffff : fallbackColor, vertexColors: true, flatShading: false }),
    );
    mat.userData.shared = true;
    if (loader) {
      const tex = loader.load(`${base}textures/buildings/${file}`, () => onTextureLoad?.());
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      mat.map = tex;
    }
    return mat;
  };

  cached = {
    walls: BUILDING_FACADE_STYLES.map((s) => makeMat(s.file, 0xe8e2d8)),
    roofs: BUILDING_ROOF_STYLES.map((s) => makeMat(s.file, 0xb8b5ae)),
  };
  return cached;
}
