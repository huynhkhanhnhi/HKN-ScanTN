import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const distDir = path.join(root, 'dist');
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'icon.png', 'icon.ico']) {
  const s = path.join(root, f);
  if (fs.existsSync(s)) fs.copyFileSync(s, path.join(distDir, f));
}
for (const d of ['css', 'js', 'icons', 'assets', 'templates']) {
  const s = path.join(root, d);
  if (fs.existsSync(s)) fs.cpSync(s, path.join(distDir, d), { recursive: true });
}
console.log('[HKN-ScanTN] Prepared dist/ with templates for Tauri MSI bundle.');
