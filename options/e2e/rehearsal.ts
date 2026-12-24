/**
 * Plays the whole app in real browsers against a private copy of Ink Sepolia: two people buy, cash out,
 * bet against each other and get paid. Needs anvil, forge, `pnpm build` and a Chromium (set CHROME to its path).
 * Nothing here touches the public network.
 */
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type Page } from "playwright-core";
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, toHex, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { deskAbi, hubAbi, oldDeskAbi, quoteTypes } from "../server/src/abi.ts";

const RPC = "http://127.0.0.1:8546";
const PORT = "8799";
const SITE = `http://localhost:${PORT}`;
const CHAIN = 763373;
const USD: Address = "0x60F50F902b2E91aef7D6c700Eb22599e297fa86F";
const MNEMONIC = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const SHOTS = process.env.SHOTS ?? join(tmpdir(), "ink-rehearsal");
mkdirSync(SHOTS, { recursive: true });

const root = new URL("..", import.meta.url).pathname;
const person = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
const [operator, ann, ben, signer] = [person(0), person(1), person(2), person(3)];
const key = toHex(operator.getHdKey().privateKey!);
const quoterKey = toHex(signer.getHdKey().privateKey!);
/** A contract of the previous version on the public test network. On our copy we can take it over. */
const OLD: Address = "0x5387441fbE987b294454a243EE4DEA570a2dd399";
const pub = createPublicClient({ transport: http(RPC), pollingInterval: 200 });
const usdAbi = parseAbi(["function balanceOf(address) view returns (uint256)", "function mint(address,uint256)", "function approve(address,uint256)"]);
const balance = async (a: Address) => Number(await pub.readContract({ address: USD, abi: usdAbi, functionName: "balanceOf", args: [a] })) / 1e6;
const cents = (n: number) => Math.round(n * 100) / 100;
const rpc = async (method: string, params: unknown[] = []) => {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), r.error);
  return r.result;
};
const get = async (path: string) => (await fetch(`${SITE}/api/${path}`)).json();
async function until<T>(what: string, fn: () => Promise<T | false | null | undefined>, seconds = 60): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    const r = await fn().catch(() => null);
    if (r) return r;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out: ${what}`);
}
const step = (text: string) => console.log(`✓ ${text}`);
const skip = async (seconds: number) => { await rpc("evm_increaseTime", [seconds]); await rpc("evm_mine"); };

let serverLog = () => "";
const running: ChildProcess[] = [];
const run = (cmd: string, args: string[], env = {}) => {
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  running.push(p);
  let log = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (log = (log + d).slice(-6000)));
  return () => log;
};
async function deploy(env = {}): Promise<{ desk: Address; bets: Address }> {
  const { stdout: out } = await promisify(execFile)("forge", ["script", "script/Deploy.s.sol", "--rpc-url", RPC, "--broadcast"], { cwd: `${root}contracts`, env: { ...process.env, OPERATOR_KEY: key, QUOTER_KEY: quoterKey, ...env }, encoding: "utf8" });
  return { desk: out.match(/DESK_ADDRESS=(0x\w+)/)![1] as Address, bets: out.match(/CHALLENGES_ADDRESS=(0x\w+)/)![1] as Address };
}

async function open(browser: Awaited<ReturnType<typeof chromium.launch>>, who: Address, viewport = { width: 1360, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on("pageerror", (e) => { errors.push(e.message); });
  await page.exposeFunction("walletRequest", async (method: string, params: any[]) => {
    if (method === "eth_accounts" || method === "eth_requestAccounts") return { ok: [who] };
    if (method === "wallet_switchEthereumChain") return { ok: null };
    try { return { ok: await rpc(method, params) }; } catch (e: any) { return { error: { message: e.message, code: e.code, data: e.data } }; }
  });
  await page.addInitScript(() => {
    (window as any).ethereum = {
      on() {}, removeListener() {},
      async request({ method, params }: any) {
        const r = await (window as any).walletRequest(method, params ?? []);
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        return r.ok;
      },
    };
  });
  return page;
}
const errors: string[] = [];
const connect = async (page: Page) => {
  await page.locator("header button.solid").click();
  await page.locator("dialog button.row").first().click();
  await page.locator("header .wallet").waitFor();
};
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

try {
  run("anvil", ["--fork-url", "https://rpc-gel-sepolia.inkonchain.com", "--chain-id", String(CHAIN), "--port", "8546", "--block-time", "1", "--silent", "--mnemonic", MNEMONIC]);
  await until("anvil", () => pub.getBlockNumber());
  const ownable = parseAbi(["function owner() view returns (address)", "function transferOwnership(address)", "function setQuoter(address)"]);
  const asOwner = async (address: Address, functionName: "transferOwnership" | "setQuoter") => {
    const owner = await pub.readContract({ address, abi: ownable, functionName: "owner" });
    await rpc("anvil_impersonateAccount", [owner]);
    await rpc("anvil_setBalance", [owner, "0xde0b6b3a7640000"]);
    const hash = await rpc("eth_sendTransaction", [{ from: owner, to: address, data: encodeFunctionData({ abi: ownable, functionName, args: [operator.address] }) }]);
    assert.equal((await pub.waitForTransactionReceipt({ hash })).status, "success", functionName);
  };
  const wallet = createWalletClient({ account: ann, transport: http(RPC) });
  const write = async (address: Address, abi: any, functionName: string, args: unknown[]) => {
    const hash = await wallet.writeContract({ address, abi, functionName, args, chain: null } as any);
    assert.equal((await pub.waitForTransactionReceipt({ hash })).status, "success", functionName);
  };
  const publishFirst = async () => {
    const { spot } = (await (await fetch("https://archive.prod.nado.xyz/v1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ perp_prices: { product_ids: [8] } }) })).json().then((r: any) => ({ spot: BigInt(r[8].index_price_x18) / 10n ** 10n })));
    const hash = await createWalletClient({ account: operator, transport: http(RPC) }).writeContract({ address: hub, abi: hubAbi, functionName: "publish", args: [[feed], [spot]], chain: null });
    return (await pub.waitForTransactionReceipt({ hash })).status === "success";
  };
  // An option bought from the contract that is about to be replaced. On SOL, because Chainlink feeds stand still on a copy.
  const now = Number((await pub.getBlock()).timestamp);
  const [feed] = await pub.readContract({ address: OLD, abi: oldDeskAbi, functionName: "markets", args: [3n] });
  const hub = await pub.readContract({ address: feed, abi: parseAbi(["function hub() view returns (address)"]), functionName: "hub" });
  await asOwner(hub, "transferOwnership");
  await asOwner(OLD, "setQuoter");
  await until("a first SOL price", publishFirst);
  const [, sol] = await pub.readContract({ address: feed, abi: parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)"]), functionName: "latestRoundData" });
  const quote = { buyer: ann.address, marketId: 3n, isCall: true, strike: sol, size: 10n ** 18n, expiry: BigInt(now + 7200), premium: 10_000_000n, maxPayout: 50_000_000n, deadline: BigInt(now + 60), nonce: 1n };
  const signature: Hex = await operator.signTypedData({ domain: { name: "InkOptionsDesk", version: "1", chainId: CHAIN, verifyingContract: OLD }, types: quoteTypes, primaryType: "Quote", message: quote });
  await write(USD, usdAbi, "mint", [ann.address, 10_000_000n]);
  await write(USD, usdAbi, "approve", [OLD, 10_000_000n]);
  await write(OLD, deskAbi, "buy", [quote, signature]);
  const next = await deploy({ OLD_DESK_ADDRESS: OLD });
  step("contracts deployed, with one option left on the old one");

  const log = run("node", ["server/src/main.ts"], {
    OPERATOR_KEY: key, QUOTER_KEY: quoterKey, HEDGE_KEY: "", RPC_URL: RPC, PUBLIC_RPC_URL: RPC, PORT, DESK_ADDRESS: next.desk, CHALLENGES_ADDRESS: next.bets, OLD_DESK_ADDRESS: OLD, ALLOW_UNHEDGED: "1",
  });
  serverLog = log;
  await until("server", () => get("state"), 90);
  await until("first prices", async () => (await get("state")).markets.length === 18);
  await new Promise((r) => setTimeout(r, 8000));

  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
  const a = await open(browser, ann.address);
  const b = await open(browser, ben.address, { width: 390, height: 844 });
  await a.goto(SITE);
  await a.locator(".preview .ask .cell").first().waitFor({ timeout: 30_000 });
  await shot(a, "0-launch-page");
  await a.getByRole("link", { name: "Launch app" }).first().click();
  await a.waitForURL(/#\/trade$/);
  await connect(a);
  await a.getByRole("button", { name: "$50", exact: true }).click();
  await a.getByRole("button", { name: /Get \$1,000/ }).click();
  // A price that gets worse between the screen and the wallet must stop the purchase.
  await a.getByRole("button", { name: /Buy call for \$50/ }).waitFor({ timeout: 30_000 });
  await a.waitForResponse((r) => r.url().includes("/api/quote") && r.ok());
  await a.route("**/api/quote*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, breakEven: body.breakEven * 1.03 } });
  }, { times: 1 });
  await a.getByRole("button", { name: /Buy call for \$50/ }).click();
  await a.getByText("The price moved while you were deciding").waitFor({ timeout: 30_000 });
  step("a worse price stopped the purchase");
  await a.getByRole("button", { name: /Buy call for \$50/ }).click({ timeout: 30_000 });
  await a.waitForURL(/#\/bet\/0$/, { timeout: 30_000 });
  await a.locator(".take").waitFor({ timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 3000));
  await shot(a, "1-live-bet");
  step("bought BTC up and landed on the live bet");

  let before = await balance(ann.address);
  await a.locator(".take").click();
  await a.getByText("Cashed out early").waitFor({ timeout: 30_000 });
  const got = cents((await balance(ann.address)) - before);
  assert.ok(got > 40 && got < 45, `cashing out straight away should pay about $42, paid ${got}`);
  assert.equal((await get("option?id=0")).option.payout, got);
  await shot(a, "2-cashed-out");
  step(`cashed out for $${got.toFixed(2)}`);

  await a.goto(`${SITE}/#/trade/SPY`);
  await a.getByRole("button", { name: "1 day", exact: true }).click();
  await a.locator(".payoff").waitFor({ timeout: 30_000 });
  await shot(a, "3-trade");
  await a.getByRole("button", { name: /Buy call for/ }).click({ timeout: 30_000 });
  await a.waitForURL(/#\/bet\/1$/, { timeout: 30_000 });
  step("bought the S&P 500, which only ends while New York is open");

  // Pro: pick a strike from the chain and get exactly that one.
  await a.goto(`${SITE}/#/trade/SOL`);
  await a.getByRole("button", { name: "Pro", exact: true }).click();
  const ask = a.locator(".chain td.put button").first();
  const strike = Number((await ask.getAttribute("aria-label", { timeout: 30_000 }))!.split(" put")[0].replaceAll(",", ""));
  await ask.click();
  await a.getByRole("button", { name: /Buy put for/ }).waitFor();
  await a.locator(".contract", { hasText: "Put" }).waitFor({ timeout: 30_000 });
  await a.getByRole("button", { name: "Nado book" }).click();
  await a.locator(".book li").first().waitFor({ timeout: 30_000 });
  await shot(a, "3-pro");
  await a.getByRole("button", { name: /Buy put for/ }).click({ timeout: 30_000 });
  await a.waitForURL(/#\/bet\/2$/, { timeout: 30_000 });
  const picked = await until("the put", async () => (await get("option?id=2")).option);
  assert.deepEqual([picked.market, picked.up, picked.strike], ["SOL", false, strike]);
  await a.goto(`${SITE}/#/portfolio`);
  await a.getByText(/^SOL .* Put$/).first().waitFor({ timeout: 30_000 });
  step(`bought the SOL ${strike} put from the chain in Pro`);

  await a.goto(`${SITE}/#/challenges`);
  await a.getByRole("button", { name: "15 min" }).click();
  await shot(a, "4-challenges");
  before = await balance(ann.address);
  await a.getByRole("button", { name: /Bet \$20 it goes up/ }).click();
  await a.waitForURL(/#\/challenge\/0$/, { timeout: 30_000 });
  await a.getByRole("button", { name: "Copy the link" }).waitFor({ timeout: 30_000 });
  assert.equal(cents(before - (await balance(ann.address))), 20);
  await shot(a, "4-waiting");

  await b.goto(a.url());
  await b.getByRole("button", { name: "Connect wallet to join" }).click();
  await b.locator("dialog button.row").first().click();
  await b.getByRole("button", { name: /Get \$1,000/ }).click();
  await b.getByRole("button", { name: /Bet \$20.00 it goes down/ }).click({ timeout: 30_000 });
  await skip(40); // the starting price must come at least 30 seconds after joining
  const live = await until("starting price", async () => { const c = (await get("challenges"))[0]; return c.status === "live" && c; });
  await b.locator(".live-chart .tip").waitFor({ timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 4000));
  await Promise.all([shot(a, "5-duel"), shot(b, "5-duel-phone")]);
  step(`second person joined from the link on a phone, bet started at $${live.startPrice}`);

  const kept = [await balance(ann.address), await balance(ben.address)];
  for (let i = 0; i < 3; i++) { await skip(290); await new Promise((r) => setTimeout(r, 7000)); }
  await skip(100);
  const done = await until("result", async () => { const c = (await get("challenges"))[0]; return (c.status === "won" || c.status === "refunded") && c; });
  const gained = [cents((await balance(ann.address)) - kept[0]), cents((await balance(ben.address)) - kept[1])];
  if (done.status === "refunded") assert.deepEqual(gained, [20, 20]);
  else {
    const annWon = done.winner === ann.address;
    assert.equal(annWon, done.endPrice > done.startPrice);
    assert.deepEqual(gained, annWon ? [40, 0] : [0, 40]);
    const page = annWon ? a : b;
    await page.locator(".win-card canvas").waitFor({ timeout: 30_000 });
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save the picture" }).click()]);
    await file.saveAs(join(SHOTS, "win-card.png"));
    await Promise.all([shot(a, "6-result"), shot(b, "6-result-phone")]);
  }
  step(`bet ended at $${done.endPrice} (${done.status}), the right person was paid`);

  await a.goto(`${SITE}/#/challenges`);
  before = await balance(ann.address);
  await a.getByRole("button", { name: /Bet \$20 it goes up/ }).click();
  await a.getByRole("button", { name: "Cancel the bet" }).click({ timeout: 30_000 });
  await a.getByText("Stakes returned").waitFor({ timeout: 30_000 });
  assert.equal(await balance(ann.address), before);
  step("an unanswered bet was cancelled and refunded");

  await skip(7200);
  const oldOne = await until("old option", async () => { const { option } = await get("option?id=old-0"); return option.closed && option; });
  assert.notEqual(oldOne.settlementPrice, null);
  assert.equal((await get("option?id=old-9999")).option, null);
  step(`the option on the old contract settled at $${oldOne.settlementPrice} and paid $${oldOne.payout}`);

  const { expiry } = (await get("option?id=1")).option;
  const ends = new Date(expiry * 1000);
  assert.ok(ends.getUTCDay() % 6 !== 0 && ends.getUTCHours() === 20, ends.toISOString());
  // Up to just before the end, a new price, then past it.
  await skip(expiry - 60 - Number((await pub.getBlock()).timestamp));
  await new Promise((r) => setTimeout(r, 9000));
  await skip(120);
  const stock = await until("the S&P 500", async () => { const { option } = await get("option?id=1"); return option.closed && option; });
  assert.notEqual(stock.settlementPrice, null);
  step(`S&P 500 settled at $${stock.settlementPrice} and paid $${stock.payout}`);
  await a.goto(`${SITE}/#/history`);
  await a.getByText("Closed early").first().waitFor({ timeout: 30_000 });
  await shot(a, "7-history");
  assert.deepEqual(errors, []);
  const bad = log().split("\n").filter((l) => l && !/listening|challenge \d+: |settled option/.test(l));
  if (bad.length) console.log(`server also said:\n${[...new Set(bad)].join("\n")}`);
  await browser.close();
  console.log(`all good, pictures in ${SHOTS}`);
} catch (e) {
  console.error(serverLog());
  throw e;
} finally {
  for (const p of running) p.kill();
}
process.exit(0);
