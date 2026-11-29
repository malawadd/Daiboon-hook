// Keep historical sources intact. Resolve their two runtime dependencies from this release.
export async function resolve(specifier, context, next) {
  if (specifier === 'ethers') return {url:new URL('./vendor/ethers-6.16.0.mjs',import.meta.url).href,shortCircuit:true};
  if (specifier === './evm.mjs' && context.parentURL?.endsWith('/contracts/scripts/network.mjs')) {
    return {url:new URL('./artifacts.mjs',import.meta.url).href,shortCircuit:true};
  }
  return next(specifier,context);
}
