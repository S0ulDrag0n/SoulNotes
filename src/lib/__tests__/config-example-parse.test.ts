// ---------------------------------------------------------------------------
// config.example.yml ⇄ loader agreement (regression gate)
// ---------------------------------------------------------------------------
// The committed template documents values ON THE VALUE LINE
// (`tts_voice: "alloy"   # GET /v1/audio/voices enumerates the rest`), and the
// config loader is a line parser, not a YAML library. Before parseYamlScalar
// existed, copying such a line stored the comment text AS the pin — a model or
// voice name nobody could see in the UI, surfacing only as a 400/500 later.
// This test pins the two together so neither can drift again.
// ---------------------------------------------------------------------------
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseYamlScalar } from '../load-config';

const ROOT = process.cwd();
const EXAMPLE = 'config.example.yml';

/** The `key: value` lines a user would copy out of the template. */
function scalarLines(content: string): string[] {
  return content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .filter((line) => /^[a-z_]+:(\s|$)/.test(line));
}

describe(`${EXAMPLE} parses cleanly through the real loader scalar rules`, () => {
  const content = readFileSync(join(ROOT, EXAMPLE), 'utf8');
  const lines = scalarLines(content);

  it('has scalar lines to check at all (guards the filter, not the code)', () => {
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.filter((l) => l.includes('#'))).not.toHaveLength(0); // inline comments exist
  });

  it('every documented value survives parsing without comment or quote residue', () => {
    // None of the template's values legitimately contain '#', so any '#' that
    // reaches a parsed value means the comment strip missed that shape.
    const offenders: string[] = [];
    for (const line of lines) {
      const colon = line.indexOf(':');
      const raw = line.slice(colon + 1);
      // Block scalars (`translate_prompt: |`) are handled elsewhere on purpose.
      if (raw.trim().startsWith('|')) continue;
      const parsed = parseYamlScalar(raw);
      if (!parsed && raw.trim() && !raw.trim().startsWith('#')) {
        offenders.push(`${line}  →  (empty)`);
      } else if (parsed.includes('#')) {
        offenders.push(`${line}  →  ${parsed}`);
      } else if (parsed.startsWith('"') || parsed.startsWith("'")) {
        offenders.push(`${line}  →  ${parsed} (quote left in)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the audio pins are exactly what the app defaults to', () => {
    const value = (key: string): string | undefined => {
      const line = lines.find((l) => l.startsWith(`${key}:`));
      const raw = line ? parseYamlScalar(line.slice(key.length + 1)) : '';
      return raw && raw !== 'null' && raw !== '~' ? raw : undefined;
    };
    expect(value('stt_backend')).toBe('audio-cpp');
    expect(value('stt_transcribe_model')).toBe('nemotron-asr-stream');
    expect(value('stt_transcribe_language')).toBe('en');
    expect(value('tts_model')).toBe('breeze-tts2');
    expect(value('tts_voice')).toBe('alloy');
    expect(value('stt_live_enabled')).toBe('true');
    expect(value('stt_live_ws_url')).toBeUndefined(); // built-in relay is the default
    expect(value('summarize_max_tokens')).toBe('8192');
  });
});
