import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwind()],
  build: {
    outDir: '../internal/web/dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/zrender\//.test(id)) return 'chart-renderer';
          if (/node_modules\/echarts\//.test(id)) return 'echarts';
          if (/node_modules\/(motion|framer-motion|motion-dom|motion-utils)\//.test(id)) return 'motion';
        },
      },
    },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8088', '/health': 'http://127.0.0.1:8088' } },
});
