# Third-party notices and provenance

The desktop includes Svelte, SvelteKit, Vite, the Convex client, JOSE, Lucide icons, and locally served Instrument Sans, Instrument Serif and IBM Plex Mono. The npm lockfile identifies the installed versions. The font packages include their SIL Open Font License files. Lucide provides its license in the installed package.

The interactive market graph uses Svelte Flow under the MIT license and the elkjs layout worker under the upstream EPL-2.0 OR GPL-3.0-or-later terms. Both packages include their notices with the installed sources. [Svelte Flow](https://github.com/xyflow/xyflow) · [elkjs](https://github.com/kieler/elkjs)

The V14 runtime and evidence bundle retains the release's notices and license files. Its per-file SHA-256 manifest identifies the exact source used. The desktop's Base request tracker is adapted from the archived external-integrations workbench. Its role and API guides preserve the corresponding V14 guide content. See [V14 runtime provenance](runtime-v14/README.md).

The MIT license in this folder applies to the original prototype materials. It does not relicense third-party dependencies, published source material, trademarks, names or externally linked documents.

## Contract dependencies

The canonical Uniswap v4 core dependency is pinned at `@uniswap/v4-core` version 1.0.2 in `contracts/package-lock.json`. Its repository uses file-specific licensing, including the Business Source License 1.1 for relevant core code and other licenses for particular interfaces or libraries. Review the exact installed package files and upstream license before a production or commercial deployment. This package's MIT label must not be read as overriding those conditions.

Upstream: [Uniswap v4 core](https://github.com/Uniswap/v4-core).

Foundry tool packages are pinned at 1.7.1 and identify MIT or Apache-2.0 licensing. Solidity compiler tooling is pinned at 0.8.26 and has its own upstream licensing. ethers is pinned at 6.16.0 and uses the MIT license. Exact transitive dependencies and integrity hashes are in the lockfile. Dependencies are installed on demand and are not bundled as `node_modules` in the repository.

Upstream: [Foundry](https://github.com/foundry-rs/foundry), [Solidity](https://github.com/ethereum/solidity), [ethers](https://github.com/ethers-io/ethers.js).
