# Dependency and license record

Recorded on 22 November 2026 from the installed pinned packages, package lock and executed compiler. `npm ci` uses the exact dependency graph and tarball integrity hashes in `package-lock.json`. Install the lockfile dependencies before building or testing the Solidity contracts.

## Direct dependencies

- `@uniswap/v4-core` 1.0.2. Published tarball: `https://registry.npmjs.org/@uniswap/v4-core/-/v4-core-1.0.2.tgz`. Integrity: `sha512-X15Tm2wWd+USAzEExMbo+g9naA6QN6mPgWm0MzDwRNlOfaNlepfUpSyt9RSrUfEODspwbyWbcLg6t5nwc/e7lg==`. Actual canonical `PoolManager` implementation is compiled and used in tests and the demo. This record identifies a published package revision, not an asserted Git commit.
- `@foundry-rs/forge` 1.7.1 and `@foundry-rs/anvil` 1.7.1. Actual Forge reports commit `4072e48705af9d93e3c0f6e29e93b5e9a40caed8`, dist build dated 8 May 2026. Platform-native optional dependencies are pinned by the lock. Foundry package license: MIT OR Apache-2.0.
- Solidity 0.8.26. Foundry uses its native compiler for the configured version; the npm `solc` package is also pinned to 0.8.26 but is not the executable used by `forge build`. Compiler settings: Cancun EVM, optimizer enabled with 200 runs, via IR, metadata bytecode hash disabled. The native compiler is fetched by Foundry if absent.
- `ethers` 6.16.0, MIT. Used for ABI encoding, deployments, mined receipts, chain reads and CREATE2 calculation.
- `solc` npm package 0.8.26, whose package metadata states MIT. It is not a replacement for the native compiler provenance above; the Solidity project includes separately licensed components.

The upstream v4 package includes `forge-std` 1.9.3, Apache-2.0 OR MIT, and `solmate` 6.2.0, AGPL-3.0-only in their package metadata. Tests use the included forge-std. Canonical core imports Solmate `Owned.sol`, whose source header states AGPL-3.0-only. These files retain their own licenses.

## License boundaries

The project-authored source files under `src/` carry MIT headers. The accompanying `LICENSE` applies to that original project code. It does not relicense upstream core, libraries, tooling or generated combinations of their code.

The pinned v4 package declares BUSL-1.1. Its `PoolManager.sol` carries BUSL-1.1, while many interfaces, types and utility libraries carry MIT. The package includes separate BUSL and MIT notices. The supplied BUSL text specifies a change date of the earlier of 15 June 2027 or the date specified through `v4-core-license-date.uniswap.eth`, and names MIT as the change license. That is a statement of the pinned license text, not verification of current ENS overrides or legal advice about a planned deployment. Production use and modification must be evaluated against the exact current grants and applicable files before a pilot.

Copies of the installed v4 BUSL/MIT notices, forge-std notices and Solmate license are kept in `third-party-licenses/`. Source headers and the upstream packages remain the authoritative scope for each file. No upstream code has been relabelled as project-owned.

## Reproducibility evidence

The [runtime manifest](../commissioning-runtime/artifacts/manifest.json) pins the local deployment artifacts, Solidity source hashes, compiler settings and lockfile. The Solidity test runner uses the native binaries from the pinned optional dependencies.

Primary sources: the pinned package files, [Uniswap v4 source](https://github.com/Uniswap/v4-core), [Foundry source](https://github.com/foundry-rs/foundry), [forge-std](https://github.com/foundry-rs/forge-std), [Solmate](https://github.com/transmissions11/solmate), [ethers](https://github.com/ethers-io/ethers.js) and [Solidity](https://github.com/ethereum/solidity).
