import { useState } from 'react';
import type { NetworkSummary } from '../api/client';
import { bboxAreaKm2, formatKm2 } from '../lib/area';
import { ringAreaKm2 } from '../lib/polygonArea';

export interface RecentNetworksProps {
  networks: NetworkSummary[];
  disabled: boolean;
  onReimport?: (id: string) => void;
  onLoad: (id: string) => void;
  /** Renames an import (#114); omitted = no rename button. */
  onRename?: (id: string, name: string) => void;
  /** Deletes an import with its scenarios (#114); omitted = no delete button. */
  onDelete?: (id: string) => void;
  /** Confirmation prompt (window.confirm in the app). */
  confirm?: (message: string) => boolean;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 16).replace('T', ' ');
}

export function networkTitle(n: NetworkSummary): string {
  return n.name?.trim() || 'Unnamed import';
}

function RenameIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
      <path d="m15 5 4 4" />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

/** Recently imported networks (#34): load, rename and delete (#114). */
export function RecentNetworks({ networks, disabled, onLoad, onReimport, onRename, onDelete, confirm = () => true }: RecentNetworksProps) {
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  if (networks.length === 0) return null;

  const commit = () => {
    if (editing && editing.name.trim().length > 0) onRename?.(editing.id, editing.name.trim());
    setEditing(null);
  };

  return (
    <section aria-label="Recent imports">
      <h2>Recent imports</h2>
      {onReimport && (
        <p className="muted small">
          Reimport replaces the active network when ready. Earlier scenarios and runs stay with the previous version.
        </p>
      )}
      <ul className="result-list recent-list">
        {networks.map((n) => {
          const isEditing = editing?.id === n.id;
          return (
            <li key={n.id}>
              {isEditing ? (
                <form
                  className="rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    commit();
                  }}
                >
                  <input
                    aria-label="Import name"
                    placeholder="Import name"
                    value={editing.name}
                    maxLength={120}
                    autoFocus
                    onChange={(e) => setEditing({ id: n.id, name: e.target.value })}
                    onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
                  />
                  <div className="rename-actions">
                    <button type="button" className="rename-cancel" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                    <button type="submit" className="primary rename-save">
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="recent-details">
                    <button type="button" className="recent-load" onClick={() => onLoad(n.id)} disabled={disabled}>
                      <span className="result-label">{networkTitle(n)}</span>
                      <span className="result-category">
                        {formatKm2(n.polygon ? ringAreaKm2(n.polygon) : bboxAreaKm2(n.bbox))} km²{n.polygon ? ' (custom shape)' : ''} · {n.stats.links} links ·{' '}
                        {n.stats.signals} signals · {formatDate(n.createdAt)} UTC
                      </span>
                    </button>
                    {onReimport && (
                      <div className="recent-version">
                        <span className={n.needsReimport ? 'engine-changed' : undefined} title={`Imported: ${n.importVersion ?? 'unknown'} · Current: ${n.currentImportVersion ?? 'unknown'}`}>
                          {n.needsReimport ? 'Reimport available' : `Engine ${n.importVersion?.slice(0, 8) ?? 'unknown'}`}
                        </span>
                        <button type="button" disabled={disabled} aria-label={`Reimport ${networkTitle(n)}`}
                          title="Replace this import using the same area and road selection."
                          onClick={() => onReimport(n.id)}>Reimport</button>
                      </div>
                    )}
                    {n.previousId && (
                      <div className="recent-version">
                        <button type="button" disabled={disabled} onClick={() => onLoad(n.previousId!)}>Previous version</button>
                      </div>
                    )}
                  </div>
                  {(onRename || onDelete) && (
                    <span className="recent-actions">
                      {onRename && (
                        <button
                          type="button"
                          className="recent-action-btn"
                          aria-label={`Rename ${networkTitle(n)}`}
                          title="Rename"
                          disabled={disabled}
                          onClick={() => setEditing({ id: n.id, name: n.name ?? '' })}
                        >
                          <RenameIcon />
                        </button>
                      )}
                      {onDelete && (
                        <button
                          type="button"
                          className="recent-action-btn recent-delete-btn"
                          aria-label={`Delete ${networkTitle(n)}`}
                          title="Delete"
                          disabled={disabled}
                          onClick={() => {
                            if (confirm(`Delete "${networkTitle(n)}" with all its scenarios and runs? This cannot be undone.`)) onDelete(n.id);
                          }}
                        >
                          <DeleteIcon />
                        </button>
                      )}
                    </span>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
