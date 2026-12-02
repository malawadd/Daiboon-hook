# Daiboon contracts

## Base Sepolia deployment

Base Sepolia testnet · Chain ID `84532`. The shared dBA/dUSD market uses the V14 `MandateHook`. Each new market created through `IssuerMarketFactory.deployAndRegister` receives its own hook and issuer vault.

### Shared dBA/dUSD market

| Contract | Address |
| --- | --- |
| MandateHook | [`0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0`](https://base-sepolia.blockscout.com/address/0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0) |
| IssuerVault | [`0x86e40beb5Ef268d1Dbe47A2b1cA9Ad9807280058`](https://base-sepolia.blockscout.com/address/0x86e40beb5Ef268d1Dbe47A2b1cA9Ad9807280058) |
| ServiceEscrow | [`0x10bBA39167F0735CA704d416393E8E97cDb03ec8`](https://base-sepolia.blockscout.com/address/0x10bBA39167F0735CA704d416393E8E97cDb03ec8) |
| dBA · LaunchAsset | [`0xAf522F197CE29fDC5793E3971c1d70a3445A15cd`](https://base-sepolia.blockscout.com/address/0xAf522F197CE29fDC5793E3971c1d70a3445A15cd) |
| dUSD · DemoERC20 | [`0xB2681301d88FC524F7533E496e82Aa05beC77F11`](https://base-sepolia.blockscout.com/address/0xB2681301d88FC524F7533E496e82Aa05beC77F11) |

**Pool ID** · `0x2f96cb660fccab3c4fbc99f9c149dcb9833186fac80fe1b3cd02503902d08a57`

The pool lives in the Uniswap v4 PoolManager below. Its pool key uses dBA as currency0, dUSD as currency1, the dynamic fee flag (`0x800000`), tick spacing `60` and the hook above. [Pool initialization receipt](https://base-sepolia.blockscout.com/tx/0x3c14c87b82f8475746933670c3384e2d0a7241bbe81f74c199c214f0a4781848)

### Infrastructure

| Contract | Address |
| --- | --- |
| Uniswap v4 PoolManager | [`0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`](https://base-sepolia.blockscout.com/address/0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408) |
| IssuerMarketFactory · registers new issuer markets | [`0x0A773f0901BcA74d1CB59871658f1e701D063BDF`](https://base-sepolia.blockscout.com/address/0x0A773f0901BcA74d1CB59871658f1e701D063BDF) |
| IssuerVaultDeployer · used by IssuerMarketFactory | [`0x35a36d2Ce0572D846106e94aCF85b5d82b160079`](https://base-sepolia.blockscout.com/address/0x35a36d2Ce0572D846106e94aCF85b5d82b160079) |
| OperatorRegistry | [`0x868530c2f383c681E9c2b6D5683D1d932470F6e9`](https://base-sepolia.blockscout.com/address/0x868530c2f383c681E9c2b6D5683D1d932470F6e9) |
| HookFactory · deployed the shared market’s hook | [`0xc339Cd930cFaa2aeef9003e24aD747cE8b4155EA`](https://base-sepolia.blockscout.com/address/0xc339Cd930cFaa2aeef9003e24aD747cE8b4155EA) |
| DemoSwapRouter | [`0x2dFDa293daF2F4525E9e1Aba120321254E56844a`](https://base-sepolia.blockscout.com/address/0x2dFDa293daF2F4525E9e1Aba120321254E56844a) |
| MarketLens | [`0xdC1F0E1F29aAd2D9d42d823fBe0d30A1D2B50ab2`](https://base-sepolia.blockscout.com/address/0xdC1F0E1F29aAd2D9d42d823fBe0d30A1D2B50ab2) |

The [public deployment manifest](../demo-network/base-sepolia.json) records the pool key, contract addresses, runtime bytecode hashes and receipts. See the [contract integration guide](docs/SECURITY_AND_INTEGRATION.md) for authority, funding and settlement rules.
