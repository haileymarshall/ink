import type { State } from "./api.ts";

/** Everything that differs between the test network and the real one. */
export function network(state: Pick<State, "chainId">) {
  const real = state.chainId === 57073;
  return real
    ? { real, name: "Ink", label: "Ink mainnet", dollars: "USDT0", explorer: "https://explorer.inkonchain.com", getGas: "https://inkonchain.com/bridge", getMoney: "https://inkonchain.com/bridge" }
    : { real, name: "Ink Sepolia", label: "Test network, fake money", dollars: "Test dollars", explorer: "https://explorer-sepolia.inkonchain.com", getGas: "https://inkonchain.com/faucet", getMoney: null };
}
