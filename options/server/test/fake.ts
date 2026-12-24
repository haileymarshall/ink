/**
 * Stands in for the network and for Nado, so that failures can be staged. Import this before anything from ../src.
 * No request leaves the machine and the key is random.
 */
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, parseTransaction } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";

export const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const [DESK, BETS, HUB] = [A(0xd1), A(0xc1), A(0xb0b)];
const key = generatePrivateKey();
Object.assign(process.env, {
  OPERATOR_KEY: key, DESK_ADDRESS: DESK, CHALLENGES_ADDRESS: BETS, OLD_DESK_ADDRESS: "", QUOTER_KEY: "", HEDGE_KEY: "",
  RPC_URL: "http://rpc.invalid", NADO_GATEWAY: "http://gateway.invalid/v1", NADO_ARCHIVE: "http://archive.invalid/v1",
});
const me = privateKeyToAddress(key);

export const world = {
  nadoDown: false, stale: 0, archiveCalls: 0, chainNow: Math.floor(Date.now() / 1000), price: {} as Record<number, number>,
  options: [] as any[], challenges: [] as any[], rounds: new Map<string, { price: bigint; at: number }[]>(),
  sent: [] as { fn: string; args: any[] }[], position: 0n, orders: 0, fill: 1,
};
const { deskAbi, challengesAbi, feedAbi, hubAbi } = await import("../src/abi.ts");
const { MARKETS } = await import("../src/config.ts");
export const feedOf = (i: number) => A(0x1000 + i);
const x18 = (n: number) => String(BigInt(Math.round(n * 1e9)) * 10n ** 9n);

function read(to: string, data: any): any {
  const abi: any = { [DESK]: deskAbi, [BETS]: challengesAbi, [HUB]: hubAbi }[to] ?? feedAbi;
  const { functionName, args } = decodeFunctionData({ abi, data }) as any;
  const i = Number(args?.[0] ?? 0);
  const round = (n: number) => { const r = world.rounds.get(to)![n - 1]; return [BigInt(r ? n : 0), r?.price ?? 0n, BigInt(r?.at ?? 0), BigInt(r?.at ?? 0), 1n]; };
  const answers: Record<string, () => unknown> = {
    usd: () => A(0xe), quoter: () => me, owner: () => me, hub: () => HUB, paused: () => false, marketCount: () => BigInt(MARKETS.length),
    markets: () => (to === DESK ? [feedOf(i), 7200, 7200, false, true] : [feedOf(i), 600, true]),
    freeReserve: () => 50_000_000_000n, locked: () => 0n, dailyUse: () => [0n, 0n],
    limits: () => [3600, 1036800, 200, 6, 1_000_000_000n, 25_000_000_000n, 25_000_000_000n, 2_500_000_000n],
    optionCount: () => BigInt(world.options.length), getOption: () => world.options[i], settlementPrice: () => 0n, cashedOut: () => 0n, payoutAt: () => 0n, settle: () => 0n,
    challengeCount: () => BigInt(world.challenges.length), getChallenge: () => world.challenges[i], minStake: () => 1_000_000n, maxStake: () => 500_000_000n, feeBps: () => 0,
    latestRoundData: () => round(world.rounds.get(to)!.length), getRoundData: () => round(i),
  };
  return answers[functionName] ? encodeFunctionResult({ abi, functionName, result: answers[functionName]() as any }) : "0x";
}

