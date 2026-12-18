// src/components/SessionSummary.tsx

'use client';

import type { ConversationSession } from '@/types/conversation';
import { BookOpenIcon, ClockIcon, MessageIcon, PencilIcon, SparklesIcon, TypeIcon, WavesIcon } from './icons';

interface SessionSummaryProps {
  session: ConversationSession;
  onClose: () => void;
}

export function SessionSummary({ session, onClose }: SessionSummaryProps) {
  const duration = session.endedAt
    ? Math.round((new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime()) / 60000)
    : 0;

  const stats = [
    { label: 'Minutes', value: duration, Icon: ClockIcon, tone: 'text-[var(--sn-accent-2)]' },
    { label: 'Messages', value: session.analytics.userMessages, Icon: MessageIcon, tone: 'text-[var(--sn-ok)]' },
    { label: 'Fluency', value: `${session.analytics.fluencyScore}%`, Icon: WavesIcon, tone: 'text-[var(--sn-warn)]' },
    { label: 'Grammar', value: `${session.analytics.grammarAccuracy}%`, Icon: TypeIcon, tone: 'text-[var(--sn-accent)]' },
  ];

  return (
    <div className="sn-backdrop">
      <div className="sn-modal max-w-lg p-6">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]"
          >
            <SparklesIcon size={22} />
          </span>
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-[var(--sn-ink)]">
              Session Complete!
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
              <div className={`mb-1.5 flex justify-center ${stat.tone}`} aria-hidden="true">
                <stat.Icon size={18} />
              </div>
              <p className={`text-3xl font-bold tracking-tight ${stat.tone}`}>
                {stat.value}
              </p>
              <p className="mt-0.5 text-sm sn-muted">{stat.label}</p>
            </div>
          ))}
        </div>

        {session.analytics.correctionsCount > 0 && (
          <div className="sn-alert sn-alert-warn mt-4">
            <p className="flex items-start gap-2">
              <PencilIcon size={15} className="mt-0.5 shrink-0" />
              <span>
                {session.analytics.correctionsCount} corrections made during this session.
                These have been added to your learning profile for targeted practice.
              </span>
            </p>
          </div>
        )}

        {session.analytics.vocabularyIntroduced > 0 && (
          <div className="sn-alert sn-alert-info mt-4">
            <p className="flex items-start gap-2">
              <BookOpenIcon size={15} className="mt-0.5 shrink-0" />
              <span>
                {session.analytics.vocabularyIntroduced} new vocabulary words introduced.
                Click any word during conversation to save it to your flashcards.
              </span>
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
