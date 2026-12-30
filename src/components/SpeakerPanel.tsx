// Collapsible speaker-label control: opt-in switch, model status, and the
// voices heard so far (name them, or forget one).

import { useState } from 'react';
import { AudioLinesIcon, PencilIcon, TrashIcon, UsersIcon } from '@/components/icons';
import type { SpeakerIdentityStatus } from '@/lib/speaker/identity-service';
import type { StoredVoiceprint } from '@/lib/speaker/voiceprint-db';

export interface SpeakerPanelProps {
  enabled: boolean;
  status: SpeakerIdentityStatus;
  error: string | null;
  voiceprints: StoredVoiceprint[];
  speakerLabel: (id: string) => string | null;
  onToggle: (on: boolean) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

export function SpeakerPanel({
  enabled,
  status,
  error,
  voiceprints,
  speakerLabel,
  onToggle,
  onRename,
  onDelete,
}: SpeakerPanelProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const startRename = (voiceprint: StoredVoiceprint) => {
    setEditingId(voiceprint.id);
    setEditName(voiceprint.name ?? '');
    setConfirmId(null);
  };

  return (
    <div className="sn-card sn-card-pad" data-testid="speaker-panel">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <UsersIcon size={16} />
          </span>
          <div className="min-w-0">
            <h2 className="sn-h2">Speaker Labels</h2>
            <p className="sn-muted text-xs">Show which voice said each line</p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Speaker labels"
          onClick={() => onToggle(!enabled)}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 ${
            enabled
              ? 'border-transparent sn-bg-grad'
              : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ${
              enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {enabled && status === 'loading' && (
        <p role="status" className="sn-muted mt-3 text-sm">
          <span className="sn-spinner sn-spinner-sm mr-2 inline-block align-middle" aria-hidden="true" />
          Loading voice model…
        </p>
      )}

      {enabled && status === 'error' && (
        <div role="alert" className="sn-alert sn-alert-error mt-3">
          <p>{error ?? 'Speaker labels are unavailable.'}</p>
          <button type="button" onClick={() => onToggle(true)} className="sn-btn sn-btn-ghost sn-btn-sm mt-2">
            Try again
          </button>
        </div>
      )}

      {enabled && status === 'ready' && (
        <div className="mt-4">
          <p className="sn-muted text-xs">
            Each new voice becomes “Speaker A”, “Speaker B”, and so on. Name a voice and every
            line from it is labelled. A label is a best guess from how a voice sounds and can be
            wrong when two people sound alike.
          </p>
          {voiceprints.length === 0 ? (
            <p className="sn-muted mt-3 text-sm">No voices heard yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {voiceprints.map((voiceprint) => {
                const label = voiceprint.name?.trim() || speakerLabel(voiceprint.id) || 'Speaker';
                const editing = editingId === voiceprint.id;
                const confirming = confirmId === voiceprint.id;
                return (
                  <li
                    key={voiceprint.id}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] px-3 py-2"
                    data-testid={`speaker-${voiceprint.id}`}
                  >
                    <span className="sn-speaker-chip shrink-0">
                      <AudioLinesIcon size={11} />
                      {label}
                    </span>
                    {editing ? (
                      <form
                        className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          onRename(voiceprint.id, editName);
                          setEditingId(null);
                        }}
                      >
                        <input
                          type="text"
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') setEditingId(null);
                          }}
                          aria-label={`Name for ${label}`}
                          placeholder="Name this voice"
                          maxLength={60}
                          autoFocus
                          className="sn-input min-w-0 flex-1 sm:max-w-xs"
                        />
                        <button type="submit" className="sn-btn sn-btn-primary sn-btn-sm">
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="sn-btn sn-btn-ghost sn-btn-sm"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <form className="flex flex-1 flex-wrap items-center justify-end gap-2" onSubmit={(e) => e.preventDefault()}>
                        <span className="sn-muted text-xs">
                          {voiceprint.samples} {voiceprint.samples === 1 ? 'line' : 'lines'}
                        </span>
                        <button
                          type="button"
                          onClick={() => startRename(voiceprint)}
                          className="sn-btn sn-btn-ghost sn-btn-sm"
                          title={voiceprint.name ? 'Rename this voice' : 'Name this voice'}
                        >
                          <PencilIcon size={14} />
                          {voiceprint.name ? 'Rename' : 'Name'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirming) {
                              onDelete(voiceprint.id);
                              setConfirmId(null);
                              setEditingId(null);
                            } else {
                              setConfirmId(voiceprint.id);
                            }
                          }}
                          className="sn-btn sn-btn-danger sn-btn-sm"
                          title="Forget this voice"
                        >
                          <TrashIcon size={14} />
                          {confirming ? 'Confirm forget' : 'Forget'}
                        </button>
                        {confirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmId(null)}
                            className="sn-btn sn-btn-ghost sn-btn-sm"
                          >
                            Cancel
                          </button>
                        )}
                      </form>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
