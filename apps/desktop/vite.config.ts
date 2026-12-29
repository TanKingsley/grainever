import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three') || id.includes('three/addons')) return 'vendor-three';
          if (id.includes('lunar-javascript')) return 'vendor-lunar';
          if (id.includes('html-to-image')) return 'vendor-html-to-image';
          return undefined;
        },
      },
    },
  },
});
