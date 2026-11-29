export function url(section, params = {}) {
  const query = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value != null && value !== ''),
  );
  return `/desk/${section}${query.size ? `?${query}` : ''}`;
}

export function apiUrl(endpoint, params = {}) {
  const query = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value != null && value !== ''),
  );
  return `/api/${endpoint}${query.size ? `?${query}` : ''}`;
}

export async function api(endpoint, { params, body, bearer, signal } = {}) {
  const headers = new Headers();
  if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(apiUrl(endpoint, params), {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal,
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`The local runtime returned HTTP ${response.status}.`);
  }
  if (!response.ok)
    throw Object.assign(new Error(data.error || `The local runtime returned HTTP ${response.status}.`), {
      data,
      status: response.status,
    });
  return data;
}

export function fields(event) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}

export function readDraft(key) {
  try {
    return JSON.parse(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

export function saveDraft(key, value) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    /* The same command remains usable while storage is unavailable. */
  }
}

export async function command(endpoint, terms) {
  const key = `daiboon.command.${endpoint}.${terms.id || ''}`;
  const fingerprint = JSON.stringify(terms);
  const draft = readDraft(key);
  const body = draft?.fingerprint === fingerprint ? draft.body : { ...terms, token: crypto.randomUUID() };
  saveDraft(key, { fingerprint, body });
  const result = await api(endpoint, { body });
  saveDraft(key, null);
  return result;
}

export function words(value) {
  return String(value ?? '').replaceAll('_', ' ');
}

export function pretty(value) {
  const label = words(value);
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : 'Unknown';
}

export function stage(value) {
  return (
    {
      active: 'In service',
      awaiting_acceptance: 'Awaiting acceptance',
      ready: 'Ready to open',
      outage: 'Interrupted',
      recovered: 'Capital recovered',
      self_managed: 'Self-managed',
    }[value] || pretty(value)
  );
}

export function amount(value, grouping = true) {
  if (value == null) return '—';
  const n = BigInt(value);
  const abs = n < 0n ? -n : n;
  const fraction = String(abs % 1000000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  const main = abs / 1000000n;
  return `${n < 0n ? '−' : ''}${grouping ? main.toLocaleString('en-US') : main}${fraction ? `.${fraction}` : ''}`;
}

export function raw(value, positive = false) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value?.trim()))
    throw new Error('Enter an amount with up to six decimal places.');
  const [whole, fraction = ''] = value.trim().split('.');
  const result = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
  if (positive && result === 0n) throw new Error('Enter a positive amount.');
  return result.toString();
}

export function textDate(value) {
  if (value == null) return '—';
  const date = new Date(
    typeof value === 'number' && Math.abs(value) < 100_000_000_000 ? value * 1000 : value,
  );
  return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString();
}

export function download(name, value, mime = 'application/json') {
  const data = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const href = URL.createObjectURL(new Blob([data], { type: mime }));
  const link = Object.assign(document.createElement('a'), { href, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1500);
}

export function short(value) {
  if (!value) return '—';
  return value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

export async function personalSign(message, wallet) {
  const provider = window.ethereum;
  if (!provider)
    throw new Error(
      'A browser wallet is unavailable. Download the message and sign it with your own wallet.',
    );
  const [address] = await provider.request({ method: 'eth_requestAccounts' });
  if (address?.toLowerCase() !== wallet.toLowerCase())
    throw new Error('Select the wallet named in the instruction.');
  const hex =
    '0x' + Array.from(new TextEncoder().encode(message), (n) => n.toString(16).padStart(2, '0')).join('');
  return provider.request({ method: 'personal_sign', params: [hex, address] });
}
