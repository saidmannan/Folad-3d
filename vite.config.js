import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const entry = (path) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  server: { host: '0.0.0.0', port: 3000, strictPort: true },
  preview: { host: '0.0.0.0', port: 3000 },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1400,
    rollupOptions: {
      /* two pages: the game at / and the model viewer at /viewer */
      input: {
        main: entry('./index.html'),
        viewer: entry('./viewer/index.html'),
      },
    },
  },
});
