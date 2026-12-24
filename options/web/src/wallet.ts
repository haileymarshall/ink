import { useEffect, useRef, useState } from "preact/hooks";
import { createPublicClient, createWalletClient, custom, defineChain, http, parseAbi, parseEventLogs, zeroAddress, type Address } from "viem";
import { challengesAbi, deskAbi, settled } from "../../server/src/abi.ts";
import { network } from "./network.ts";
import { api, Plain, type Quote, type State } from "./api.ts";

export interface Wallet { id: string; name: string; icon: string | null; provider: any }

const usdAbi = parseAbi([
  "function mint(address, uint256)",
  "function approve(address, uint256) returns (bool)",
  "function allowance(address, address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);
const REMEMBER = "wallet";

function useWallets(): Wallet[] {
  const [found, setFound] = useState<Wallet[]>([]);
  useEffect(() => {
    const announce = (e: any) => {
      const { info, provider } = e.detail;
      setFound((all) => (all.some((w) => w.id === info.rdns) ? all : [...all, { id: info.rdns, name: info.name, icon: info.icon, provider }]));
    };
    addEventListener("eip6963:announceProvider", announce);
    dispatchEvent(new Event("eip6963:requestProvider"));
    return () => removeEventListener("eip6963:announceProvider", announce);
  }, []);
  const injected = (window as any).ethereum;
  return found.length || !injected ? found : [{ id: "injected", name: "Browser wallet", icon: null, provider: injected }];
}

export function useAccount(state: State | null) {
  const wallets = useWallets();
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const buying = useRef(false);
  const [address, setAddress] = useState<Address | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [gas, setGas] = useState<bigint | null>(null);
  /** Payouts the dollar token refused to deliver, by contract. Almost always zero. */
  const [kept, setKept] = useState({ desk: 0, challenges: 0 });

  const chain = state && defineChain({
    id: state.chainId, name: network(state).name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [state.rpcUrl] } },
    blockExplorers: { default: { name: "Explorer", url: network(state).explorer } },
  });
  const pub = () => createPublicClient({ chain: chain!, transport: http(), pollingInterval: 1000 });

  useEffect(() => {
    const last = wallets.find((w) => w.id === localStorage.getItem(REMEMBER));
    if (!last || wallet) return;
    void last.provider.request({ method: "eth_accounts" }).then(([a]: Address[]) => {
      if (a) { setWallet(last); setAddress(a); }
    }).catch(() => {});
  }, [wallets.length]);

  useEffect(() => {
    if (!wallet) return;
    const changed = ([a]: Address[]) => (a ? setAddress(a) : disconnect());
    wallet.provider.on?.("accountsChanged", changed);
    return () => wallet.provider.removeListener?.("accountsChanged", changed);
  }, [wallet]);

  const ready = state !== null;
  useEffect(() => {
    if (!ready || !address) return;
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 6000);
    return () => clearInterval(timer);
  }, [ready, address]);

  async function refresh() {
    if (!state || !address) return;
    try {
      const owed = { functionName: "owed", args: [address] } as const;
      const [held, eth, fromDesk, fromBets] = await Promise.all([
        pub().readContract({ address: state.usd, abi: usdAbi, functionName: "balanceOf", args: [address] }),
        pub().getBalance({ address }),
        pub().readContract({ address: state.desk, abi: deskAbi, ...owed }),
        pub().readContract({ address: state.challenges.address, abi: challengesAbi, ...owed }),
      ]);
      setKept({ desk: Number(fromDesk) / 1e6, challenges: Number(fromBets) / 1e6 });
      setBalance(Number(held) / 1e6);
      setGas(eth);
    } catch { /* keep the last balance until the next try */ }
  }

  async function connect(w: Wallet) {
    const [a] = await w.provider.request({ method: "eth_requestAccounts" });
    setWallet(w);
    setAddress(a);
    localStorage.setItem(REMEMBER, w.id);
  }

  function disconnect() {
    localStorage.removeItem(REMEMBER);
    setWallet(null);
    setAddress(null);
    setBalance(null);
    setGas(null);
    setKept({ desk: 0, challenges: 0 });
  }

  /** Checks a transaction, asks the wallet for it and waits until it is done. `sent` runs once the wallet has agreed. */
  async function send(request: any, sent = () => {}) {
    const client = createWalletClient({ chain: chain!, account: address!, transport: custom(wallet!.provider) });
    if ((await client.getChainId()) !== chain!.id) {
      await client.switchChain({ id: chain!.id }).catch(async (e) => {
        if (rejected(e)) throw e;
        await client.addChain({ chain: chain! });
        await client.switchChain({ id: chain!.id });
      });
    }
    const { request: checked } = await settled(() => pub().simulateContract({ ...request, account: address! }), 4);
    const hash = await client.writeContract(checked as any);
    sent();
    const receipt = await pub().waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Plain("That took too long to confirm, so it did not go through. No money left your wallet except the network fee. Try again.");
    return receipt;
  }

  /** Lets `spender` take `cost`, asking the wallet only when needed. Returns how to word the next step. */
  async function allow(spender: Address, cost: bigint, step: (text: string) => void) {
    const allowed = await pub().readContract({ address: state!.usd, abi: usdAbi, functionName: "allowance", args: [address!, spender] });
    if (allowed >= cost) return "Confirm";
    step("Step 1 of 2: allow the payment in your wallet");
    await send({ address: state!.usd, abi: usdAbi, functionName: "approve", args: [spender, cost] });
    return "Step 2 of 2: confirm";
  }

  async function mint() {
    await send({ address: state!.usd, abi: usdAbi, functionName: "mint", args: [address!, 1_000_000_000n] });
    await refresh();
  }

  async function buy(query: string, budget: number, shown: { up: boolean; breakEven: number }, step: (text: string) => void) {
    if (buying.current) throw new Plain("Finish the purchase that is already open in your wallet first.");
    buying.current = true;
    try {
      return await purchase(query, budget, shown, step);
    } finally {
      buying.current = false;
    }
  }

  async function purchase(query: string, budget: number, shown: { up: boolean; breakEven: number }, step: (text: string) => void) {
    const cost = BigInt(Math.round(budget * 1e6));
    const confirm = await allow(state!.desk, cost, step);
    // Ask again: the price on screen may have expired while the wallet was open.
    const { quote, signature, breakEven } = await api<Quote>(`quote?${query}&buyer=${address}`);
    if ((breakEven - shown.breakEven) * (shown.up ? 1 : -1) > 0.005 * shown.breakEven) {
      throw new Plain("The price moved while you were deciding. Check the new numbers and try again.");
    }
    step(`${confirm} the purchase in your wallet`);
    const args = Object.fromEntries(Object.entries(quote).map(([k, v]) => [k, typeof v === "string" && k !== "buyer" ? BigInt(v) : v]));
    const { logs } = await send({ address: state!.desk, abi: deskAbi, functionName: "buy", args: [args, signature] }, () => step(WAITING));
    await refresh();
    return String(parseEventLogs({ abi: deskAbi, logs, eventName: "Bought" })[0].args.id);
  }

  /** Closes an option early at the newest price. Returns what it paid. */
  async function cashOut(id: string, atLeast: number, step: (text: string) => void) {
    const { offer, signature, value } = await api<{ offer: Record<string, string>; signature: string; value: number }>(`cashout?id=${id}`);
    // Moves of a cent or two happen every second. Anything a person would notice needs their yes again.
    if (value < atLeast * 0.995 - 0.01) throw new Plain(`The price moved. You would now get $${value.toFixed(2)}. Try again if you still want to.`);
    step(`Confirm in your wallet: you get $${value.toFixed(2)}`);
    const args = Object.fromEntries(Object.entries(offer).map(([k, v]) => [k, BigInt(v)]));
    await send({ address: state!.desk, abi: deskAbi, functionName: "cashOut", args: [args, signature] }, () => step(WAITING));
    await refresh();
    return value;
  }

  const bets = () => ({ address: state!.challenges.address, abi: challengesAbi });

  async function createChallenge(c: { marketId: number; up: boolean; stake: number; duration: number; joinWindow: number; opponent: string }, step: (text: string) => void) {
    const stake = BigInt(Math.round(c.stake * 1e6));
    step(`${await allow(state!.challenges.address, stake, step)} the bet in your wallet`);
    const args = [c.marketId, c.up, stake, c.duration, c.joinWindow, c.opponent || zeroAddress];
    const { logs } = await send({ ...bets(), functionName: "create", args }, () => step(WAITING));
    await refresh();
    return String(parseEventLogs({ abi: challengesAbi, logs, eventName: "Created" })[0].args.id);
  }

  async function acceptChallenge(id: number, stake: number, step: (text: string) => void) {
    step(`${await allow(state!.challenges.address, BigInt(Math.round(stake * 1e6)), step)} the bet in your wallet`);
    await send({ ...bets(), functionName: "accept", args: [BigInt(id)] }, () => step(WAITING));
    await refresh();
  }

  async function cancelChallenge(id: number) {
    await send({ ...bets(), functionName: "cancel", args: [BigInt(id)] });
    await refresh();
  }

  /** Collects payouts that could not be delivered before. */
  async function collect() {
    if (kept.desk) await send({ address: state!.desk, abi: deskAbi, functionName: "claim", args: [address!] });
    if (kept.challenges) await send({ ...bets(), functionName: "claim", args: [address!] });
    await refresh();
  }

  return { wallets, address, balance, gas, kept: kept.desk + kept.challenges, connect, disconnect, mint, buy, cashOut, collect, createChallenge, acceptChallenge, cancelChallenge };
}
const WAITING = "Sent. Waiting for the network to confirm";
export type Account = ReturnType<typeof useAccount>;

