import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      csp: { directives: { 'object-src': ['none'], 'base-uri': ['self'], 'frame-ancestors': ['none'] } },
    }),
  ],
  server: { host: '127.0.0.1' },
});
