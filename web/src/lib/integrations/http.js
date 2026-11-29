export async function api(path, body, headers = {}) {
  const res = await fetch(
    '/api/' + path,
    body === undefined
      ? { headers }
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        },
  );
  const value = await res.json();
  if (!res.ok)
    throw Object.assign(
      new Error(value.error?.message ?? value.error ?? 'Request failed (' + res.status + ')'),
      { status: res.status },
    );
  return value;
}
export function companionHref(key, run) {
  const page = '/desk/' + (key === 'base' ? 'base' : 'conversion');
  if (!run?.url) return page;
  const src = new URL(run.url);
  const query = src.hash.split('?')[1] || src.search.slice(1);
  return page + (query ? '?' + query : '');
}
