// src/components/SessionSummary.tsx

'use client';

import type { ConversationSession } from '@/types/conversation';

interface SessionSummaryProps {
  session: ConversationSession;
  onClose: () => void;
}

export function SessionSummary({ session, onClose }: SessionSummaryProps) {
  const duration = session.endedAt
    ? Math.round((new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime()) / 60000)
    : 0;

  const stats = [
    { label: 'Minutes', value: duration, icon: '⏱️', tone: 'text-[var(--sn-accent-2)]' },
    { label: 'Messages', value: session.analytics.userMessages, icon: '💬', tone: 'text-[var(--sn-ok)]' },
    { label: 'Fluency', value: `${session.analytics.fluencyScore}%`, icon: '🌊', tone: 'text-[var(--sn-warn)]' },
    { label: 'Grammar', value: `${session.analytics.grammarAccuracy}%`, icon: '📐', tone: 'text-[var(--sn-accent)]' },
  ];

  return (
    <div className="sn-backdrop">
      <div className="sn-modal max-w-lg p-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="text-3xl">🎉</span>
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-[var(--sn-ink)]">
              Session Complete! 🎉
            </h2>
            <p className="mt-1 text-sm sn-muted">
              Great practice session! Here's how you did:
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3">
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-[var(--sn-border)] bg-[var(--sn-surface-2)] p-4 text-center"
            >
              <div className="mb-1 text-lg" aria-hidden="true">{stat.icon}</div>
              <p className={`text-3xl font-bold tracking-tight ${stat.tone}`}>
                {stat.value}
              </p>
              <p className="mt-0.5 text-sm sn-muted">{stat.label}</p>
            </div>
          ))}
        </div>

        {session.analytics.correctionsCount > 0 && (
          <div className="sn-alert sn-alert-warn mt-4">
            <p>
              ✏️ {session.analytics.correctionsCount} corrections made during this session.
              These have been added to your learning profile for targeted practice.
            </p>
          </div>
        )}

        {session.analytics.vocabularyIntroduced > 0 && (
          <div className="sn-alert sn-alert-info mt-4">
            <p>
              📚 {session.analytics.vocabularyIntroduced} new vocabulary words introduced.
              Click any word during conversation to save it to your flashcards.
            </p>
          </div>
        )}

        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="sn-btn sn-btn-ghost flex-1"
          >
            Start New Session
          </button>
          <button
            type="button"
            onClick={onClose}
            className="sn-btn sn-btn-primary flex-1"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
