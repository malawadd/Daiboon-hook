export const addresses = {
  weth: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  manager: '0x000000000004444c5dc75cb358380d2e3de08a90',
  router: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af',
  permit2: '0x000000000022d473030f116ddee9f6b43ac78ba3',
  v3Factory: '0x1f98431c8ad98523631ae4a59f267346ea31f984',
  safeFactory: '0xa6b71e26c5e0845f74c812102ca7114b6a896ab2',
  safeSingleton: '0xd9db270c1b5e3bd161e8c8503c55ceabee709552',
  v3Positions: '0xc36442b4a4522e871399cd717abdd847ab11fe88',
};

const flt = {
  label: 'FLT/WETH', asset: '0x236501327e701692a281934230af0b6be8df3353',
  pool: '0x983b92ea1f0a20844466f3e4bb988c1de145293e', fee: 10000,
  funding: '0x9c8c37d83804ea34c67ea6566fea88484ef4e00607adb3ab7a362b61dbda3312',
  publicSwap: '0xb66f3d3e72865ea2a42ff1c29d84e2ae188df02d6d6ff7d1aab4d111de9cc82c',
  acquisitionInput: '0.2',
};

export const profiles = {
  fluence: {
    label: 'Fluence DAO', block: 22020616,
    hash: '0x9f79f6927a50427a6205a7893893284b8ce50acbf633badf11ed251329530fc6',
    treasury: '0x7f629403fdcc02ad83aa5debd1d4b1548982afac', threshold: 2, owners: 4,
    quote: addresses.weth, seedETH: '2', launchQuote: '0.02', retainer: '0.001',
    launches: [flt, { ...flt, label: 'FLT/WETH repeat' }],
  },
  vitadao: {
    label: 'VitaDAO', block: 26530214,
    hash: '0x75fa577362d7165e757d33188408b864dc0e66a76d0cf28e145a9904155d1554',
    treasury: '0xf5307a74d1550739ef81c6488dc5c7a6a53e5ac2', threshold: 3, owners: 4,
    quote: '0x81f8f0bb1cb2a06649e51913a151f0e7ef6fa321', seedETH: '0.02', launchQuote: '5', retainer: '0.5',
    quoteAcquisitionPool: '0xcbcc3cbad991ec59204be2963b4a87951e4d292b', quoteAcquisitionFee: 10000,
    launches: [
      {
        label: 'VITA-FAST/VITA', asset: '0x6034e0d6999741f07cb6fb1162cbaa46a1d33d36',
        pool: '0x9263a956c4186d0527c317cedbea6f8925297db0', fee: 10000, acquisitionInput: '60',
        funding: '0x50a19835bd2f63d7744d7977bdbeee692280ba5ee15048ccb7217a8c74a2f37c', position: 855492,
        publicSwap: '0x012d4a855ee34999ffed62f8812e55aaf796448e6dada792fdabd3051309ab20',
      },
      {
        label: 'VITARNA/VITA', asset: '0x7b66e84be78772a3afaf5ba8c1993a1b5d05f9c2',
        pool: '0xa28b1854a654e35e94d51ea2f4f34208d9ba79a2', fee: 10000, acquisitionInput: '60',
        funding: '0xddedebb60f8a455edae90fc24e1c36ac176a3173211e5de0d9752adf2f59c8ef', position: 895241,
        publicSwap: '0xc6d65de28f5ef5b6adde6f8906efc1f1d8a7a71048129810f4f4ded326d6f316',
      },
    ],
  },
};
