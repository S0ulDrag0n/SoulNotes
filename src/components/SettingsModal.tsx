// Settings modal for desktop mode configuration

'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { isDesktopMode } from '@/utils/platform';
// DEPRECATED-SPEACHES-COMPAT — client-safe shim module (load-config imports fs).
import { LEGACY_RUST_AUDIO_MODELS_COMMAND, mapLegacyRustAudioConfig } from '@/lib/deprecated-audio-config';
import { bootstrapDesktopAudio } from '@/lib/desktop-bootstrap';
import { isCallDetectionEnabled, setCallDetectionEnabled } from '@/lib/call-detection';
import type { TauriAppConfig } from '@/lib/tauri';
import { ChevronDownIcon, XIcon } from './icons';
import {
  DEFAULT_OPENAI_COMPATIBLE_CONFIG,
  DEFAULT_REALTIME_CONFIG,
  DEFAULT_SUMMARIZE_MAX_TOKENS,
  DEFAULT_TTS_CONFIG,
  MAX_SUMMARIZE_MAX_TOKENS,
  MIN_SUMMARIZE_MAX_TOKENS,
  resolveSummarizeMaxTokens,
} from '@/lib/constants';

interface ModelInfo {
  id: string;
  name: string;
  provider: string;
}

interface Settings {
  openai_compatible_base_url: string;
  openai_compatible_api_token: string;
  openai_compatible_conversation_model: string;
  openai_compatible_translate_model: string;
  openai_compatible_summarize_model: string;
  /** Max output tokens for summaries (default 8192, clamped 256-32768). */
  summarize_max_tokens: number;
  stt_base_url: string;
  stt_transcribe_model: string;
  /** BCP-47 pinned transcription language — audio.cpp rejects bare `zh`. */
  stt_transcribe_language: string;
  tts_model: string;
  tts_voice: string;
  stt_api_token: string;
  /** Streaming `/live` partials (in-app Rust relay); off = finals-only batch. */
  stt_live_enabled: boolean;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const DEFAULT_SETTINGS: Settings = {
  openai_compatible_base_url: DEFAULT_OPENAI_COMPATIBLE_CONFIG.baseUrl,
  openai_compatible_api_token: '',
  openai_compatible_conversation_model: '',
  openai_compatible_translate_model: '',
  openai_compatible_summarize_model: '',
  summarize_max_tokens: DEFAULT_SUMMARIZE_MAX_TOKENS,
  stt_base_url: DEFAULT_REALTIME_CONFIG.baseUrl,
  stt_transcribe_model: DEFAULT_REALTIME_CONFIG.transcribeModel,
  stt_transcribe_language: DEFAULT_REALTIME_CONFIG.defaultLanguage,
  tts_model: DEFAULT_TTS_CONFIG.model,
  tts_voice: DEFAULT_TTS_CONFIG.voice,
  stt_api_token: '',
  stt_live_enabled: true,
};

/** Per-provider model fetch state */
interface ProviderModelState {
  models: ModelInfo[];
  isLoading: boolean;
  error: string | null;
}

const initialModelState: ProviderModelState = {
  models: [],
  isLoading: false,
  error: null,
};

/** Combo input: text field with inline dropdown for model selection */
function ModelComboInput({
  value,
  onChange,
  models,
  placeholder,
  disabled,
  isLoading,
}: {
  value: string;
  onChange: (value: string) => void;
  models: ModelInfo[];
  placeholder: string;
  disabled: boolean;
  isLoading: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  // If value doesn't match any model and we have models, show it with a "current" badge
  const valueInList = !models.length || !value || models.some(m => m.id === value);

  const handleSelect = (modelId: string) => {
    onChange(modelId);
    setIsOpen(false);
  };

  const handleToggleDropdown = () => {
    if (disabled || !models.length) return;
    setIsOpen(!isOpen);
  };

  const inputClass = "sn-input";

  return (
    <div ref={wrapperRef} className="relative mt-1">
      <div className="flex">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputClass} ${models.length > 0 ? 'rounded-r-none border-r-0' : ''}`}
          placeholder={placeholder}
          disabled={disabled}
        />
        {models.length > 0 && (
          <button
            type="button"
            onClick={handleToggleDropdown}
            className={`flex items-center justify-center sn-btn sn-btn-ghost sn-btn-icon rounded-l-none ${isOpen ? 'ring-2 ring-[var(--sn-accent)]' : ''}`}
            disabled={disabled}
            aria-label="Select model from list"
            aria-expanded={isOpen}
          >
            <ChevronDownIcon
              size={16}
              className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      </div>

      {/* Dropdown list */}
      {isOpen && models.length > 0 && (
        <div className="sn-pop sn-scroll absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border border-[var(--sn-border-strong)] bg-[var(--sn-surface-solid)] shadow-xl">
          {!isLoading && value && !valueInList && (
            <button
              type="button"
              onClick={() => handleSelect(value)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm font-medium text-[var(--sn-accent)] hover:bg-[var(--sn-accent-bg)]"
            >
              <span className="truncate">{value}</span>
              <span className="shrink-0 rounded bg-[var(--sn-accent-bg)] px-1 py-0.5 text-[10px] text-[var(--sn-accent)]">current</span>
            </button>
          )}
          {models.map(m => (
            <button
              key={m.id}
              type="button"
              onClick={() => handleSelect(m.id)}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-[var(--sn-ink)] hover:bg-[var(--sn-accent-bg)] ${m.id === value ? 'bg-[var(--sn-accent-bg)] text-[var(--sn-ink)]' : 'text-[var(--sn-ink)]'}`}
            >
              <span className="truncate">{m.name}</span>
              {m.id === value && (
                <svg className="h-3.5 w-3.5 shrink-0 text-[var(--sn-accent)]" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Loading state */}
      {isLoading && models.length === 0 && (
        <div className="mt-1 text-xs sn-faint">Loading models…</div>
      )}
    </div>
  );
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showOpenAIToken, setShowOpenAIToken] = useState(false);
  const [showSttToken, setShowSttToken] = useState(false);
  const [callDetection, setCallDetection] = useState(true);

