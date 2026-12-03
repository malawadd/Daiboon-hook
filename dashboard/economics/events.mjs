export const topic = {
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  claimsTransfer: '0x1b3d7edb2e9c0b0e7c525b20aaaef0f5940d2ed71663c7d39266ecafac728859',
  v4Claim: '0x175b790d44599ca70432cc8d1406504cb3a28fc13ff995c06dde6663412b211a',
  credited: '0x4e45da441832cf53bdaa69235704fc0575e68210f459ee1562911024b12967d5',
  claimed: '0x913c992353dc81b7a8ba31496c484e9b6306bd2f6c509a649a38fdf5e1c953b2',
  protocol: '0xa8e5f10720dcc74587794e3bb86fc91e3f57eeae69c881ca974d1074f3bbc5ab',
  antisnipe: '0x29ce04680dc74f3cf2247540b5215441b2dcadad2a033086327f6cdc9dc77a82',
  creator: '0x05a13effdcee25886a79b711b2d8d68cd0e07dbe24a5510dcf650ceed2428ec1',
  dividend: '0xe1f7f02122be0548d950b11a4fb353581002bedfd508c77f5d0d718bdda4bc50',
  redirected: '0xb7815cb52ad6a6140d84957f9a01648a7b63ddce54ddde16b0c1d7ea2224da88',
  burn: '0x3d75951c5d4157736c9c8e6eacbf3945c732ff8b47957006293615e5f9b4fa20',
  integrator: '0x8393e6138943b45cb1de2c95eb729b622f2765bb269c30dcf9f82d23005dbfd3',
  flaunchDistributed: '0xc7241a69d3660bdfe5f36bdcca3b2da1fe8844366e46adb58be95171ab0665ad',
  flaunchDeposit: '0xc95ddcaddf83340b68d0d44c01b1703f5d28d0611a3fd87e69d79ba7e2ac21d3',
  flaunchBidWallDeposit: '0xa5f00d866fe48379f7d8a625ccea2f92572b5cbd3f234591dfa4c7f845836fd0',
  flaunchWithdrawal: '0x342e7ff505a8a0364cd0dc2ff195c315e43bce86b204846ecd36913e117b109e',
  flaunchReferral: '0x3ca4a7850462c23d5854e8b3e852626beb21b37354c670c0135ab46f0c4bdc31',
};

export const v5Credits = new Map([
  [topic.protocol, ['ProtocolFeeCredited', 'hook-fee-accrued', 'project-protocol']],
  [topic.antisnipe, ['AntiSnipeFeeCredited', 'hook-fee-accrued', 'project-protocol']],
  [topic.creator, ['CreatorTaxCredited', 'creator-accrued', 'creator']],
  [topic.dividend, ['DividendTaxCredited', 'dividend-accrued', 'dividend']],
  [topic.redirected, ['DividendTaxRedirected', 'hook-fee-accrued', 'project-protocol']],
  [topic.burn, ['BurnTaxCredited', 'burn-accrued', 'burn']],
  [topic.integrator, ['IntegratorTaxCredited', 'integrator-accrued', 'integrator']],
]);

export function decodeWords(data, count) {
  if (typeof data !== 'string' || !/^0x(?:[0-9a-f]{64})*$/i.test(data)) return null;
  const result = data.slice(2).match(/.{64}/g) ?? [];
  return result.length === count ? result.map(word => `0x${word}`.toLowerCase()) : null;
}

export function addressWord(value) {
  return /^0x0{24}[0-9a-f]{40}$/.test(value ?? '') ? `0x${value.slice(-40)}` : null;
}

export function topicWord(value) {
  return /^0x[0-9a-f]{64}$/.test(value ?? '') ? value : null;
}

export function parseLog(log) {
  if (log.removed || !/^0x[0-9a-f]+$/i.test(log.logIndex) || !Number.isSafeInteger(Number(log.logIndex))
    || !/^0x[0-9a-f]{40}$/i.test(log.address) || !Array.isArray(log.topics)
    || !log.topics.every(value => /^0x[0-9a-f]{64}$/i.test(value)) || !/^0x(?:[0-9a-f]{2})*$/i.test(log.data)) return null;
  const topics = log.topics.map(value => value.toLowerCase());
  return { ...log, address: log.address.toLowerCase(), index: Number(log.logIndex), signature: topics[0], topics };
}

export function logEvidence(log, event) {
  return { address: log.address, logIndex: log.index, topic0: log.signature, event, topics: log.topics, data: log.data };
}
