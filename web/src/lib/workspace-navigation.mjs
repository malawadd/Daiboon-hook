export const workspaces = {
  issuer: { surface: 'issuer', home: 'portfolio', label: 'Issuer desk' },
  supplier: { surface: 'supplier', home: 'supplier', label: 'Supplier desk' },
  trader: { surface: 'trader', home: 'trade', label: 'Trading' },
  wallet: { surface: 'trader', home: 'wallet', label: 'Customer wallet' },
};
export const workspaceNavigationKey = Symbol('Workspace navigation');

const issuerSections = new Set([
  'portfolio',
  'market',
  'commission',
  'operations',
  'providers',
  'templates',
  'evaluation',
  'finance',
  'activity',
  'trials',
  'queue',
  'issuer-wallet',
  'integrations',
  'rights',
  'conversion',
  'base',
  'resources',
  'connections',
  'guide',
  'api-guide',
]);
const storagePrefix = 'daiboon.return.';
const marketPattern = /^[0-9a-f]{32}$/;

export function marketId(value) {
  return typeof value === 'string' && marketPattern.test(value) ? value : null;
}

export function workspaceAt(surface, section) {
  return surface === 'trader' && section === 'wallet' ? 'wallet' : surface;
}

export function sourceWorkspace(query, current) {
  const source = query.get('from');
  return source !== current && Object.hasOwn(workspaces, source) ? source : null;
}

export function workspaceHref(origins, current, target, source, id) {
  const destination = workspaces[target];
  const currentSurface = workspaces[current].surface;
  const external = currentSurface !== destination.surface;
  const returning = target === source;
  const query = new URLSearchParams();
  let section = destination.home;
  if (returning) {
    if (target === 'issuer' && marketId(id)) {
      section = 'market';
      query.set('id', id);
    }
    query.set('resume', target);
  } else {
    if (destination.surface === 'trader' && marketId(id)) query.set('id', id);
    if (source || external) query.set('from', source ?? current);
  }
  return (
    (external ? origins[destination.surface] : '') + '/desk/' + section + (query.size ? '?' + query : '')
  );
}

export function carryWorkspaceSource(params, current) {
  const source = sourceWorkspace(params, current);
  return source ? { from: source } : {};
}

export function supplierInviteHref(value) {
  const destination = new URL(value);
  destination.searchParams.set('from', 'issuer');
  return destination.href;
}

export function sessionWorkspaceStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function returnPath(workspace, url) {
  const section = url.pathname.match(/^\/desk\/([a-z-]+)$/)?.[1];
  if (
    !section ||
    (workspace === 'issuer' ? !issuerSections.has(section) : section !== workspaces[workspace].home)
  )
    return null;
  const query = new URLSearchParams(url.search);
  // Retain role-local UI state. A wallet or invitation fragment never leaves its page.
  query.delete('resume');
  query.delete('from');
  query.delete('tour');
  if (workspace === 'supplier') return url.pathname;
  return url.pathname + (query.size ? '?' + query : '');
}

export function rememberWorkspace(storage, current, url) {
  const path = returnPath(current, url);
  if (!path) return;
  try {
    storage?.setItem(storagePrefix + current, path);
  } catch {
    // Configured portal links remain usable when storage is disabled.
  }
}

export function resumeWorkspace(storage, current, url) {
  if (url.searchParams.get('resume') !== current) return null;
  let saved;
  try {
    saved = storage?.getItem(storagePrefix + current);
  } catch {
    // Use the role's current landing page.
  }
  if (saved?.startsWith('/') && !saved.startsWith('//')) {
    const candidate = new URL(saved, url.origin);
    if (candidate.origin === url.origin) {
      const path = returnPath(current, candidate);
      if (path) return path;
    }
  }
  return returnPath(current, url) ?? '/desk/' + workspaces[current].home;
}
