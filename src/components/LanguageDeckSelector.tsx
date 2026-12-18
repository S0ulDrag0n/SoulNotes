'use client';

import { useState } from 'react';
import type { LanguageDeck } from '@/types/vocabulary';

interface LanguageDeckSelectorProps {
  decks: LanguageDeck[];
  currentDeck: LanguageDeck | null;
  onSelect: (deck: LanguageDeck) => void;
  onCreate: (language: string, name: string) => Promise<LanguageDeck>;
}

const COMMON_LANGUAGES = [
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ar', name: 'Arabic' },
  { code: 'ru', name: 'Russian' },
];

export function LanguageDeckSelector({
  decks,
  currentDeck,
  onSelect,
  onCreate,
}: LanguageDeckSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newLanguage, setNewLanguage] = useState('es');
  const [newName, setNewName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    
    setIsCreating(true);
    setError(null);
    try {
      const deck = await onCreate(newLanguage, newName.trim());
      onSelect(deck);
      setShowCreateForm(false);
      setNewName('');
      setIsOpen(false);
    } catch (err) {
      // A rejected onCreate used to escape as an unhandled rejection with no
      // feedback and the Create button silently re-enabled (2026-12-18 scan).
      setError(`Failed to create deck: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="sn-btn sn-btn-ghost"
      >
        <span aria-hidden="true">📚</span>
        <span>{currentDeck?.name || 'Select Deck'}</span>
        <span className="text-xs sn-faint">
          ({currentDeck?.stats?.totalWords || 0} words)
        </span>
        <svg
          className={`h-4 w-4 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen && (
        <div className="sn-pop sn-scroll absolute right-0 top-full z-30 mt-2 max-h-80 w-64 overflow-y-auto rounded-2xl border border-[var(--sn-border-strong)] bg-[var(--sn-surface-solid)] p-2 shadow-[0_24px_70px_-24px_rgba(0,0,0,0.55)]">
          {!showCreateForm ? (
            <>
              <div className="max-h-48 overflow-y-auto">
                {decks.length === 0 ? (
                  <p className="px-3 py-2 text-sm sn-muted">
                    No decks yet. Create one to get started.
                  </p>
                ) : (
                  decks.map((deck) => (
                    <button
                      key={deck.id}
                      type="button"
                      onClick={() => {
                        onSelect(deck);
                        setIsOpen(false);
                      }}
                      className={`w-full rounded-xl px-3 py-2 text-left text-sm transition ${
                        currentDeck?.id === deck.id
                          ? 'bg-[var(--sn-accent-bg)] text-[var(--sn-ink)] ring-1 ring-[var(--sn-accent)]'
                          : 'text-[var(--sn-ink)] hover:bg-[var(--sn-surface-2)]'
                      }`}
                    >
                      <div className="font-medium">{deck.name}</div>
                      <div className="text-xs sn-muted">
                        {deck.language}
                      </div>
                    </button>
                  ))
                )}
              </div>
              
              <div className="mt-2 border-t border-[var(--sn-border)] pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setShowCreateForm(true);
                  }}
                  className="sn-btn sn-btn-ghost sn-btn-sm w-full"
                >
                  + New Deck
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3 p-1">
              <div>
                <label className="sn-label block">
                  Language
                </label>
                <select
                  value={newLanguage}
                  onChange={(e) => setNewLanguage(e.target.value)}
                  className="sn-input mt-1"
                >
                  {COMMON_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name}
                    </option>
                  ))}
                </select>
              </div>
              
              <div>
                <label className="sn-label block">
                  Deck Name
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Spanish Basics"
                  className="sn-input mt-1"
                />
              </div>

              {error && (
                <p role="alert" className="sn-alert sn-alert-error p-2 text-xs">
                  {error}
                </p>
              )}
              
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="sn-btn sn-btn-ghost sn-btn-sm flex-1"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCreate}
                  disabled={isCreating || !newName.trim()}
                  className="sn-btn sn-btn-primary sn-btn-sm flex-1"
                >
                  {isCreating ? 'Creating...' : 'Create'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