function rpc({ method, params: p = [] }: any): any {
  const hash = `0x${"1".repeat(64)}`;
  switch (method) {
    case "eth_chainId": return "0xba5ed";
    case "eth_blockNumber": return "0x10";
    case "eth_getBlockByNumber": return { number: "0x10", timestamp: `0x${world.chainNow.toString(16)}`, baseFeePerGas: "0x1", hash, transactions: [], gasLimit: "0x1c9c380", gasUsed: "0x0", difficulty: "0x0", size: "0x0", nonce: "0x0", totalDifficulty: "0x0" };
    case "eth_getTransactionCount": return `0x${world.sent.length.toString(16)}`;
    case "eth_estimateGas": return "0x5208";
    case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return "0x1";
    case "eth_call": {
      const to = p[0].to.toLowerCase();
      if (to !== "0xca11bde05977b3631167028862be2a173976ca11") return read(to, p[0].data);
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: p[0].data }) as any;
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: args[0].map((c: any) => ({ success: true, returnData: read(c.target.toLowerCase(), c.callData) })) });
    }
    case "eth_sendRawTransaction": {
      const tx = parseTransaction(p[0]);
      const d = decodeFunctionData({ abi: [...deskAbi, ...hubAbi, ...challengesAbi.filter((x: any) => !(x.name === "refund"))] as any, data: tx.data! }) as any;
      world.sent.push({ fn: d.functionName, args: d.args });
      if (d.functionName === "publish") d.args[0].forEach((f: string, k: number) => world.rounds.get(f.toLowerCase())!.push({ price: d.args[1][k], at: world.chainNow }));
      return `0x${world.sent.length.toString(16).padStart(64, "0")}`;
    }
    case "eth_getTransactionReceipt": return { status: "0x1", transactionHash: p[0], blockNumber: "0x10", blockHash: hash, logs: [], gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", transactionIndex: "0x0", from: A(1), to: A(2), contractAddress: null, logsBloom: "0x", type: "0x2" };
    default: throw new Error(`not staged: ${method}`);
  }
}

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (url: any, init: any) => {
  const to = String(url?.url ?? url);
  const body = JSON.parse(init?.body ?? (await url.text()));
  if (to.startsWith("http://rpc")) {
    const one = (b: any) => ({ jsonrpc: "2.0", id: b.id, result: rpc(b) });
    return reply(Array.isArray(body) ? body.map(one) : one(body));
  }
  if (to.startsWith("http://archive")) world.archiveCalls++;
  if (world.nadoDown) return reply({ error: "Too Many Requests" }, 429);
  if (body.perp_prices) {
    return reply(Object.fromEntries(body.perp_prices.product_ids.map((id: number) => [id, { index_price_x18: x18(world.price[id]), update_time: String(Date.now() / 1000 - (id === world.stale ? 121 : 1)) }])));
  }
  if (body.candlesticks) {
    const { product_id: id, limit } = body.candlesticks;
    const hour = Math.floor(Date.now() / 3_600_000) * 3600;
    return reply({ candlesticks: Array.from({ length: limit }, (_, i) => {
      const v = x18(world.price[id] * (i % 2 ? 1.006 : 1));
      return { timestamp: String(hour - (limit - 1 - i) * 3600), open_x18: v, high_x18: v, low_x18: v, close_x18: v };
    }) });
  }
  if (body.type === "symbols") {
    return reply({ status: "success", data: { symbols: Object.fromEntries(MARKETS.map((m) => [m.symbol, { product_id: m.productId, size_increment: "1000000000000000", price_increment_x18: "10000000000000000", min_size: "100000000000000000000" }])) } });
  }
  if (body.type === "market_liquidity") return reply({ status: "success", data: { bids: [[x18(99), x18(2)], [x18(98), x18(1)]], asks: [[x18(101), x18(3)]] } });
  if (body.type === "subaccount_info") return reply({ status: "success", data: { exists: true, perp_balances: [{ product_id: 4, balance: { amount: String(world.position) } }] } });
  world.orders++;
  world.position += BigInt(Math.round(Number(body.place_order.order.amount) * world.fill));
  return reply({ status: "success", data: { digest: "0x" } });
}) as typeof fetch;

for (const [i, m] of MARKETS.entries()) {
  world.price[m.productId] = m.symbol === "BTC" ? 47_000 : m.symbol === "ETH" ? 1500 : 100;
  const price = BigInt(Math.round(world.price[m.productId] * 1e8));
  world.rounds.set(feedOf(i), [{ price, at: world.chainNow - 3000 }, { price, at: world.chainNow - 30 }]);
}
