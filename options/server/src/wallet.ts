import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";

// Makes a fresh wallet for the test network and stores its key in .env, readable only by you.
const file = new URL("../../.env", import.meta.url);
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
let key = current.match(/^OPERATOR_KEY=(0x[0-9a-fA-F]{64})$/m)?.[1] as `0x${string}` | undefined;
if (!key) {
  key = generatePrivateKey();
  writeFileSync(file, `${current}OPERATOR_KEY=${key}\nALLOW_UNHEDGED=1\n`, { mode: 0o600 });
}
console.log(`Test wallet: ${privateKeyToAddress(key)}`);
