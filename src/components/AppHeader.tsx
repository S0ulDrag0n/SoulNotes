'use client';

import { useRouter, usePathname } from 'next/navigation';
import { ModeTab } from './ModeTab';
import { SettingsModal } from './SettingsModal';
import { useState } from 'react';
import { isDesktopMode } from '@/utils/platform';
import { MicIcon, MessageIcon, LayersIcon, BarChartIcon, SettingsIcon } from './icons';

const MODES = [
  {
    id: 'transcribe',
    label: 'Transcribe',
    Icon: MicIcon,
    path: '/'
  },
  {
    id: 'conversation',
    label: 'Conversation',
    Icon: MessageIcon,
    path: '/conversation'
  },
  {
    id: 'flashcards',
    label: 'Flashcards',
    Icon: LayersIcon,
    path: '/flashcards'
  },
  {
    id: 'dashboard',
    label: 'Dashboard',
    Icon: BarChartIcon,
    path: '/dashboard'
  },
] as const;

export function AppHeader() {
  const router = useRouter();
  const pathname = usePathname();
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const isDesktop = isDesktopMode();

  const handleModeClick = (path: string) => {
    router.push(path);
  };

  return (
    <>
      <header className="sn-header-safe sticky top-0 z-50 px-3 pt-3 sm:px-6 sm:pt-4">
        {/* Three-column grid: logo | centred nav | actions. The nav stays
            truly centred at every width (an empty right slot on web no
            longer shifts it), and the columns scale independently:
            < 640  : logo mark + icon tabs
            >= 640 : wordmark + icon tabs
            >= 1024: wordmark + labelled tabs (+ desktop settings gear) */}
        <div className="sn-glass mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-2xl px-3 py-2 sm:px-4">
          {/* Logo */}
          <button
            type="button"
            onClick={() => handleModeClick('/')}
            className="group flex items-center gap-2.5 justify-self-start rounded-xl px-1 py-0.5"
            title="SoulNotes"
          >
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl sn-bg-grad text-sm font-bold text-[var(--sn-accent-ink)] shadow-[0_8px_20px_-8px_var(--sn-accent)] transition-transform duration-300 group-hover:scale-105 group-active:scale-95"
            >
              S
            </span>
            <span className="hidden whitespace-nowrap text-lg font-semibold tracking-tight text-[var(--sn-ink)] sm:inline">
              SoulNotes
            </span>
          </button>

          {/* Mode Tabs */}
          <nav className="sn-nav flex items-center justify-center gap-0.5 sm:gap-1" aria-label="Main navigation">
            {MODES.map((mode) => (
              <ModeTab
                key={mode.id}
                label={mode.label}
                icon={<mode.Icon size={18} />}
                isActive={pathname === mode.path}
                onClick={() => handleModeClick(mode.path)}
              />
            ))}
          </nav>

          {/* Right side buttons */}
          <div className="flex items-center justify-end gap-2 justify-self-end">
            {/* Settings button - only in desktop mode */}
            {isDesktop && (
              <button
                type="button"
                onClick={() => setShowSettingsModal(true)}
                className="sn-btn sn-btn-ghost sn-btn-icon"
                title="Settings"
                aria-label="Settings"
              >
                <SettingsIcon size={18} />
              </button>
            )}
          </div>
        </div>
      </header>

      <SettingsModal
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
      />
    </>
  );
}
