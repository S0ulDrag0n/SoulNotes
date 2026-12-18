// Sync the machine-local root config.yml into the Tauri executable directories
// (target/release for `tauri build`, target/debug for `tauri dev`).
//
// Desktop resolves `config.yml` next to the executable; those directories
// survive across rebuilds, so an old config left there from a previous build
// silently overrides the current project config (legacy Speaches host, empty
// LLM model pins, etc.). Copying on each build keeps local desktop runs in
// sync with the repo's config.yml.
//
// target/ is gitignored and not bundled into the installers (only app.exe is
// packaged), so this does not ship machine-local tokens.

const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const source = path.join(projectRoot, 'config.yml');

if (!fs.existsSync(source)) {
  console.warn('[sync-tauri-config] config.yml not found at repo root — leaving desktop config untouched');
  process.exit(0);
}

const destinations = [
  path.join(projectRoot, 'target', 'release', 'config.yml'),
  path.join(projectRoot, 'target', 'debug', 'config.yml'),
];

const content = fs.readFileSync(source);
for (const dest of destinations) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
  console.log(`[sync-tauri-config] synced config.yml -> ${path.relative(projectRoot, dest)}`);
}