  // Per-provider model state
  const [openaiModelState, setOpenaiModelState] = useState<ProviderModelState>(initialModelState);
  const [audioModelState, setAudioModelState] = useState<ProviderModelState>(initialModelState);

  // Load settings on mount
  useEffect(() => {
    if (isOpen && isDesktopMode()) {
      loadSettings();
      setCallDetection(isCallDetectionEnabled());
    }
  }, [isOpen]);

  // Auto-fetch models when modal opens
  useEffect(() => {
    if (!isOpen || !isDesktopMode()) return;

    if (settings.openai_compatible_base_url && openaiModelState.models.length === 0 && !openaiModelState.isLoading) {
      fetchModels('openai-compatible');
    }
    if (settings.stt_base_url && audioModelState.models.length === 0 && !audioModelState.isLoading) {
      fetchModels('audio');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const loadSettings = async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      // Current Rust binaries return the new stt_*/tts_* names; the mapper is a
      // defense against OLD pre-Phase-2 binaries still emitting the legacy
      // triple. No-op on the new shape.
      const raw = await invoke<Record<string, unknown>>('get_config');
      const config = mapLegacyRustAudioConfig(raw) as TauriAppConfig;
      setSettings({
        openai_compatible_base_url: config.openai_compatible_base_url || DEFAULT_SETTINGS.openai_compatible_base_url,
        openai_compatible_api_token: config.openai_compatible_api_token || '',
        openai_compatible_conversation_model: config.openai_compatible_conversation_model || '',
        openai_compatible_translate_model: config.openai_compatible_translate_model || '',
        openai_compatible_summarize_model: config.openai_compatible_summarize_model || '',
        summarize_max_tokens: resolveSummarizeMaxTokens(config.summarize_max_tokens),
        stt_base_url: config.stt_base_url || DEFAULT_SETTINGS.stt_base_url,
        stt_transcribe_model: config.stt_transcribe_model || DEFAULT_SETTINGS.stt_transcribe_model,
        stt_transcribe_language: config.stt_transcribe_language || DEFAULT_SETTINGS.stt_transcribe_language,
        tts_model: config.tts_model || DEFAULT_SETTINGS.tts_model,
        tts_voice: config.tts_voice || DEFAULT_SETTINGS.tts_voice,
        stt_api_token: config.stt_api_token || '',
        // null/absent (a config written before this key existed) = the default.
        stt_live_enabled: config.stt_live_enabled ?? DEFAULT_SETTINGS.stt_live_enabled,
      });
    } catch (error) {
      console.error('Failed to load settings:', error);
    }
  };

  const handleSave = async () => {
    if (!isDesktopMode()) return;
    
    setIsSaving(true);
    setSaveMessage(null);
    
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('save_config', {
        config: {
          ...settings,
          summarize_max_tokens: resolveSummarizeMaxTokens(settings.summarize_max_tokens),
        },
      });
      // Apply the saved config to the live runtime stores (STT/TTS endpoint,
      // model, token, live-streaming toggle) without restarting the app.
      await bootstrapDesktopAudio({ seedLanguage: false });
      setSaveMessage({ type: 'success', text: 'Settings saved successfully!' });
      setTimeout(() => {
        onClose();
      }, 1500);
    } catch (error) {
      setSaveMessage({ 
        type: 'error', 
        text: typeof error === 'string' ? error : error instanceof Error ? error.message : 'Failed to save settings' 
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleChange = (key: keyof Settings, value: string) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  // Unified model fetch for any provider
  const fetchModels = useCallback(async (provider: 'openai-compatible' | 'audio') => {
    if (!isDesktopMode()) return;

    const setModelState = {
      'openai-compatible': setOpenaiModelState,
      'audio': setAudioModelState,
    }[provider];

    setModelState(prev => ({ ...prev, isLoading: true, error: null }));

    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const argsMap = {
        'openai-compatible': { baseUrl: settings.openai_compatible_base_url, apiToken: settings.openai_compatible_api_token || null },
        'audio': { baseUrl: settings.stt_base_url, apiToken: settings.stt_api_token || null },
      } as const;

      let models: ModelInfo[];
      if (provider === 'audio') {
        // Prefer the Phase-2 Rust command name; fall back to the legacy one
        // while the shipped binary still exposes it (removed with the Rust swap).
        try {
          models = await invoke<ModelInfo[]>('fetch_stt_models', argsMap['audio']);
        } catch {
          // Pre-Phase-2 binaries still expose the legacy command name (centralized in the labelled loader shim).
          models = await invoke<ModelInfo[]>(LEGACY_RUST_AUDIO_MODELS_COMMAND, argsMap['audio']);
        }
      } else {
        models = await invoke<ModelInfo[]>('fetch_openai_compatible_models', argsMap['openai-compatible']);
      }
      setModelState({ models, isLoading: false, error: null });
    } catch (error) {
      const msg = error instanceof Error ? error.message : `Failed to fetch ${provider} models`;
      setModelState({ models: [], isLoading: false, error: msg });
    }
  }, [settings.openai_compatible_base_url, settings.openai_compatible_api_token, settings.stt_base_url, settings.stt_api_token]);

  if (!isOpen) return null;

  // Shared input class
  const inputClass = "sn-input mt-1";

  // Section header with inline refresh icon
  const renderSectionHeader = (
    title: string,
    provider: 'openai-compatible' | 'audio',
    state: ProviderModelState,
    disabled: boolean,
  ) => {
    const label = {
      'openai-compatible': 'OpenAI Compatible',
      'audio': 'audio.cpp server',
    }[provider];

    return (
      <div className="flex items-center justify-between">
        <h3 className="sn-label text-sm">{title}</h3>
        <button
          type="button"
          onClick={() => fetchModels(provider)}
          disabled={disabled || state.isLoading}
          className="sn-btn sn-btn-ghost sn-btn-icon disabled:opacity-40 disabled:cursor-not-allowed"
          title={`Refresh ${label} models`}
          aria-label={`Refresh ${label} models`}
        >
          <svg className={`h-3.5 w-3.5 ${state.isLoading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          {state.models.length > 0 && (
            <span className="text-[10px]">{state.models.length}</span>
          )}
        </button>
      </div>
    );
  };

  // Token visibility toggle button
  const renderTokenToggle = (show: boolean, onToggle: () => void) => (
    <button
      type="button"
      onClick={onToggle}
      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 sn-muted transition-colors hover:text-[var(--sn-ink)]"
      aria-label={show ? 'Hide token' : 'Show token'}
    >
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        {show ? (
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
        ) : (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </>
        )}
      </svg>
    </button>
  );

  // Error inline for a provider section
  const renderModelError = (state: ProviderModelState) => {
    if (!state.error) return null;
    return (
      <p className="mt-1 text-xs text-[var(--sn-danger)]">{state.error}</p>
    );
  };

  // OpenAI-Compatible section (the LLM backend — also covers Ollama's /v1 surface)
  const renderOpenAISection = () => (
    <div className="space-y-3">
      {renderSectionHeader('OpenAI Compatible', 'openai-compatible', openaiModelState, false)}

      <label className="block">
        <span className="text-xs sn-muted">Base URL</span>
        <input
          type="text"
          value={settings.openai_compatible_base_url}
          onChange={(e) => handleChange('openai_compatible_base_url', e.target.value)}
          className={inputClass}
          placeholder="http://localhost:8080"
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">
          API Token <span className="sn-faint">(optional)</span>
        </span>
        <div className="relative mt-1">
          <input
            type={showOpenAIToken ? 'text' : 'password'}
            value={settings.openai_compatible_api_token}
            onChange={(e) => handleChange('openai_compatible_api_token', e.target.value)}
            className={`${inputClass} pr-10`}
            placeholder="Leave empty for unauthenticated access"
          />
          {renderTokenToggle(showOpenAIToken, () => setShowOpenAIToken(!showOpenAIToken))}
        </div>
      </label>

      {renderModelError(openaiModelState)}

      <label className="block">
        <span className="text-xs sn-muted">Conversation Model</span>
        <ModelComboInput
          value={settings.openai_compatible_conversation_model}
          onChange={(v) => handleChange('openai_compatible_conversation_model', v)}
          models={openaiModelState.models}
          placeholder="model-name"
          disabled={false}
          isLoading={openaiModelState.isLoading}
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">Translation Model</span>
        <ModelComboInput
          value={settings.openai_compatible_translate_model}
          onChange={(v) => handleChange('openai_compatible_translate_model', v)}
          models={openaiModelState.models}
          placeholder="model-name"
          disabled={false}
          isLoading={openaiModelState.isLoading}
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">Summarization Model</span>
        <ModelComboInput
          value={settings.openai_compatible_summarize_model}
          onChange={(v) => handleChange('openai_compatible_summarize_model', v)}
          models={openaiModelState.models}
          placeholder="model-name"
          disabled={false}
          isLoading={openaiModelState.isLoading}
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">
          Summary Token Budget{' '}
          <span className="sn-faint">
            (output tokens, {MIN_SUMMARIZE_MAX_TOKENS}-{MAX_SUMMARIZE_MAX_TOKENS}; default{' '}
            {DEFAULT_SUMMARIZE_MAX_TOKENS}. Raise for long lectures, lower for faster/shorter
            summaries or small-context models.)
          </span>
        </span>
        <input
          type="number"
          min={MIN_SUMMARIZE_MAX_TOKENS}
          max={MAX_SUMMARIZE_MAX_TOKENS}
          step={256}
          value={Number.isFinite(settings.summarize_max_tokens) ? settings.summarize_max_tokens : ''}
          onChange={(e) =>
            setSettings((prev) => ({
              ...prev,
              summarize_max_tokens: Number(e.target.value),
            }))
          }
          className={inputClass}
          placeholder={String(DEFAULT_SUMMARIZE_MAX_TOKENS)}
        />
      </label>
    </div>
  );

  // Audio server section (STT + TTS on one audio.cpp endpoint — independent of the LLM backend)
  const renderAudioSection = () => (
    <div className="space-y-3">
      {renderSectionHeader('Audio Server (Transcription + Speech)', 'audio', audioModelState, false)}

      <label className="block">
        <span className="text-xs sn-muted">Server URL</span>
        <input
          type="text"
          value={settings.stt_base_url}
          onChange={(e) => handleChange('stt_base_url', e.target.value)}
          className={inputClass}
          placeholder="http://10.61.46.95:10109"
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">
          API Token <span className="sn-faint">(leave empty if the server needs no token)</span>
        </span>
        <div className="relative mt-1">
          <input
            type={showSttToken ? 'text' : 'password'}
            value={settings.stt_api_token}
            onChange={(e) => handleChange('stt_api_token', e.target.value)}
            className={`${inputClass} pr-10`}
            placeholder="Optional bearer token"
          />
          {renderTokenToggle(showSttToken, () => setShowSttToken(!showSttToken))}
        </div>
      </label>

      {renderModelError(audioModelState)}

      <label className="block">
        <span className="text-xs sn-muted">Transcribe Model</span>
        <ModelComboInput
          value={settings.stt_transcribe_model}
          onChange={(v) => handleChange('stt_transcribe_model', v)}
          models={audioModelState.models}
          placeholder="nemotron-asr-stream"
          disabled={false}
          isLoading={audioModelState.isLoading}
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">
          Transcribe Language <span className="sn-faint">(e.g. zh-CN — a bare "zh" is rejected)</span>
        </span>
        <input
          type="text"
          value={settings.stt_transcribe_language}
          onChange={(e) => handleChange('stt_transcribe_language', e.target.value)}
          className={inputClass}
          placeholder="zh-CN"
        />
      </label>

      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={settings.stt_live_enabled}
          onChange={(e) => setSettings((prev) => ({ ...prev, stt_live_enabled: e.target.checked }))}
          className="mt-0.5 h-4 w-4 rounded accent-[var(--sn-accent)]"
        />
        <span className="text-xs sn-muted">
          Live partial transcription{' '}
          <span className="sn-faint">
            (words appear while you speak; off = one batch request per utterance
            after you stop. Applies to new recordings.)
          </span>
        </span>
      </label>

      <label className="block">
        <span className="text-xs sn-muted">TTS Model</span>
        <ModelComboInput
          value={settings.tts_model}
          onChange={(v) => handleChange('tts_model', v)}
          models={audioModelState.models}
          placeholder="breeze-tts2"
          disabled={false}
          isLoading={audioModelState.isLoading}
        />
      </label>

      <label className="block">
        <span className="text-xs sn-muted">TTS Voice</span>
        <input
          type="text"
          value={settings.tts_voice}
          onChange={(e) => handleChange('tts_voice', e.target.value)}
          className={inputClass}
          placeholder="alloy"
        />
      </label>
    </div>
  );

  return (
    <div 
      className="sn-backdrop"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div 
        className="sn-modal sn-scroll max-h-[85vh] max-w-xl overflow-y-auto p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 
            id="settings-modal-title"
            className="sn-h2 text-lg"
          >
            Desktop Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="sn-btn sn-btn-ghost sn-btn-icon"
          >
            <XIcon size={18} />
          </button>
        </div>

        <div className="space-y-5">
          {/* LLM backend (OpenAI-compatible /v1 endpoints — includes Ollama's /v1 surface) */}
          {renderOpenAISection()}

          {/* Audio server — always shown */}
          {renderAudioSection()}

          {/* Meetings (desktop call detection prompt; stored as a UI preference) */}
          <div className="space-y-3">
            <h3 className="sn-label text-sm">Meetings</h3>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={callDetection}
                onChange={(e) => {
                  setCallDetection(e.target.checked);
                  setCallDetectionEnabled(e.target.checked);
                }}
                className="mt-0.5 h-4 w-4 rounded accent-[var(--sn-accent)]"
              />
              <span className="text-xs sn-muted">
                Call detection{' '}
                <span className="sn-faint">
                  (show a “start recording?” prompt when another app — Zoom, Teams, a browser
                  call — starts using your microphone. Nothing is recorded until you click
                  Start. Applies immediately.)
                </span>
              </span>
            </label>
          </div>
        </div>

        {/* Save message */}
        {saveMessage && (
          <div className={`sn-alert mt-4 ${saveMessage.type === 'success' ? 'sn-alert-info' : 'sn-alert-error'}`}>
            {saveMessage.text}
          </div>
        )}

        {/* Actions */}
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="sn-btn sn-btn-ghost"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="sn-btn sn-btn-primary"
          >
            {isSaving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}