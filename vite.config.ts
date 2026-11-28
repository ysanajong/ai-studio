import { reactRouter } from '@react-router/dev/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  // The Cloudflare plugin runs the SSR environment inside workerd, so `npm run dev`
  // behaves like production (real D1, R2, cron and bindings, emulated locally).
  plugins: [cloudflare({ viteEnvironment: { name: 'ssr' } }), reactRouter()],
  resolve: { tsconfigPaths: true },
});
