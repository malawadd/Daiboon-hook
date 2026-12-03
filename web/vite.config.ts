import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-node';
import { defineConfig, type Plugin } from 'vite';

function redactForkRpcLogs(): Plugin {
  return {
    name: 'redact-fork-rpc-logs',
    apply: 'serve',
    configResolved({ logger }) {
      const { info, warn, warnOnce, error } = logger;
      const redact = (message: string) => message.replace(/(\/wallet-rpc\/)[^/?#\s\u001b]+/g, '$1[redacted]');
      logger.info = (message, options) => info(redact(message), options);
      logger.warn = (message, options) => warn(redact(message), options);
      logger.warnOnce = (message, options) => warnOnce(redact(message), options);
      logger.error = (message, options) => error(redact(message), options);
    },
  };
}

export default defineConfig({
  plugins: [
    redactForkRpcLogs(),
    sveltekit({
      ...(process.env.DAIBOON_DASHBOARD_DEV === '1' ? { outDir: '.dashboard-kit' } : {}),
      adapter: adapter(),
      csp: { directives: { 'object-src': ['none'], 'base-uri': ['self'], 'frame-ancestors': ['none'] } },
    }),
  ],
  server: { host: '127.0.0.1' },
});
