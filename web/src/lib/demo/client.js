export async function demoRequest(action, values = {}, signal) {
  const response = await fetch('/api/demo/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(values),
    signal,
  });
  const body = await response.json();
  if (!response.ok) throw Error(body.error || 'The workspace could not complete this request.');
  return body;
}
export function amounts(input, decimals) {
  const value = String(input).trim();
  if (!/^\d+(?:\.\d+)?$/.test(value) || value.length > 100) throw Error('Enter a positive amount.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) throw Error('This token supports ' + decimals + ' decimal places.');
  const units = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (units <= 0n) throw Error('Enter an amount above zero.');
  return String(units);
}
export function display(value, decimals = 6, places = 6) {
  if (value === null || value === undefined || !/^[-]?\d+$/.test(String(value))) return '—';
  const n = BigInt(value),
    digits = (n < 0n ? -n : n).toString().padStart(decimals + 1, '0');
  const left = decimals ? digits.slice(0, -decimals) : digits;
  const fraction = decimals ? digits.slice(-decimals).slice(0, places).replace(/0+$/, '') : '';
  return (n < 0n ? '−' : '') + left.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '');
}
export const short = (value) =>
  typeof value === 'string' && value.startsWith('0x')
    ? value.slice(0, 7) + '…' + value.slice(-5)
    : value || '—';
export function readProviders(add) {
  const seen = new Set();
  function register(info, provider) {
    if (!provider?.request || seen.has(provider)) return;
    seen.add(provider);
    add({ id: info.rdns || info.name || info.uuid, name: info.name, provider });
  }
  const listener = (e) => {
    if (e.detail?.info) register(e.detail.info, e.detail.provider);
  };
  window.addEventListener('eip6963:announceProvider', listener);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  if (window.ethereum) register({ uuid: 'browser', name: 'Browser wallet' }, window.ethereum);
  return () => window.removeEventListener('eip6963:announceProvider', listener);
}
export async function selectWalletNetwork(provider, env) {
  const chainId = '0x' + Number(env.chainId).toString(16);
  if (BigInt(await provider.request({ method: 'eth_chainId' })) === BigInt(chainId)) return;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (e) {
    if (Number(e.code) !== 4902) throw e;
    const rpc = env.mode === 'live' ? 'https://sepolia.base.org' : new URL(env.rpcPath, location.origin).href;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: env.label,
          nativeCurrency: { name: 'Test Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [rpc],
          ...(env.mode === 'live' ? { blockExplorerUrls: ['https://sepolia.basescan.org'] } : {}),
        },
      ],
    });
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  }
  if (BigInt(await provider.request({ method: 'eth_chainId' })) !== BigInt(chainId))
    throw Error('The wallet is on another network.');
}
