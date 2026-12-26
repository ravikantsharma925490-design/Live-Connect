import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

const KEEP_AISTUDIO_ASSETS = new Set(['Neon_LiveConnect_App_Icon_b1b5dd76.png']);

function pruneUnusedAistudioAssets(): Plugin {
  return {
    name: 'prune-unused-aistudio-assets',
    apply: 'build',
    closeBundle() {
      const targetDir = path.resolve(__dirname, 'dist', 'assets', 'aistudio');
      if (!fs.existsSync(targetDir)) return;
      for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
        if (KEEP_AISTUDIO_ASSETS.has(entry.name)) continue;
        fs.rmSync(path.join(targetDir, entry.name), { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pruneUnusedAistudioAssets()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  server: {
    hmr: false,
  },
});
