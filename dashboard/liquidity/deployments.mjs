import { staticManagers } from '../indexer/manifest.mjs';

export const lensAddress = '0x0000001b173c3bbf3984d417d8614e3eed34865b';
export const lensCodeHash = '0x157a3174cbad65b8ff57b8fbf94253b58be07398593d7d677e4fd6051e16ca91';
export const deploymentGuide = 'https://developers.uniswap.org/docs/protocols/v4/deployments';
export const reservesGuide = 'https://developers.uniswap.org/docs/protocols/v4/guides/reading-pool-reserves';

// Manager runtime hashes and Lens deployment blocks checked against the
// official Uniswap deployments and finalized state on each listed chain.
// https://github.com/Uniswap/contracts/tree/main/deployments/json
const manager360e = '0xe4b2759e456c9c4ef763e3b4e257c5105e1ba283d7de8b131dd321197de794a4';
const manager8366 = '0xbd3881180b547f5fe817545743cfb4343e96b1bc6640dcd70c106b0066e95626';
const verifiedChains = new Map([
  [1, ['0x785f1014552b7ce7d5fb7d0c970ca60edee94fd00425d7ca21609acac7ce1293', 25526721, 'ETH']],
  [10, ['0xa17a06da5d39984d2a3ef2704e090496d7f3658a65fda0b81c5cd6e809e5c5e4', 154191495, 'ETH']],
  [56, ['0x48752321ee7abf0d2a17c30679df9a1ddd14dc75d28b26e2509b76396145a005', 109828117, 'BNB']],
  [130, ['0x0092eba5db5c7b4a3adbeb5708998d71bd09ad0ab2c299e66ea3f39075e1d249', 53233569, 'ETH']],
  [137, ['0xcfd0bc71e4f75b0c3e078e53baad950360d3e9f62b55c48b556f9de967aa80f7', 90184634, 'POL']],
  [143, ['0xf5d7a45765367807b101f825ec74004078c79bd96c621e481c608ee22f7336d4', 87574925, 'MON']],
  [196, [manager360e, 65212929, 'OKB']],
  [480, ['0xf7ed808dd26f0c8f932a4131d0efad5f13815e449cea577cf71c0f8b970fa47f', 32323146, 'ETH']],
  [999, ['0x7846a5013818d482274dd4895ff7a7190967ec6a4936fa071f3fbd48a7d2d5be', 45998732, 'HYPE']],
  [1868, [manager360e, 25423592, 'ETH']],
  [4217, ['0xa799e0b85df402e6122bf76fdd94a910b8c509fd882ce3c567e00f0ba020dfa7', 29959224]],
  [4326, ['0x4c5b091f4524e4fcefd7e6624d3adf00a51533fa7734b05858f4945b31bf43d9', 21249040, 'ETH']],
  [4663, [manager8366, 9043270]],
  [5042, [manager8366, 10157995]],
  [8453, ['0x83b2af6e9f3158defc2811cbcb0db71ecf8b2ba2abea39c39e370ac5c6f43eb6', 48596319, 'ETH']],
  [42161, [manager360e, 483563906, 'ETH']],
  [42220, ['0x3ed9587168a0fe70acc18971f52cba06f18bcd4b4b5ba2f0590b8c17b1c0cdca', 72081183, 'CELO']],
  [43114, ['0x0e5890635bcd695d35faa8275bbdbc24ac7bdae2ce7a16a351399549e107bc60', 90301259, 'AVAX']],
  [57073, [manager360e, 50483577, 'ETH']],
  [59144, ['0x5de29f367deb36abdc0a9ae57be7330f6204d6e2566f729d31b7b91fbe448556', 31359085, 'ETH']],
  [99901, ['0xbb5fb2091cfd38e71f56d14a2b6b5e71a22ac2b8e5881faa422ccf92b40df7a1', 256089]],
  [7777777, ['0x9c64a7cf5f0aad023399dcfb85558413d11af0e2d274396adb76132ef0b792a5', 48644094, 'ETH']],
]);

export function reserveDeployment(chainId) {
  const chain = verifiedChains.get(chainId);
  const manager = staticManagers.find((row) => row.chainId === chainId);
  if (!chain || !manager) return undefined;
  const [managerCodeHash, lensStart, nativeSymbol] = chain;
  return { manager: manager.address, managerCodeHash, lensStart, nativeSymbol, lensAddress, lensCodeHash };
}
