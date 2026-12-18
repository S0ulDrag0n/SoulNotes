// Status bar component showing current state
// Refactored to use Zustand stores

import { useTranscribeState } from '@/stores/transcribeStore';
import { MoonIcon, SunIcon } from './icons';

interface StatusBarProps {
  isDesktop: boolean;
  isRealtime: boolean;
  isTranscribing: boolean;
  isProcessing: boolean;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
}

export function StatusBar({
  isDesktop,
  isRealtime,
  isTranscribing,
  isProcessing,
  isDarkMode,
  onToggleDarkMode,
}: StatusBarProps) {
  // Get recording state from store
  const { isRecording } = useTranscribeState();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onToggleDarkMode}
        className="sn-chip cursor-pointer transition hover:border-[var(--sn-border-strong)] hover:text-[var(--sn-ink)]"
      >
        {isDarkMode ? <SunIcon size={13} /> : <MoonIcon size={13} />}
        {isDarkMode ? 'Light Mode' : 'Dark Mode'}
      </button>
      {isDesktop && (
        <span className="sn-chip sn-chip-accent">
          Desktop Mode
        </span>
      )}
      {/* Mode pill: only meaningful while a capture is active. Shown idle,
          it read "Fallback" on every fresh page load (2026-12-18 scan). */}
      {(isRealtime || isTranscribing || isRecording) && (
        <span className={`sn-chip ${isRealtime ? 'sn-chip-ok' : 'sn-chip-warn'}`}>
          {isRealtime ? 'Realtime' : 'Batch fallback'}
        </span>
      )}
      <span className={`sn-chip ${isRecording ? 'sn-chip-danger' : ''}`}>
        {isRecording ? 'Recording' : 'Idle'}
      </span>
      <span className={`sn-chip ${isTranscribing || isProcessing ? 'sn-chip-accent' : ''}`}>
        {/* isProcessing includes isTranscribing (page passes the union), so
            testing it first made 'Transcribing' unreachable. */}
        {isTranscribing ? 'Transcribing' : isProcessing ? 'Processing' : 'Ready'}
      </span>
    </div>
  );
}
