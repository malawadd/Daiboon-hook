# Daiboon

Daiboon is a local platform for commissioning and operating issuer-funded Uniswap v4 markets. The issuer funds inventory and service compensation separately, appoints a liquidity provider, and can activate a standby provider and recover assets. The hook enforces a net quote-outflow limit at the pool.

This release runs on loopback Anvil chain 31337 with synthetic assets. The issuer service trusts the local desktop user. The runtime holds disposable test keys in its data directory.

## Run the app

Use Python 3.12 and Node.js 22 or later. Run `python operator-desk/server.py` and open the portfolio URL printed by the server. The app can acquire pinned Anvil if it is unavailable. Set `--anvil` to use an installed executable, `--port` to choose a listener port, or `--data-dir` to choose a private workspace. On Windows, use `py -3.12` to select Python 3.12.

## Tests

- App unit tests run with `python -m unittest discover -s operator-desk/tests`.
- For Solidity, run `npm ci --ignore-scripts --prefix contracts` and `npm --prefix contracts test`. The lockfile includes the platform-specific Foundry binaries as optional dependencies.
- The separate supplier-wallet lifecycle runs with `python commissioning-runtime/tests/provider.py`. Pass `--anvil` if needed.
- Install Playwright and use `python operator-desk/product-review/check_product.py --chromium PATH --out browser-result.json` for the browser acceptance suite.

## Technical documentation

- [Architecture](docs/architecture.md)
- [HTTP interfaces](docs/http-api.md)
- [Contract security and integration](contracts/docs/SECURITY_AND_INTEGRATION.md)
- [Dependency notices](THIRD-PARTY-NOTICES.md)
