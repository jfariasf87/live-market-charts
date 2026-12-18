// The web app's build. In development Vite serves the app and hands `/api` (the WebSocket too) to
// the server on its default address; the server checks that a write comes from its own origin, so
// the proxy says so (`Origin` set to the server's), as the built app served by the server does.
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** The server `pnpm --filter @md/server dev` starts (`DEFAULT_HOST`, `DEFAULT_PORT`). */
const SERVER = 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/pwa',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false,
      includeManifestIcons: false,
      manifest: {
        name: 'Live Market Charts',
        short_name: 'Markets',
        description: 'Self-hosted market charts, drawings, Pine Script and alerts.',
        start_url: '/chart',
        scope: '/',
        display: 'standalone',
        background_color: '#121619',
        theme_color: '#121619',
        icons: [
          {
            src: '/icons/icon-192.svg',
            sizes: '192x192',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/icons/icon-maskable.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        globIgnores: ['source.tgz'],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': {
        target: SERVER,
        changeOrigin: true,
        ws: true,
        configure(proxy) {
          proxy.on('proxyReq', (request) => request.setHeader('origin', SERVER));
          proxy.on('proxyReqWs', (request) => request.setHeader('origin', SERVER));
        },
      },
    },
  },
  build: {
    target: 'es2023',
    sourcemap: true,
  },
});
