import { error } from '@sveltejs/kit';
export function desktop() {
  const services = globalThis[Symbol.for('daiboon.desktop')];
  if (!services) error(503, 'Start the local services with npm run dev from the repository root.');
  return services;
}
export function surfaceFor(host) {
  const { ports, origins, staging } = desktop();
  if (staging) {
    for (const [role, origin] of Object.entries(origins)) if (new URL(origin).host === host) return role;
    error(403, 'Unknown workspace host.');
  }
  for (const [role, port] of Object.entries(ports)) {
    if (host === '127.0.0.1:' + port || host === 'localhost:' + port) return role;
  }
  error(403, 'Unknown workspace host.');
}
export function nativeURL(value, runtime, origins) {
  if (typeof value !== 'string' || !value.startsWith('http://')) return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  for (const role of ['supplier', 'trader']) {
    if (runtime.urls[role] && url.origin === new URL(runtime.urls[role]).origin) {
      return origins[role] + url.pathname + url.search + url.hash;
    }
  }
  return value;
}
export function mapLinks(value, runtime, origins) {
  if (Array.isArray(value)) return value.map((x) => mapLinks(x, runtime, origins));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, mapLinks(v, runtime, origins)]));
  }
  return nativeURL(value, runtime, origins);
}
