/**
 * Wallet layer for GoalFi on Solana.
 *
 * Two ways in, mirroring the EVM app's "email embedded wallet" onboarding:
 *  - Wallet Standard (Phantom, Solflare, Backpack, ...) via @solana/kit-plugin-wallet
 *  - an instant Demo Wallet: a burner key kept in this browser, topped up with a little
 *    SOL by the keeper's gas station so a first-time visitor can bet in one click.
 *
 * State lives in a zustand store so hooks, services and plain functions share one wallet.
 */
import {
  createClient,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { solanaRpc } from "@solana/kit-plugin-rpc";
import { signer as signerPlugin } from "@solana/kit-plugin-signer";
import { walletSigner, type WalletState } from "@solana/kit-plugin-wallet";
import { create } from "zustand";
import { deployment } from "./sdk";

const RPC_URL = (import.meta.env.VITE_SOLANA_RPC_URL as string | undefined) || deployment.rpcUrl;
const WS_URL = (import.meta.env.VITE_SOLANA_WS_URL as string | undefined) || RPC_URL.replace(/^http/, "ws").replace(":8899", ":8900");
const CHAIN = (deployment.cluster === "devnet" ? "solana:devnet" : "solana:localnet") as `solana:${string}`;
const GAS_STATION = (import.meta.env.VITE_GAS_STATION_URL as string | undefined) || "http://localhost:8790";
export type UiWallet = WalletState["wallets"][number];

const DEMO_KEY = "goalfi.solana.demoWallet";
const KIND_KEY = "goalfi.solana.walletKind";

/** Read-only RPC for every query in the app. */
export const rpc = createSolanaRpc(RPC_URL);

/** Wallet Standard client: discovers wallets, signs with the connected one. Transactions are v0 for broad wallet support. */
export const walletClient = createClient()
  .use(walletSigner({ chain: CHAIN, autoConnect: true }))
  .use(solanaRpc({ rpcUrl: RPC_URL, rpcSubscriptionsUrl: WS_URL, transactionConfig: { version: 0 } }));

type DemoClient = ReturnType<typeof makeDemoClient>;
function makeDemoClient(s: KeyPairSigner) {
  return createClient()
    .use(signerPlugin(s))
    .use(solanaRpc({ rpcUrl: RPC_URL, rpcSubscriptionsUrl: WS_URL, transactionConfig: { version: 0 } }));
}

export type WalletKind = "wallet" | "demo";

interface SolanaWalletState {
  status: "disconnected" | "connecting" | "connected";
  kind: WalletKind | null;
  address: Address | null;
  walletName: string | null;
  walletIcon: string | null;
  wallets: readonly UiWallet[];
  demo: { signer: KeyPairSigner; client: DemoClient } | null;
  error: string | null;
}

export const useSolanaWallet = create<SolanaWalletState>(() => ({
  status: "disconnected",
  kind: null,
  address: null,
  walletName: null,
  walletIcon: null,
  wallets: [],
  demo: null,
  error: null,
}));

function syncFromWalletPlugin() {
  const st = walletClient.wallet.getState();
  const cur = useSolanaWallet.getState();
  const wallets = st.wallets.filter((w) => w.features.some((f) => f.startsWith("solana:")));
  if (cur.kind === "demo") {
    useSolanaWallet.setState({ wallets });
    return;
  }
  if (st.connected) {
    useSolanaWallet.setState({
      wallets,
      status: "connected",
      kind: "wallet",
      address: st.connected.account.address as Address,
      walletName: st.connected.wallet.name,
      walletIcon: st.connected.wallet.icon ?? null,
    });
  } else {
    useSolanaWallet.setState({
      wallets,
      status: st.status === "connecting" || st.status === "reconnecting" ? "connecting" : "disconnected",
      kind: null,
      address: null,
      walletName: null,
      walletIcon: null,
    });
  }
}

walletClient.wallet.subscribe(syncFromWalletPlugin);
syncFromWalletPlugin();

function loadDemoKey(): Uint8Array {
  const saved = localStorage.getItem(DEMO_KEY);
  if (saved) return Uint8Array.from(atob(saved), (c) => c.charCodeAt(0));
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem(DEMO_KEY, btoa(String.fromCharCode(...bytes)));
  return bytes;
}

/** Ask the keeper's gas station for a little SOL (fees + bet account rent). Best effort. */
export async function requestGas(addr: Address): Promise<boolean> {
  try {
    const res = await fetch(`${GAS_STATION}/fund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: addr }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function connectDemoWallet(): Promise<void> {
  useSolanaWallet.setState({ status: "connecting", error: null });
  const signer = await createKeyPairSignerFromPrivateKeyBytes(loadDemoKey());
  localStorage.setItem(KIND_KEY, "demo");
  useSolanaWallet.setState({
    status: "connected",
    kind: "demo",
    address: signer.address,
    walletName: "GoalFi Demo Wallet",
    walletIcon: null,
    demo: { signer, client: makeDemoClient(signer) },
  });
  const { value } = await rpc.getBalance(signer.address).send();
  if (value < 20_000_000n) await requestGas(signer.address);
}

export async function connectWallet(wallet: UiWallet): Promise<void> {
  useSolanaWallet.setState({ status: "connecting", error: null });
  try {
    localStorage.setItem(KIND_KEY, "wallet");
    useSolanaWallet.setState({ kind: null, demo: null });
    await walletClient.wallet.connect(wallet);
    syncFromWalletPlugin();
  } catch (e) {
    useSolanaWallet.setState({ status: "disconnected", error: (e as Error).message });
    throw e;
  }
}

export async function disconnectWallet(): Promise<void> {
  const { kind } = useSolanaWallet.getState();
  localStorage.removeItem(KIND_KEY);
  if (kind === "wallet") await walletClient.wallet.disconnect().catch(() => undefined);
  useSolanaWallet.setState({ status: "disconnected", kind: null, address: null, walletName: null, walletIcon: null, demo: null });
}

/** Restore a demo wallet session on load (Wallet Standard sessions auto-reconnect via the plugin). */
export function restoreSession() {
  if (localStorage.getItem(KIND_KEY) === "demo" && localStorage.getItem(DEMO_KEY)) void connectDemoWallet();
}

/** The connected wallet as a Kit TransactionSigner (for instruction builders). */
export function currentSigner() {
  const st = useSolanaWallet.getState();
  if (st.kind === "demo" && st.demo) return st.demo.signer;
  if (st.kind === "wallet") {
    const connected = walletClient.wallet.getState().connected;
    if (connected?.signer) return connected.signer;
  }
  throw new Error("Connect a wallet first");
}

/** Plan, sign (wallet prompt / demo key), send and confirm. Returns the signature. */
export async function sendInstructions(instructions: Instruction[]): Promise<string> {
  const st = useSolanaWallet.getState();
  const result =
    st.kind === "demo" && st.demo
      ? await st.demo.client.sendTransaction(instructions)
      : await walletClient.sendTransaction(instructions);
  const sig = (result as { context?: { signature?: string } })?.context?.signature;
  return sig ?? "";
}

export const SOLANA_CLUSTER = deployment.cluster;
export const SOLANA_RPC_URL = RPC_URL;
