import { useEffect, useState } from "preact/hooks";
import { createPublicClient, createWalletClient, custom, defineChain, http, parseAbi, type Address } from "viem";
import { deskAbi, settled } from "../../server/src/abi.ts";
import { api, type Quote, type State } from "./api.ts";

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
  const [address, setAddress] = useState<Address | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [gas, setGas] = useState<bigint | null>(null);

  const chain = state && defineChain({
    id: state.chainId, name: "Ink Sepolia",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [state.rpcUrl] } },
    blockExplorers: { default: { name: "Ink Sepolia explorer", url: "https://explorer-sepolia.inkonchain.com" } },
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
      const [held, eth] = await Promise.all([
        pub().readContract({ address: state.usd, abi: usdAbi, functionName: "balanceOf", args: [address] }),
        pub().getBalance({ address }),
      ]);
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
  }

  async function send(request: any) {
    const client = createWalletClient({ chain: chain!, account: address!, transport: custom(wallet!.provider) });
    if ((await client.getChainId()) !== chain!.id) {
      await client.switchChain({ id: chain!.id }).catch(async (e) => {
        if (rejected(e)) throw e;
        await client.addChain({ chain: chain! });
        await client.switchChain({ id: chain!.id });
      });
    }
    const { request: checked } = await settled(() => pub().simulateContract({ ...request, account: address! }), 4);
    const receipt = await pub().waitForTransactionReceipt({ hash: await client.writeContract(checked as any) });
    if (receipt.status !== "success") throw new Error("The transaction failed");
  }

  async function mint() {
    await send({ address: state!.usd, abi: usdAbi, functionName: "mint", args: [address!, 1_000_000_000n] });
    await refresh();
  }

  async function buy(query: string, budget: number, step: (text: string) => void) {
    const cost = BigInt(Math.round(budget * 1e6));
    const allowed = await pub().readContract({ address: state!.usd, abi: usdAbi, functionName: "allowance", args: [address!, state!.desk] });
    if (allowed < cost) {
      step("Step 1 of 2: allow the payment in your wallet");
      await send({ address: state!.usd, abi: usdAbi, functionName: "approve", args: [state!.desk, cost] });
    }
    // Ask again: the price on screen may have expired while the wallet was open.
    const { quote, signature } = await api<Quote>(`quote?${query}&buyer=${address}`);
    step(`${allowed < cost ? "Step 2 of 2: c" : "C"}onfirm the purchase in your wallet`);
    const args = Object.fromEntries(Object.entries(quote).map(([k, v]) => [k, typeof v === "string" && k !== "buyer" ? BigInt(v) : v]));
    await send({ address: state!.desk, abi: deskAbi, functionName: "buy", args: [args, signature] });
    await refresh();
  }

  return { wallets, address, balance, gas, connect, disconnect, mint, buy };
}
export type Account = ReturnType<typeof useAccount>;

const rejected = (e: any): boolean => e?.code === 4001 || e?.name === "UserRejectedRequestError" || (e?.cause ? rejected(e.cause) : false);
const errorName = (e: any): string | undefined => e?.data?.errorName ?? (e?.cause ? errorName(e.cause) : undefined);

export function explain(e: any): string {
  if (rejected(e)) return "Cancelled in your wallet.";
  const name = errorName(e);
  if (name === "QuoteExpired") return "That price ran out before you confirmed. Try again.";
  if (name === "OverLimit" || name === "ReserveTooLow") return "This market is sold out for now. Try a smaller amount.";
  if (name === "StalePrice") return "The price feed is behind. Try again in a minute.";
  if (/insufficient funds|exceeds the balance/i.test(e?.message ?? "")) return "You need a little test ETH for network fees.";
  return e?.shortMessage ?? e?.message ?? "Something went wrong. Try again.";
}
