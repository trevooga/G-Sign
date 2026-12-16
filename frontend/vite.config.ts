import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const apiTarget = process.env.G_SIGN_DEV_API ?? 'http://127.0.0.1:8088';
const apiProxy = {
  target: apiTarget,
  changeOrigin: true,
  configure(proxy: { on(event: 'proxyReq', handler: (request: { removeHeader(name: string): void }) => void): void }) {
    // Dev-only: production serves the bundle from the Go origin, so Origin and
    // Host match there. Vite runs on another port, so strip Origin for its proxy.
    proxy.on('proxyReq', request => request.removeHeader('origin'));
  },
};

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
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': apiProxy, '/health': apiTarget },
  },
});
