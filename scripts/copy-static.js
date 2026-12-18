const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const srcStatic = path.join(projectRoot, '.next', 'static');
const destApp = path.join(projectRoot, '.next', 'server', 'app');
const destStatic = path.join(destApp, '_next', 'static');
const srcPublic = path.join(projectRoot, 'public');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Tauri's frontendDist is .next/server/app: it must contain both the Next
// client chunks and public/ assets (models/, worklets/, icons) or the desktop
// app runs with missing VAD/ORT wasm and worklet files.
copyDir(srcStatic, destStatic);
copyDir(srcPublic, destApp);
console.log('Static and public files copied successfully!');
