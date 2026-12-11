// ---------------------------------------------------------------------------
// no-speaches GATE — the 2026-12 audio.cpp cutover purged the old audio
// backend from the entire JS side. This test ENFORCES the purge:
//
//   any case-insensitive "speaches" in src/**, config.example.yml,
//   .env.example, README.md or AGENTS.md fails the build of record, EXCEPT:
//     1. lines labelled DEPRECATED-SPEACHES-COMPAT (the sanctioned read-side
//        compat shim, sunset 2027-06), and
//     2. the WHITELIST below — the shim module itself, its loader host, the
//        shim's unit test, and this gate test (whose exemption list mentions
//        the forbidden word by necessity).
//
// When the sunset arrives (2027-06): delete the whitelist entries together
// with the shim and this file's exemptions — the gate then becomes absolute.
// ---------------------------------------------------------------------------
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, posix } from 'path';

const ROOT = process.cwd();

/** Files allowed to contain unlabelled occurrences (see header). */
const WHITELIST = new Set([
  'src/lib/deprecated-audio-config.ts', // the labelled shim module
  'src/lib/load-config.ts', // loader host wiring the shim in
  'src/lib/__tests__/load-config.test.ts', // the shim's unit tests
  'src/lib/__tests__/no-speaches.test.ts', // this gate (names the word)
  // Purge regression tripwires: these stub the deleted build-time env names
  // to PROVE the hooks never read them. If someone reintroduces a build-time
  // audio read, the stubbed value leaks into the hook and fails the test.
  'src/hooks/__tests__/useConversation.test.ts',
  'src/hooks/__tests__/useTTS.test.ts',
]);

const SCANNED_TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.css', '.json', '.yml', '.yaml', '.md',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    const rel = abs.slice(ROOT.length + 1).split('\\').join('/');
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '.next' || entry === 'coverage') continue;
      walk(abs, out);
    } else if (SCANNED_TEXT_EXTENSIONS.has(posix.extname(entry))) {
      out.push(rel);
    }
  }
  return out;
}

interface Violation {
  file: string;
  line: number;
  text: string;
}

function scan(relPath: string): Violation[] {
  const violations: Violation[] = [];
  const content = readFileSync(join(ROOT, relPath), 'utf8');
  const lines = content.split('\n');
  const whitelisted = WHITELIST.has(relPath);
  lines.forEach((line, index) => {
    if (!/speaches/i.test(line)) return;
    // Labelled compat-shim lines are exempt everywhere.
    if (/DEPRECATED-SPEACHES-COMPAT/i.test(line)) return;
    // Whitelisted files may carry the word inside labelled blocks.
    if (whitelisted) return;
    violations.push({ file: relPath, line: index + 1, text: line.trim().slice(0, 160) });
  });
  return violations;
}

describe('no-speaches gate (JS-side + docs purge enforcement)', () => {
  it('src/**, config.example.yml, .env.example, README.md and AGENTS.md are speaches-free outside the labelled shim', () => {
    const targets = [
      ...walk(join(ROOT, 'src')),
      'config.example.yml',
      '.env.example',
      // Docs joined the scan at the Phase-3 sweep (2026-12-11): docs stay
      // clean too; only DEPRECATED-SPEACHES-COMPAT labelled lines are exempt.
      'README.md',
      'AGENTS.md',
    ];

    const violations = targets.flatMap(scan);

    expect(
      violations,
      `Speaches residue found (purge per plans/audiocpp-stt-migration.md §8). Each hit must be removed or live on a DEPRECATED-SPEACHES-COMPAT labelled line:\n` +
        violations.map((v) => `  ${v.file}:${v.line}: ${v.text}`).join('\n'),
    ).toEqual([]);
  });

  it('the whitelist contains exactly the sanctioned shim files (no accretion)', () => {
    // Adding a file to WHITELIST is a policy change: it must be deliberate.
    expect([...WHITELIST].sort()).toEqual([
      'src/hooks/__tests__/useConversation.test.ts',
      'src/hooks/__tests__/useTTS.test.ts',
      'src/lib/__tests__/load-config.test.ts',
      'src/lib/__tests__/no-speaches.test.ts',
      'src/lib/deprecated-audio-config.ts',
      'src/lib/load-config.ts',
    ]);
    // And every whitelisted file must still exist (delete them at sunset).
    for (const rel of WHITELIST) {
      expect(() => readFileSync(join(ROOT, rel), 'utf8')).not.toThrow();
    }
  });

  it('no NEXT_PUBLIC_SPEACHES_* reads remain anywhere in src', () => {
    // Tripwire tests stub the deleted env names to prove hooks ignore them;
    // the gate itself names them. Production (non-test) code is what matters.
    const offenders = walk(join(ROOT, 'src'))
      .filter((rel) => !WHITELIST.has(rel))
      .filter((rel) => /NEXT_PUBLIC_SPEACHES/i.test(readFileSync(join(ROOT, rel), 'utf8')))
    expect(offenders, `build-time audio env reads must be gone:\n  ${offenders.join('\n  ')}`).toEqual([]);
  });

  it('the shim modules carry their sunset label', () => {
    const shim = readFileSync(join(ROOT, 'src/lib/deprecated-audio-config.ts'), 'utf8');
    expect(shim).toContain('DEPRECATED-SPEACHES-COMPAT');
    expect(shim).toContain('2027-06');
  });
});