const rejected = (e: any): boolean => e?.code === 4001 || e?.name === "UserRejectedRequestError" || (e?.cause ? rejected(e.cause) : false);
const errorName = (e: any): string | undefined => e?.data?.errorName ?? (e?.cause ? errorName(e.cause) : undefined);

export function explain(e: any): string {
  if (rejected(e)) return "Cancelled in your wallet.";
  if (e instanceof Plain) return e.message;
  const name = errorName(e);
  if (name === "QuoteExpired") return "That price ran out before you confirmed. Try again.";
  if (name === "OverLimit" || name === "ReserveTooLow") return "This market is sold out for now. Try a smaller amount.";
  if (name === "AlreadyClosed" || name === "AlreadyExpired") return "This one has already ended.";
  if (name === "WrongStatus" || name === "JoinClosed") return "Someone got there first, or this bet has closed.";
  if (name === "NotInvited") return "This bet is for someone else.";
  if (name === "BuyingPaused" || name === "NewBetsPaused") return "New bets are paused right now. Running ones still pay out.";
  if (name === "SequencerDown") return "The network has only just come back. New bets open again within an hour.";
  if (name === "BadTerms" || name === "MarketClosed") return "This bet is not on offer any more. Pick again.";
  if (name === "FeedChanged") return "The price source for this market has just been replaced, so this one can only run to its end.";
  if (name === "StalePrice") return "The price feed is behind. Try again in a minute.";
  if (/insufficient funds|exceeds the balance/i.test(e?.message ?? "")) return "You need a little ETH on Ink for network fees.";
  console.error(e);
  return "Something went wrong. Check your wallet to see if it went through before you try again.";
}
