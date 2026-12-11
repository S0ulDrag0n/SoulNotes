// ---------------------------------------------------------------------------
// DEPRECATED-SPEACHES-COMPAT — remove after 2027-06
// ---------------------------------------------------------------------------
// The ONLY permitted legacy-key residue in the JS tree (see the grep gate in
// src/lib/__tests__/no-speaches.test.ts). Deliberately dependency-free (no
// fs/path) so client components may import it; `load-config.ts` (server-side)
// shares the same map so precedence stays in one place.
//
// Posture:
//  - Read-side only. A deprecated key supplies its new key ONLY when the new
//    key is absent; the app never re-emits legacy keys on save.
//  - Warn-once per process, naming the stale value (an operator with a dead
//    `:10300` origin sees it immediately instead of debugging silently).
//  - Env has NO deprecated aliases on purpose: a mis-set deploy env must fail
//    loudly at the health badge, not resolve quietly through an alias.
// ---------------------------------------------------------------------------

/** Legacy YAML/`get_config` keys → new keys. */
export const DEPRECATED_KEY_MAP: Record<string, string> = {
  'speaches_base_url': 'stt_base_url',
  'speaches_transcribe_model': 'stt_transcribe_model',
  'speaches_transcribe_language': 'stt_transcribe_language',
};

/**
 * The legacy Rust model-enumeration command name (Phase 2 renames it to
 * `fetch_stt_models`). Centralized here so the string lives inside the
 * labelled shim block only; the Settings model fetch prefers the new name
 * and falls back to this one against pre-Phase-2 binaries.
 */
export const LEGACY_RUST_AUDIO_MODELS_COMMAND = 'fetch_speaches_models';

let deprecatedKeysWarned = false;

/** Test hook: re-arm the warn-once latch. */
export function __resetDeprecatedKeyWarning(): void {
  deprecatedKeysWarned = false;
}

/**
 * Apply the deprecated-key aliases to a raw config object (used by
 * load-config.ts after merging config.yml + config.local.yml). Mutates and
 * returns nothing; new keys win when both spellings are present.
 */
export function applyDeprecatedKeyMap(config: Record<string, string | undefined>): void {
  const applied: string[] = [];
  for (const [legacyKey, newKey] of Object.entries(DEPRECATED_KEY_MAP)) {
    const legacyValue = config[legacyKey];
    if (legacyValue === undefined) continue;
    delete config[legacyKey];
    if (config[newKey] === undefined) {
      config[newKey] = legacyValue;
      applied.push(`${legacyKey} → ${newKey} = "${legacyValue}"`);
    }
  }
  if (applied.length > 0) {
    if (!deprecatedKeysWarned) {
      deprecatedKeysWarned = true;
      console.warn(
        `config.yml: deprecated legacy audio keys mapped — ${applied.join(', ')} — rename them; support ends 2027-06`,
      );
    }
  }
}

/**
 * Map the legacy audio keys still returned by the DESKTOP Rust `get_config`
 * command onto the new key names (the Rust `AppConfig` field swap lands in
 * Phase 2; until then the desktop binaries emit the old triple). Read-side
 * only, warn-once, new keys win when both are present. Phase 2 deletes this
 * together with the Rust rename.
 */
export function mapLegacyRustAudioConfig<T extends Record<string, unknown>>(raw: T): T {
  const legacy = raw as Record<string, unknown>;
  for (const [legacyKey, newKey] of Object.entries(DEPRECATED_KEY_MAP)) {
    if (legacy[legacyKey] === undefined) continue;
    const value = legacy[legacyKey];
    delete legacy[legacyKey];
    if (legacy[newKey] === undefined) {
      legacy[newKey] = value;
      if (!deprecatedKeysWarned) {
        deprecatedKeysWarned = true;
        console.warn(
          `desktop get_config: deprecated legacy audio key "${legacyKey}" mapped to "${newKey}" (value: ${JSON.stringify(value)}) — the Rust config lands in Phase 2; support ends 2027-06`,
        );
      }
    }
  }
  return raw;
}
// DEPRECATED-SPEACHES-COMPAT — end --------------------------------------------
