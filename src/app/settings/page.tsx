'use client';

import { useState, useCallback, useEffect } from 'react';
import { getBackupService, type RestoreResult } from '@/lib/backup-service';
import { useTheme } from '@/hooks/useTheme';

interface Settings {
  language: string;
  preferredVoice: string | null;
  autoSaveTranscripts: boolean;
  notificationEnabled: boolean;
}

function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 ${
        on
          ? 'border-transparent sn-bg-grad'
          : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ${
          on ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export default function SettingsPage() {
  const { isDarkMode, toggleDarkMode } = useTheme();
  const [settings, setSettings] = useState<Settings>({
    language: 'en',
    preferredVoice: null,
    autoSaveTranscripts: true,
    notificationEnabled: true,
  });
  
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load settings from localStorage on mount
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('soulnotes_settings');
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          setSettings(prev => ({ ...prev, ...parsed }));
        } catch {
          // Ignore parse errors
        }
      }
    }
  }, []);

  const handleSettingChange = useCallback(<K extends keyof Settings>(
    key: K,
    value: Settings[K]
  ) => {
    setSettings(prev => ({ ...prev, [key]: value }));
    
    // Save to localStorage
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('soulnotes_settings');
      const current = stored ? JSON.parse(stored) : {};
      localStorage.setItem('soulnotes_settings', JSON.stringify({
        ...current,
        [key]: value,
      }));
    }
  }, []);

  const handleBackup = useCallback(async () => {
    setIsBackingUp(true);
    setError(null);
    
    try {
      const backupService = await getBackupService();
      const blob = await backupService.createBackup();
      
      // Create download link
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `soulnotes-backup-${new Date().toISOString().split('T')[0]}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create backup');
    } finally {
      setIsBackingUp(false);
    }
  }, []);

  const handleRestore = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    
    setIsRestoring(true);
    setError(null);
    setRestoreResult(null);
    
    try {
      const backupService = await getBackupService();
      const result = await backupService.restoreBackup(file);
      setRestoreResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore backup');
    } finally {
      setIsRestoring(false);
      // Reset file input
      event.target.value = '';
    }
  }, []);

  const handleExportVocabulary = useCallback(async () => {
    setIsBackingUp(true);
    setError(null);
    
    try {
      const backupService = await getBackupService();
      const csv = await backupService.exportVocabularyCSV();
      
      if (!csv) {
        setError('No vocabulary to export');
        return;
      }
      
      // Create download link
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `soulnotes-vocabulary-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export vocabulary');
    } finally {
      setIsBackingUp(false);
    }
  }, []);

  return (
    <div className="sn-page">
      <main className="sn-main sn-main-narrow">
        <div className="sn-rise mb-8">
          <p className="sn-kicker">SoulNotes · Preferences</p>
          <h1 className="sn-title-lg mt-2">Settings</h1>
        </div>
        
        {error && (
          <div role="alert" className="sn-alert sn-alert-error mb-4">
            {error}
          </div>
        )}
        
        {restoreResult && (
          <div className={`sn-alert mb-4 ${restoreResult.success ? 'sn-alert-info' : 'sn-alert-warn'}`}>
            <h3 className="mb-2 font-semibold">
              {restoreResult.success ? 'Restore Completed' : 'Restore Completed with Issues'}
            </h3>
            <ul className="space-y-1 text-sm">
              <li>Profiles restored: {restoreResult.profilesRestored}</li>
              <li>Decks restored: {restoreResult.decksRestored}</li>
              <li>Vocabulary items restored: {restoreResult.itemsRestored}</li>
              <li>Flashcards restored: {restoreResult.flashcardsRestored}</li>
              <li>User progress restored: {restoreResult.userProgressRestored ? 'Yes' : 'No'}</li>
              <li>Achievements restored: {restoreResult.achievementsRestored}</li>
              <li>Settings restored: {restoreResult.settingsRestored ? 'Yes' : 'No'}</li>
            </ul>
            {restoreResult.errors.length > 0 && (
              <div className="mt-2">
                <p className="font-medium">Errors:</p>
                <ul className="list-inside list-disc text-sm">
                  {restoreResult.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Appearance Settings */}
        <section className="sn-stagger mb-8">
          <h2 className="sn-h2 mb-3">Appearance</h2>
          <div className="sn-card sn-card-pad space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label className="font-medium text-[var(--sn-ink)]">Dark Mode</label>
                <p className="text-sm sn-muted">
                  Toggle between light and dark theme
                </p>
              </div>
              <Toggle on={isDarkMode} onClick={toggleDarkMode} label="Dark Mode" />
            </div>
          </div>
        </section>

        {/* Language Settings */}
        <section className="sn-stagger mb-8">
          <h2 className="sn-h2 mb-3">Language</h2>
          <div className="sn-card sn-card-pad space-y-4">
            <label className="sn-field text-sm font-medium text-[var(--sn-ink)]">
              Interface Language
              <select
                value={settings.language}
                onChange={(e) => handleSettingChange('language', e.target.value)}
                className="sn-input max-w-xs"
              >
                <option value="en">English</option>
                <option value="es">Spanish</option>
                <option value="fr">French</option>
                <option value="de">German</option>
                <option value="zh">Chinese</option>
                <option value="ja">Japanese</option>
                <option value="ko">Korean</option>
              </select>
            </label>
          </div>
        </section>

        {/* Data Settings */}
        <section className="sn-stagger mb-8">
          <h2 className="sn-h2 mb-3">Data Management</h2>
          <div className="sn-card sn-card-pad space-y-6">
            {/* Backup */}
            <div>
              <h3 className="sn-h3 mb-1">Backup</h3>
              <p className="mb-3 text-sm sn-muted">
                Download a complete backup of your data including profiles, vocabulary, flashcards, and progress.
              </p>
              <button
                type="button"
                onClick={handleBackup}
                disabled={isBackingUp}
                className="sn-btn sn-btn-primary"
              >
                {isBackingUp ? 'Creating Backup...' : 'Download Backup'}
              </button>
            </div>

            {/* Restore */}
            <div>
              <h3 className="sn-h3 mb-1">Restore</h3>
              <p className="mb-3 text-sm sn-muted">
                Restore your data from a previous backup. This will merge with existing data.
              </p>
              <label className="inline-block">
                <input
                  type="file"
                  accept=".zip"
                  onChange={handleRestore}
                  disabled={isRestoring}
                  className="hidden"
                />
                <span className={`sn-btn sn-btn-ghost cursor-pointer ${isRestoring ? 'pointer-events-none opacity-50' : ''}`}>
                  {isRestoring ? 'Restoring...' : 'Restore from Backup'}
                </span>
              </label>
            </div>

            {/* Export Vocabulary */}
            <div>
              <h3 className="sn-h3 mb-1">Export Vocabulary</h3>
              <p className="mb-3 text-sm sn-muted">
                Export your vocabulary as a CSV file for use in other applications.
              </p>
              <button
                type="button"
                onClick={handleExportVocabulary}
                disabled={isBackingUp}
                className="sn-btn sn-btn-ghost"
              >
                Export to CSV
              </button>
            </div>
          </div>
        </section>

        {/* Preferences */}
        <section className="sn-stagger mb-8">
          <h2 className="sn-h2 mb-3">Preferences</h2>
          <div className="sn-card sn-card-pad space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label className="font-medium text-[var(--sn-ink)]">Auto-save Transcripts</label>
                <p className="text-sm sn-muted">
                  Automatically save conversation transcripts
                </p>
              </div>
              <Toggle
                on={settings.autoSaveTranscripts}
                onClick={() => handleSettingChange('autoSaveTranscripts', !settings.autoSaveTranscripts)}
                label="Auto-save Transcripts"
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <label className="font-medium text-[var(--sn-ink)]">Notifications</label>
                <p className="text-sm sn-muted">
                  Enable desktop notifications for reminders
                </p>
              </div>
              <Toggle
                on={settings.notificationEnabled}
                onClick={() => handleSettingChange('notificationEnabled', !settings.notificationEnabled)}
                label="Notifications"
              />
            </div>
          </div>
        </section>

        {/* About */}
        <section className="sn-stagger">
          <h2 className="sn-h2 mb-3">About</h2>
          <div className="sn-card sn-card-pad">
            <p className="text-sm sn-muted">
              SoulNotes v{process.env.npm_package_version || '1.0.0'}
            </p>
            <p className="mt-2 text-sm sn-muted">
              A language learning companion for conversations and vocabulary practice.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
