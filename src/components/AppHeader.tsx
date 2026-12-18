'use client';

import { useRouter, usePathname } from 'next/navigation';
import { ModeTab } from './ModeTab';
import { SettingsModal } from './SettingsModal';
import { useState } from 'react';
import { isDesktopMode } from '@/utils/platform';

const MODES = [
  {
    id: 'transcribe',
    label: 'Transcribe',
    icon: '🎤',
    path: '/'
  },
  {
    id: 'conversation',
    label: 'Conversation',
    icon: '💬',
    path: '/conversation'
  },
  {
    id: 'flashcards',
    label: 'Flashcards',
    icon: '📚',
    path: '/flashcards'
  },
  {
    id: 'dashboard',
    label: 'Dashboard',
    icon: '📊',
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
        <div className="sn-glass mx-auto flex max-w-6xl items-center justify-between gap-2 rounded-2xl px-3 py-2 sm:px-4">
          {/* Logo */}
          <button
            type="button"
            onClick={() => handleModeClick('/')}
            className="group flex shrink-0 items-center gap-2.5 rounded-xl px-1 py-0.5"
            title="SoulNotes"
          >
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-xl sn-bg-grad text-sm font-bold text-[var(--sn-accent-ink)] shadow-[0_8px_20px_-8px_var(--sn-accent)] transition-transform duration-300 group-hover:scale-105 group-active:scale-95"
            >
              S
            </span>
            <span className="hidden text-lg font-semibold tracking-tight text-[var(--sn-ink)] min-[430px]:inline">
              SoulNotes
            </span>
          </button>

          {/* Mode Tabs */}
          <nav className="sn-scroll flex min-w-0 flex-1 items-center justify-center gap-0.5 overflow-x-auto sm:gap-1" aria-label="Main navigation">
            {MODES.map((mode) => (
              <ModeTab
                key={mode.id}
                label={mode.label}
                icon={mode.icon}
                isActive={pathname === mode.path}
                onClick={() => handleModeClick(mode.path)}
              />
            ))}
          </nav>

          {/* Right side buttons */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Settings button - only in desktop mode */}
            {isDesktop && (
              <button
                type="button"
                onClick={() => setShowSettingsModal(true)}
                className="sn-btn sn-btn-ghost sn-btn-icon"
                title="Settings"
                aria-label="Settings"
              >
                <span aria-hidden="true">⚙️</span>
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
