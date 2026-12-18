'use client';

import { useState, useEffect } from 'react';
import { useAdaptivePractice } from '@/hooks/useAdaptivePractice';
import type { GrammarWeakness, VocabularyGap, PronunciationIssue } from '@/types/learning-profile';

interface PracticeRecommendationsProps {
  language: string;
}

export function PracticeRecommendations({ language }: PracticeRecommendationsProps) {
  const { recommendations, getRecommendations, isLoading, error, clearError } = useAdaptivePractice();
  const [activeTab, setActiveTab] = useState<'grammar' | 'vocabulary' | 'pronunciation'>('grammar');

  useEffect(() => {
    getRecommendations(language);
  }, [language, getRecommendations]);

  if (error) {
    return (
      <div className="sn-card sn-card-pad">
        <h3 className="sn-h2 mb-4">
          Practice Recommendations
        </h3>
        <p className="sn-alert sn-alert-error mb-4">
          {error}
        </p>
        <button
          type="button"
          onClick={() => {
            clearError();
            getRecommendations(language);
          }}
          className="sn-btn sn-btn-primary w-full"
        >
          Try Again
        </button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="sn-card sn-card-pad">
        <h3 className="sn-h2 mb-4">Practice Recommendations</h3>
        <div className="flex min-h-[100px] items-center justify-center">
          <span className="sn-spinner" />
        </div>
      </div>
    );
  }

  if (!recommendations || (
    recommendations.grammar.length === 0 &&
    recommendations.vocabulary.length === 0 &&
    recommendations.pronunciation.length === 0
  )) {
    return (
      <div className="sn-card sn-card-pad">
        <h3 className="sn-h2 mb-4">
          Practice Recommendations
        </h3>
        <p className="text-sm sn-muted">
          Complete more practice sessions to get personalized recommendations.
        </p>
      </div>
    );
  }

  return (
    <div className="sn-card sn-card-pad">
      <h3 className="sn-h2 mb-4">
        Practice Recommendations
      </h3>

      {/* Tabs */}
      <div className="sn-tabs mb-4 grid w-full grid-cols-3">
        <button
          type="button"
          onClick={() => setActiveTab('grammar')}
          aria-pressed={activeTab === 'grammar'}
          className={`sn-tab whitespace-nowrap px-1 text-[11px] sm:px-2 sm:text-xs ${activeTab === 'grammar' ? 'sn-tab-active' : ''}`}
        >
          Grammar ({recommendations.grammar.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('vocabulary')}
          aria-pressed={activeTab === 'vocabulary'}
          className={`sn-tab whitespace-nowrap px-1 text-[11px] sm:px-2 sm:text-xs ${activeTab === 'vocabulary' ? 'sn-tab-active' : ''}`}
        >
          Vocabulary ({recommendations.vocabulary.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('pronunciation')}
          aria-pressed={activeTab === 'pronunciation'}
          className={`sn-tab whitespace-nowrap px-1 text-[11px] sm:px-2 sm:text-xs ${activeTab === 'pronunciation' ? 'sn-tab-active' : ''}`}
        >
          Pronunciation ({recommendations.pronunciation.length})
        </button>
      </div>

      {/* Content */}
      <div className="space-y-2">
        {activeTab === 'grammar' && recommendations.grammar.map((item) => (
          <GrammarRecommendation key={item.pattern} item={item} />
        ))}
        {activeTab === 'vocabulary' && recommendations.vocabulary.map((item) => (
          <VocabularyRecommendation key={item.word} item={item} />
        ))}
        {activeTab === 'pronunciation' && recommendations.pronunciation.map((item) => (
          <PronunciationRecommendation key={item.sound} item={item} />
        ))}
      </div>

      {/* (2026-12-18 scan: a "Start Focused Practice" button lived here with
          NO onClick handler — a dead affordance. Removed until a practice
          flow exists to link to.) */}
    </div>
  );
}

function GrammarRecommendation({ item }: { item: GrammarWeakness }) {
  return (
    <div className="rounded-2xl border border-[color-mix(in_srgb,var(--sn-danger)_25%,transparent)] bg-[var(--sn-danger-bg)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--sn-danger)]">{item.pattern}</p>
          <p className="text-xs opacity-80">
            {item.category.replace(/_/g, ' ')}
          </p>
        </div>
        <span className="sn-chip sn-chip-danger shrink-0">
          {item.errorCount} errors
        </span>
      </div>
      {item.examples.length > 0 && (
        <p className="mt-2 text-xs opacity-80">
          Example: {String.fromCharCode(8220)}{item.examples[0]}{String.fromCharCode(8221)}
        </p>
      )}
    </div>
  );
}

function VocabularyRecommendation({ item }: { item: VocabularyGap }) {
  return (
    <div className="rounded-2xl border border-[color-mix(in_srgb,var(--sn-warn)_25%,transparent)] bg-[var(--sn-warn-bg)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--sn-warn)]">{item.word}</p>
          <p className="text-sm opacity-80">{item.translation}</p>
        </div>
        <span className={`sn-chip shrink-0 ${
          item.priority === 'high' 
            ? 'sn-chip-danger'
            : item.priority === 'medium'
            ? 'sn-chip-warn'
            : ''
        }`}>
          {item.priority}
        </span>
      </div>
      <p className="mt-1 text-xs opacity-80">
        Seen {item.encounterCount} times
      </p>
    </div>
  );
}

function PronunciationRecommendation({ item }: { item: PronunciationIssue }) {
  return (
    <div className="rounded-2xl border border-[color-mix(in_srgb,var(--sn-accent)_25%,transparent)] bg-[var(--sn-accent-bg)] p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--sn-accent)]">Sound: {item.sound}</p>
          <p className="text-xs opacity-80">
            Words: {item.wordExamples.slice(0, 3).join(', ')}
          </p>
        </div>
        <span className="sn-chip sn-chip-accent shrink-0">
          {item.issueCount} issues
        </span>
      </div>
    </div>
  );
}
