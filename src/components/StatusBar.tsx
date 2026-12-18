// Status bar component showing current state
// Refactored to use Zustand stores

import { useTranscribeState } from '@/stores/transcribeStore';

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
        className="rounded-full border border-[#d7c7a7] bg-white/70 px-3 py-1 text-xs font-medium text-[#6b5a3f] transition hover:bg-[#efe0c3] dark:border-[#3b2f1d] dark:bg-[#1b1711] dark:text-[#cdbda6] dark:hover:bg-[#2a2218]"
      >
        {isDarkMode ? 'Light Mode' : 'Dark Mode'}
      </button>
      {isDesktop && (
        <span className="rounded-full border border-green-500/50 bg-green-500/10 px-3 py-1 text-xs font-medium text-green-700 dark:border-green-400/50 dark:bg-green-400/10 dark:text-green-400">
          Desktop Mode
        </span>
      )}
      {/* Mode pill: only meaningful while a capture is active. Shown idle,
          it read "Fallback" on every fresh page load (2026-12-18 scan). */}
      {(isRealtime || isTranscribing || isRecording) && (
        <span
          className={`rounded-full border px-3 py-1 text-xs font-medium ${
            isRealtime
              ? 'border-green-500/50 bg-green-500/10 text-green-700 dark:border-green-400/50 dark:bg-green-400/10 dark:text-green-400'
              : 'border-[#c98a1e]/50 bg-[#c98a1e]/10 text-[#6b4a10] dark:border-[#c98a1e]/40 dark:bg-[#c98a1e]/15 dark:text-[#e8c98c]'
          }`}
        >
          {isRealtime ? 'Realtime' : 'Batch fallback'}
        </span>
      )}
      <span className="rounded-full border border-[#d7c7a7] bg-white/70 px-3 py-1 text-xs font-medium text-[#6b5a3f] dark:border-[#3b2f1d] dark:bg-[#1b1711] dark:text-[#cdbda6]">
        {isRecording ? 'Recording' : 'Idle'}
      </span>
      <span className="rounded-full border border-[#d7c7a7] bg-white/70 px-3 py-1 text-xs font-medium text-[#6b5a3f] dark:border-[#3b2f1d] dark:bg-[#1b1711] dark:text-[#cdbda6]">
        {/* isProcessing includes isTranscribing (page passes the union), so
            testing it first made 'Transcribing' unreachable. */}
        {isTranscribing ? 'Transcribing' : isProcessing ? 'Processing' : 'Ready'}
      </span>
    </div>
  );
}