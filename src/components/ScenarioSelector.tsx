// src/components/ScenarioSelector.tsx
// Refactored to use Zustand stores

'use client';

import { useState } from 'react';
import { 
  SCENARIO_CONFIGS, 
  DIFFICULTY_CONFIGS, 
  type ConversationScenario, 
  type DifficultyLevel 
} from '@/types/conversation';
import { useConversationState } from '@/stores/conversationStore';
import { CompassIcon, GaugeIcon, GlobeIcon, ScenarioIcon, SparklesIcon } from './icons';

interface ScenarioSelectorProps {
  onStart: (language: string, scenario: ConversationScenario, difficulty: DifficultyLevel) => void;
}

const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ar', name: 'Arabic' },
];

export function ScenarioSelector({ onStart }: ScenarioSelectorProps) {
  // Get state from store
  const { language, scenario, difficulty, setLanguage, setScenario, setDifficulty } = useConversationState();
  
  const [customTopic, setCustomTopic] = useState('');

  const handleStart = () => {
    onStart(language, scenario, difficulty);
  };

  return (
    <div className="sn-stagger space-y-5">
      {/* Language Selection */}
      <div className="sn-card sn-card-pad">
        <h2 className="sn-h2 mb-4 flex items-center gap-2">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]">
            <GlobeIcon size={15} />
          </span>
          Select Language
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {LANGUAGES.map((lang) => (
            <button
              key={lang.code}
              type="button"
              onClick={() => setLanguage(lang.code)}
              aria-pressed={language === lang.code}
              className={`sn-btn justify-center ${language === lang.code ? 'sn-btn-primary' : 'sn-btn-ghost'}`}
            >
              {lang.name}
            </button>
          ))}
        </div>
      </div>

      {/* Scenario Selection */}
      <div className="sn-card sn-card-pad">
        <h2 className="sn-h2 mb-4 flex items-center gap-2">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]">
            <CompassIcon size={15} />
          </span>
          Choose Scenario
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.values(SCENARIO_CONFIGS).map((config) => (
            <button
              key={config.id}
              type="button"
              onClick={() => setScenario(config.id)}
              aria-pressed={scenario === config.id}
              className={`flex items-start gap-3 rounded-2xl border p-4 text-left transition-all duration-200 ${
                scenario === config.id
                  ? 'border-[var(--sn-accent)] bg-[var(--sn-accent-bg)] shadow-[0_0_0_3px_var(--sn-ring)]'
                  : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)] hover:-translate-y-0.5 hover:border-[var(--sn-border-strong)]'
              }`}
            >
              <ScenarioIcon id={config.id} size={22} className="mt-0.5 shrink-0 text-[var(--sn-accent)]" />
              <div>
                <p className="font-semibold text-[var(--sn-ink)]">
                  {config.name}
                </p>
                <p className="mt-0.5 text-sm sn-muted">
                  {config.description}
                </p>
              </div>
            </button>
          ))}
        </div>

        {scenario === 'custom' && (
          <div className="mt-4">
            <label className="sn-field text-sm font-medium text-[var(--sn-ink)]">
              What would you like to talk about?
              <input
                type="text"
                value={customTopic}
                onChange={(e) => setCustomTopic(e.target.value)}
                placeholder="e.g., Discussing climate change solutions..."
                className="sn-input"
              />
            </label>
          </div>
        )}
      </div>

      {/* Difficulty Selection */}
      <div className="sn-card sn-card-pad">
        <h2 className="sn-h2 mb-4 flex items-center gap-2">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--sn-accent-bg)] text-[var(--sn-accent)]">
            <GaugeIcon size={15} />
          </span>
          Difficulty Level
        </h2>
        <div className="flex flex-col gap-3 sm:flex-row">
          {Object.entries(DIFFICULTY_CONFIGS).map(([key, config]) => (
            <button
              key={key}
              type="button"
              onClick={() => setDifficulty(key as DifficultyLevel)}
              aria-pressed={difficulty === key}
              className={`flex-1 rounded-2xl border p-4 text-center transition-all duration-200 ${
                difficulty === key
                  ? 'border-[var(--sn-accent)] bg-[var(--sn-accent-bg)] shadow-[0_0_0_3px_var(--sn-ring)]'
                  : 'border-[var(--sn-border)] bg-[var(--sn-surface-2)] hover:-translate-y-0.5 hover:border-[var(--sn-border-strong)]'
              }`}
            >
              <p className="font-semibold text-[var(--sn-ink)]">
                {config.name}
              </p>
              <p className="mt-1 text-xs sn-muted">
                {config.description}
              </p>
            </button>
          ))}
        </div>
      </div>

      {/* Start Button */}
      <button
        type="button"
        onClick={handleStart}
        className="sn-btn sn-btn-primary sn-btn-lg w-full"
      >
        <SparklesIcon size={18} />
        Start Conversation
      </button>
    </div>
  );
}
