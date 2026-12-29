import type { BasemapStatus } from '../scene/NetworkScene';

export interface ViewToolbarProps {
  showBasemap: boolean;
  showTunnels: boolean;
  /** Terrain toggle (#87); omitted when the network has no terrain. */
  showTerrain?: boolean;
  onShowTerrain?: (v: boolean) => void;
  /** Smart City signal sensors & switch countdown overlay toggle. */
  showSmartSignals?: boolean;
  onShowSmartSignals?: (v: boolean) => void;
  /** Toggle CC0 facade & roof textures on extruded buildings. */
  showBuildingTextures?: boolean;
  onShowBuildingTextures?: (v: boolean) => void;
  /** Toggle realistic CC0 3D vehicle models vs simple boxes. */
  showVehicleModels?: boolean;
  onShowVehicleModels?: (v: boolean) => void;
  /** Toggle CC0 paint/detail textures on 3D vehicles vs untextured shapes. */
  showVehicleTextures?: boolean;
  onShowVehicleTextures?: (v: boolean) => void;
  /** Tint vehicles by live speed/braking status instead of authentic paint. */
  showStatusColors?: boolean;
  onShowStatusColors?: (v: boolean) => void;
  /** Toggle CC0 3D pedestrian character models vs simple cylinders. */
  showPedestrianModels?: boolean;
  onShowPedestrianModels?: (v: boolean) => void;
  /** Toggle CC0 character textures on 3D pedestrians vs state-colored figures. */
  showPedestrianTextures?: boolean;
  onShowPedestrianTextures?: (v: boolean) => void;
  /** Launches autonomous Kiosk Showcase mode. */
  onShowcase?: () => void;
  basemapStatus: BasemapStatus;
  canReset: boolean;
  onShowBasemap: (v: boolean) => void;
  onShowTunnels: (v: boolean) => void;
  onReset: () => void;
}

const BASEMAP_NOTE: Partial<Record<BasemapStatus, string>> = {
  loading: 'loading basemap…',
  unavailable: 'basemap unavailable — plain ground',
};

/**
 * View options and camera help (#33, #36, #96) in the side panel, so the 3D scene itself stays free of
 * controls (#128).
 */
export function ViewToolbar(p: ViewToolbarProps) {
  const note = BASEMAP_NOTE[p.basemapStatus];
  return (
    <section className="view-options" role="toolbar" aria-label="View options">
      <h2>View</h2>
      <div className="view-options-row">
        <label>
          <input type="checkbox" checked={p.showBasemap} onChange={(e) => p.onShowBasemap(e.target.checked)} /> Basemap
        </label>
        <label>
          <input type="checkbox" checked={p.showTunnels} onChange={(e) => p.onShowTunnels(e.target.checked)} /> Tunnel overlay
        </label>
        {p.onShowTerrain && (
          <label>
            <input type="checkbox" checked={p.showTerrain ?? true} onChange={(e) => p.onShowTerrain?.(e.target.checked)} /> Terrain
          </label>
        )}
        {p.onShowSmartSignals && (
          <label>
            <input type="checkbox" checked={p.showSmartSignals ?? true} onChange={(e) => p.onShowSmartSignals?.(e.target.checked)} /> Smart sensors
          </label>
        )}
        {p.onShowBuildingTextures && (
          <label>
            <input type="checkbox" checked={p.showBuildingTextures ?? true} onChange={(e) => p.onShowBuildingTextures?.(e.target.checked)} /> Building textures
          </label>
        )}
        {p.onShowVehicleModels && (
          <label>
            <input type="checkbox" checked={p.showVehicleModels ?? true} onChange={(e) => p.onShowVehicleModels?.(e.target.checked)} /> 3D vehicles
          </label>
        )}
        {p.onShowVehicleTextures && (
          <label>
            <input
              type="checkbox"
              checked={p.showVehicleTextures ?? true}
              disabled={p.showVehicleModels === false}
              onChange={(e) => p.onShowVehicleTextures?.(e.target.checked)}
            />{' '}
            Vehicle textures
          </label>
        )}
        {p.onShowStatusColors && (
          <label>
            <input type="checkbox" checked={p.showStatusColors ?? false} onChange={(e) => p.onShowStatusColors?.(e.target.checked)} /> Speed colors
          </label>
        )}
        {p.onShowPedestrianModels && (
          <label>
            <input type="checkbox" checked={p.showPedestrianModels ?? true} onChange={(e) => p.onShowPedestrianModels?.(e.target.checked)} /> 3D pedestrians
          </label>
        )}
        {p.onShowPedestrianTextures && (
          <label>
            <input
              type="checkbox"
              checked={p.showPedestrianTextures ?? true}
              disabled={p.showPedestrianModels === false}
              onChange={(e) => p.onShowPedestrianTextures?.(e.target.checked)}
            />{' '}
            Pedestrian textures
          </label>
        )}
        <button type="button" onClick={p.onReset} disabled={!p.canReset}>
          Reset view
        </button>
        {p.onShowcase && (
          <button type="button" className="showcase-trigger" onClick={p.onShowcase} disabled={!p.canReset}>
            Kiosk showcase
          </button>
        )}
      </div>
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
      <p className="muted small">Click a vehicle, lane, junction or bridge to inspect it; click the same spot again to select what lies below.</p>
      <details className="camera-help">
        <summary>Camera controls</summary>
        <ul>
          <li>Drag: pan · Right-drag or Shift+drag: rotate and tilt</li>
          <li>Wheel or pinch: zoom to cursor</li>
          <li>Keys (click the view first): WASD/arrows pan, Q/E rotate, R/F tilt, +/− zoom</li>
        </ul>
      </details>
    </section>
  );
}
