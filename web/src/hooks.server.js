import { json, redirect } from '@sveltejs/kit';
import { desktop, surfaceFor } from '#lib/server/host.js';

const kitBootstrap = /(<script(?:\s[^>]*)?>\s*\{\s*__sveltekit_[\w$]+\s*=\s*\{[^<]*?const element = document\.currentScript\.parentElement;\s*)import\(("[^"\r\n]+")\)(?=\.then\()/;

// This self-contained function runs in the browser before the dossier hydrates.
function readableDocument(){
  return new Promise(done=>{
    if(!globalThis.PerformanceObserver?.supportedEntryTypes.includes('paint') ||
        performance.getEntriesByName('first-contentful-paint').length){done();return;}
    const watcher=new PerformanceObserver(list=>{
      if(list.getEntriesByName('first-contentful-paint').length)finish();
    });
    function finish(){watcher.disconnect();clearTimeout(timer);done();}
    const timer=setTimeout(finish,800);
    watcher.observe({type:'paint',buffered:true});
  });
}

function startDossierAfterPaint({ html }) {
  // SSR supplies working evidence links. Start the router after visible text
  // reaches the screen, including on devices with a slow first paint.
  return html.replace(kitBootstrap, (_bootstrap, prefix, entry) =>
    `${prefix}(${readableDocument.toString()})().then(() => import(${entry}))`);
}

const legacy = {
  'guide.html': 'guide',
  'integrate.html': 'api-guide',
  'platform.html': 'portfolio',
  'welcome.html': 'portfolio',
  'commissioning.html': 'commission',
  'operations.html': 'operations',
  'providers.html': 'providers',
  'templates.html': 'templates',
  'evaluation.html': 'evaluation',
  'activity.html': 'activity',
  'finance.html': 'finance',
  'buyer-trial.html': 'trials',
  'issuer-wallet.html': 'issuer-wallet',
  'trade.html': 'trade',
  'wallet-trade.html': 'wallet',
  'supplier.html': 'supplier',
  'market-rights.html': 'rights',
  'integrations.html': 'integrations',
  'resources.html': 'resources',
  'index.html': 'conversion',
};
export async function handle({ event, resolve }) {
  const { url, request } = event;
  const surface = surfaceFor(url.host);
  event.locals.surface = surface;
  const path = url.pathname;
  const services = desktop();
  if (services.dashboardOnly) {
    const managesEdition=request.method==='POST' && (path==='/api/dashboard' ||
      (path==='/dashboard' && url.searchParams.has('/edition')));
    if (!['GET','HEAD'].includes(request.method) && !managesEdition) return new Response('This dashboard route is read-only.', {status:405, headers:{Allow:'GET, HEAD'}});
    if (path === '/') redirect(307, '/dashboard' + url.search);
    if (path === '/demo' || path.startsWith('/desk/')) {
      const origin=path==='/demo'?services.demoOrigin:services.deskOrigin;
      return Response.redirect(new URL(path + url.search, origin || services.deskOrigin),307);
    }
    if (path.startsWith('/api/') && path !== '/api/dashboard') return new Response('Unavailable in Dashboard', {status:404});
    if (path.startsWith('/wallet-rpc/')) return new Response('Unavailable in Dashboard', {status:404});
  }
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (
    (path.startsWith('/api/') || request.method !== 'GET') && !/^\/wallet-rpc\/[0-9a-f]{64}$/.test(path) &&
    (site === 'cross-site' || (origin && origin !== url.origin))
  )
    return json({ error: 'Cross-origin access refused.' }, { status: 403 });
  if (surface !== 'issuer' && path.startsWith('/desk/')) {
    const sections = surface === 'supplier' ? ['supplier','history'] : ['trade', 'wallet','history'];
    if (!sections.includes(path.slice(6)))
      return new Response('This workspace is restricted to its own role.', { status: 403 });
  }
  const short = path.slice(1);
  if (surface === 'issuer' && ['/desk/trade', '/desk/wallet', '/desk/supplier'].includes(path))
    return Response.redirect(
      desktop().origins[path === '/desk/supplier' ? 'supplier' : 'trader'] + path + url.search,
      307,
    );
  if (request.method === 'GET' && Object.hasOwn(legacy, short)) {
    const role = ['supplier.html'].includes(short)
      ? 'supplier'
      : ['trade.html', 'wallet-trade.html'].includes(short)
        ? 'trader'
        : 'issuer';
    if (surface !== 'issuer' && surface !== role)
      return new Response('Unavailable on this portal', { status: 403 });
    const destination = '/desk/' + legacy[short] + url.search;
    if (surface !== role) return Response.redirect(desktop().origins[role] + destination, 307);
    redirect(307, destination);
  }
  // The dossier is already complete in the HTML. Keep initial network and
  // compilation priority on its styles while the normal client boot loads.
  const dossierDocument = !event.isDataRequest && path === '/dashboard' && ['hook','dossier'].includes(url.searchParams.get('view'));
  const response = await resolve(event, dossierDocument ? {
    preload: ({ type }) => type === 'css',
    transformPageChunk: startDossierAfterPaint,
  } : undefined);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-frame-options', 'DENY');
  const pinnedRead=services.dashboardOnly && request.method==='GET' && url.searchParams.has('snapshot');
  if(!(pinnedRead&&path==='/api/dashboard'&&response.headers.has('cache-control'))){
    response.headers.set('cache-control',pinnedRead&&dossierDocument&&response.ok?'private, no-cache':'no-store');
  }
  return response;
}
