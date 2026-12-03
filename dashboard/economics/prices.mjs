import { decodeWords } from './events.mjs';
import { BASE, ZERO_ADDRESS } from './profiles.mjs';

const eth = { address: '0x50015f8b17fb2c290dde41fdc246ed0dcee93a8b', decimals: 8, heartbeat: 1200 };
const usdc = { address: '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b', decimals: 8, heartbeat: 86400 };
const feeds = new Map([
  [ZERO_ADDRESS, eth],
  ['0x4200000000000000000000000000000000000006', eth],
  ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', usdc],
]);
const directory = 'https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json';

function feedFor(fact) {
  return fact.chainId === BASE ? feeds.get(fact.asset) : null;
}

function priceKey(feed, observedAtBlock) {
  return `${feed.address}:${observedAtBlock}`;
}

export function priceRequests(facts) {
  const requests = new Map();
  for (const fact of facts) {
    const feed = feedFor(fact);
    if (!feed || fact.blockNumber <= 0) continue;
    const observedAtBlock = fact.blockNumber - 1;
    requests.set(priceKey(feed, observedAtBlock), { feed: feed.address, observedAtBlock });
  }
  return [...requests.values()];
}

export function valueFacts(facts, rows) {
  const observed = new Map(rows.map(row => [`${row.feed}:${row.observedAtBlock}`, row]));
  return facts.map(fact => {
    const feed = feedFor(fact);
    const noPrice = reason => ({ ...fact, priceStatus: 'unpriced', priceReason: reason, estimatedUsdMicros: null });
    if (!feed || !Number.isInteger(fact.decimals)) return noPrice(!feed ? 'No approved USD feed for this asset.' : 'Token decimals are unavailable.');
    const row = observed.get(priceKey(feed, fact.blockNumber - 1));
    const result = decodeWords(row?.rawRound, 5);
    if (!result) return noPrice('No historical price observation.');
    const [id, raw, , time] = result;
    const roundId = BigInt(id);
    const answer = BigInt.asIntN(256, BigInt(raw));
    const updatedAt = Number(BigInt(time));
    if (roundId <= 0n || answer <= 0n || !Number.isSafeInteger(updatedAt) || updatedAt <= 0 || updatedAt > fact.timestamp || fact.timestamp - updatedAt > feed.heartbeat) {
      return noPrice('The historical price round is outside its freshness window.');
    }
    const micros = BigInt(fact.amountRaw) * answer * 1_000_000n / (10n ** BigInt(fact.decimals + feed.decimals));
    return {
      ...fact, priceStatus: 'priced', estimatedUsdMicros: micros.toString(),
      valuation: { source: 'Chainlink', sourceUrl: directory, feed: feed.address, roundId: roundId.toString(),
        answerRaw: answer.toString(), decimals: feed.decimals, updatedAt, observedAtBlock: row.observedAtBlock, blockHash: row.blockHash },
    };
  });
}
