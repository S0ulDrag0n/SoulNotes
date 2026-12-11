/**
 * Build guard for the `output: 'standalone'` artifact.
 *
 * Why this exists (found 2026-12-11, see the note in next.config.ts): the server reads
 * its config at runtime through `join(process.cwd(), CONFIG_PATHS.primary)`, and because
 * the joined segment is an imported constant the file tracer cannot resolve the path, so
 * it emits the ENTIRE project root into `.next/standalone`. Measured that as a 22.6 GB
 * duplicate of the Rust `target/` directory plus byte-identical copies of the gitignored
 * `config.yml` / `config.local.yml` — i.e. real API tokens baked into a deployable
 * artifact, which `COPY --from=builder /app/.next` in the Dockerfile would ship.
 *
 * So: whatever the tracer decides to copy, the standalone bundle only ever runs
 * `server.js`, and that needs exactly the entries in ALLOWED below. Anything else at the
 * top level is project material that leaked in; delete it and say so out loud.
 *
 * If a future Next version legitimately needs another root entry, add it to ALLOWED — the
 * removed names are printed on every build, so a regression here is visible.
 */
const fs = require('fs');
const path = require('path');

const standalone = path.join(__dirname, '..', '.next', 'standalone');

/** What a standalone Next server is made of. Everything else is leaked project files. */
const ALLOWED = new Set(['.next', 'node_modules', 'package.json', 'package-lock.json', 'server.js', 'public']);

/** Names that must never exist in a build artifact at all (secrets / local config). */
const NEVER = ['config.yml', 'config.local.yml', '.env', '.env.local'];

if (!fs.existsSync(standalone)) {
  console.log('No .next/standalone output (output: standalone disabled?) — nothing to prune.');
  process.exit(0);
}

const removed = [];
const secrets = [];

for (const entry of fs.readdirSync(standalone, { withFileTypes: true })) {
  if (ALLOWED.has(entry.name)) continue;
  if (NEVER.includes(entry.name)) secrets.push(entry.name);
  removed.push(entry.name + (entry.isDirectory() ? '/' : ''));
  fs.rmSync(path.join(standalone, entry.name), { recursive: true, force: true });
}

if (removed.length) {
  console.log(`Standalone bundle pruned to server output; removed ${removed.length} leaked entr${removed.length === 1 ? 'y' : 'ies'}: ${removed.join(', ')}`);
}
if (secrets.length) {
  console.warn(`WARNING: the file tracer copied machine-local config (${secrets.join(', ')}) into the build artifact. They are deleted above — do not ship an image built before this guard existed.`);
}
console.log('Standalone bundle ready!');
