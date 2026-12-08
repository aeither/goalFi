# GoalFi: Risk Engine Live (submission)

Solana Perps and Prediction Markets hackathon. Deadline 8 Dec 2026, 16:00 ET.
Branch `hackathon/risk-engine-live`. Program id `3YGNQXegT7ALx2tnxqsPbeXmW1DfMcNvczhmPbQv7Fae`.

| | |
|---|---|
| Live demo URL | **https://goalfi.fulinlabs.com** (Solana devnet; vault `8Yg7TLNhp1gYW3JzWqBVPrsF4EVSzNJUUvJhWcurpzpY`) |
| Demo video | TBD |
| Repo | this repository |
| Cluster | Solana devnet, live (`verify.ts` 68/68 invariants on the devnet book); localnet verified 104/104, `cargo test` 22 passed |

## Tagline

The sportsbook that prices its own risk on-chain, and proves it is solvent.

## One-sentence pitch

GoalFi is a football betting pool on Solana where the house's worst-case loss on every match lives in a public account, the program pays bettors a netting rebate for bets that reduce that risk, and anyone can recompute the book's solvency from raw accounts.

## Submission description (under 250 words)

GoalFi is a football prediction market on Solana where the house prices its own risk, on-chain. Each match keeps a 39-state exposure matrix (36 exact scores plus 3 tail buckets) in one account. Every bet updates it inside the instruction that moves the USDC, and is refused if the match's worst case would pass a red line of TVL x alpha x lambda(time to kick-off).

New on-chain for the hackathon: a netting rebate. When a single bet reduces the house's worst case, the program improves its payout on the profit by up to +1.5%, scaled by how much of the red line the bet frees and clamped so max loss can never rise. The book pays bettors for risk they take off it. Bet events record exposure before and after.

Then we made the book checkable. Proof of Solvency recomputes 104 invariants from raw accounts, trusting neither our UI nor our keeper: matrices replayed from every bet, locked capital, vault balance against obligations, NAV. It runs in the Risk Room and as `bun scripts/verify.ts` (104/104 on our localnet book).

Also: a Risk Room with the live matrix, red line, netting metric and a labelled what-if waterfall; a bet-slip preview showing, before signing, how your bet moves the worst case and whether it earns a rebate; and a labelled flow bot with test USDC.

Limits: one trusted oracle key and a known parlay-lock caveat. Live on Solana devnet. A teammate wrote the base program; our additions are listed separately.

## Problem

Who has it: bettors and the LPs who would underwrite them.

- Bettors on small football matches get thin or no liquidity at order-book prediction markets, or get limited and banned by traditional books once they win.
- Anyone who provides liquidity to a house pool today cannot see or verify how much of their capital a single match can lose. Limits are set by an opaque risk desk.
- On-chain AMMs and pools usually treat each outcome in isolation, so they either over-reserve capital or leave correlated exposure unchecked.

## Why existing solutions fall short

Positioning only. We have not benchmarked these products and the landscape notes in `RESEARCH.md` are from general knowledge, not verified this session.

- Order-book markets (Polymarket-style, peer-to-peer exchanges): need a counterparty on the other side of every bet. On a mid-table league match that often means no fill or a wide spread.
- Traditional sportsbooks: the house takes the risk but the risk rules are private and discretionary.
- Simple pools: LPs pay winners with no per-match exposure model, so limits are either crude or absent.

## Unique insight

A football match has a small, finite outcome space that matters for risk: the exact score. Track the house's profit or loss for every score in a fixed array of 39 numbers and you get three things almost for free: the true worst case (min of the array), netting of opposite bets, and a bet-time preview that is just an array add. That array is small enough to live in an account and be updated inside every bet. The risk book stops being a back-office spreadsheet and becomes shared, checkable state.

## Built before the hackathon vs during

Please read this carefully; the owner must confirm the first column before submitting.

**Existing base (written by a teammate, git history).** The commit `8f5aa6a` "GoalFi on Solana" (author Allen Chu) and its parent `99aa85d` "add frontend structure" are the base this branch extends. Both are dated 7 Dec 2026 in git (15:43 and 13:28 +0800), which is inside the hackathon window dates we assumed, so the git date alone does not prove the base predates the hackathon. OWNER TO CONFIRM the exact start date and whether this base counts as pre-existing work. The base contains: the Anchor program (vault, LP shares, markets and price boards, singles, parlays, settlement, void, claim, 39-state matrix, red line, waterfall, exit fee), the Codama TypeScript client and SDK, the first keeper (oracle, settlement, gas station), `demo.ts`, the GoalFi frontend moved to Solana, and the Vault page with a hidden matrix heatmap. The GoalFi data API and pricing engine are a separate production system; their code is not used here.

**Added on this branch (key commits after the base, all dated 7 Dec 2026; run `git log --oneline origin/main..HEAD` for the full list):**

| Commit | What |
|---|---|
| `ecfc839` | Risk Room page (`/risk`): live market rail, 6x6 + tails score grid with change animation, KPI row, red-line bar, capital efficiency, what-if settlement and waterfall, bet tape, offline and loading states; `useRiskBook` hook; TS math mirror additions (`risk.ts`); frontend audit, research and plan docs; before/after screenshots |
| `fca80a9` | Bet-slip risk preview (`RiskPreviewPanel`, `useRiskPreview`): now/after matrices, worst case before to after, red-line gauge, verdict chip, "largest stake accepted" helper; `risk.test.ts` (350 lines); fix: away-handicap line was sent incorrectly to the program |
| `2052835` | Temporary program-id change and localnet setup check (the id change was later reverted in `6b8416c`; the program id is the original `3YGNQXeg…`) |
| `5bb34c2` | Labelled flow bot (`flowbot.ts`, `flowbots.json`), deployable keeper (env config, `/health`, rate-limited gas station, CORS), keeper README |
| `289498c` | **On-chain netting rebate** in `place_bet` (`math.rs`: `rebate_headroom`, `netting_rebate`, `book_single`; `MAX_REBATE_BPS` = 150, slope 300 bps per 100% of red line freed, clamped by headroom so `max_loss` cannot rise, floors toward the vault); exposure deltas in `BetPlaced` / `ParlayPlaced` events (`max_loss_before`, `max_loss_after`, `red_line`, `rebate_bps`, `payout`); hardening: `settle_market` only after kickoff (error 6020), `max_odds_age` bounded 60..3600 s, `reserve_share_bps <= 10000` in `initialize`; 4 new Rust tests |
| `19b956f` | **Proof of Solvency**: `goalfi-frontend/src/solana/solvency.ts` (pure module), Risk Room `SolvencyPanel`, CLI `bun scripts/verify.ts [--rpc URL]`, 11 vitest cases on synthetic books |
| `baf4ca3` | UX fixes from the judge review (Risk-first mobile nav, stable market selection, plain-language KPIs, opaque bet overlays, Bet Placed to Risk Room link, betting-open status fix, cluster-aware copy) |
| `ef59583`, `6b8416c` | Docs aligned with code; original program id restored |

Deployed: program `3YGNQXegT7ALx2tnxqsPbeXmW1DfMcNvczhmPbQv7Fae` on Solana devnet, app at https://goalfi.fulinlabs.com (Cloudflare Worker: static app + same-origin proxies for the data API, risk engine and devnet RPC). Demo video recorded on the live devnet site (script: `VOICEOVER.md`). Still to do: Solflare and Phantom manual test.

## Why Solana

- **Atomic risk, rebate and money.** The matrix update, red-line check, parlay slicing, netting rebate and USDC transfer are one instruction. There is no off-chain signer on the risk check or the rebate. Prices are not trustless: the keeper key pushes them (`update_odds`) and the staleness bound is `max_odds_age` = 1800 s (30 min) as set in `setup.ts`.
- **One account per match.** Each match's matrix is its own account, so bets on different matches do not contend for write locks.
- **Cheap per-bet state.** Writing 39 numbers on every bet and re-pricing every match every minute costs a fraction of a cent. That is what makes a live public risk book practical.
- **Real-time reads.** The Risk Room reads program accounts directly with no custom indexer: a websocket `programNotifications` subscription triggers a debounced full re-read (`getProgramAccounts` for Markets and Bets), and it falls back to polling every 3 s when the socket is down. `BetPlaced` and `ParlayPlaced` events now carry exposure deltas, but the app does not consume events yet. Re-read cost grows with the number of accounts.
- **Verifiable by anyone.** Every number the solvency proof uses is a plain account (Market, Bet, Vault, token balance, share mint), so `bun scripts/verify.ts` needs only an RPC URL.
- **Onboarding.** Wallet Standard (Phantom, Solflare) or a browser Demo Wallet with sponsored gas and a test-USDC faucet.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Frontend (goalfi-frontend)"]
    RR["Risk Room /risk"]
    BS["Bet slip + risk preview"]
    VT["Vault (LP)"]
    SP["Solvency panel<br/>solvency.ts"]
  end
  VF["bun scripts/verify.ts<br/>same solvency.ts, any RPC"]
  subgraph Program["goalfi_vault program"]
    V["Vault account<br/>TVL, reserve, LP shares"]
    M["Market account (per match)<br/>39-state matrix + price board"]
    B["Bet account (per ticket)"]
    EV(["BetPlaced / ParlayPlaced events<br/>max_loss before/after, red_line,<br/>rebate_bps, payout"])
  end
  K["Keeper / oracle<br/>prices, settle, void, crank claims"]
  GS["Gas station (rate limited)"]
  FB["Flow bot (labelled)<br/>small real test-USDC bets"]
  API["GoalFi data API<br/>fixtures, de-vigged prices, results"]

  RR -- "read accounts (ws-triggered re-read, poll fallback)" --> M
  RR -- "read" --> V
  RR -- "read tape" --> B
  BS -- "preview: same math as program" --> M
  BS -- "place_bet / place_parlay (signed)<br/>netting rebate booked on-chain" --> M
  M -.-> EV
  SP -- "read raw Market, Bet, Vault, token accounts<br/>recompute 104 invariants" --> M
  SP -- "read" --> V
  SP -- "read" --> B
  VF -- "read raw accounts (exit code 0/1)" --> M
  M --> B
  M <--> V
  VT -- "deposit / withdraw" --> V
  API --> K
  K -- "update_odds, settle, void, claim" --> M
  GS -- "SOL for Demo Wallets" --> BS
  FB -- "place_bet / parlay" --> M
```

## Technical explanation for non-engineers

Think of each football match as a grid of every plausible final score: 0-0, 1-0, 2-1 and so on, up to 5-5, plus three "more than five goals" buckets. For each box, the grid holds one number: how much money the house ends up up or down if the match finishes with that exact score.

When you bet on Home Win with 50 USDC, every box where the home team wins gets a "house pays" amount, and every other box gets "house keeps 50". The worst box on the grid is the most the house can lose on that match. The program has a limit for that worst box, which depends on how big the pool is and how close kick-off is. If your bet would push the worst box past the limit, the program says no. If your bet pulls the worst box back up (because you bet the other side of what others bet), it always says yes.

Because the grid sits on-chain, the app can show you the same grid, before you sign, with your bet added. That is the risk preview. The Risk Room simply draws the real grid and refreshes it. The what-if panel picks one box and shows who would absorb the loss: first a slice of the LPs' money, then the platform's reserve, then the rest of the LPs. That panel is a simulation; nothing is settled until the match is over.

Two more ideas sit on top of the grid. First, if your bet makes the house's worst box less bad, the program rewards you with slightly better odds on your profit (at most +1.5%), and never so much that the worst box gets worse. Second, because the grid and every bet are public accounts, anyone can re-add all the bets, rebuild every grid, and check that the totals the program stored are right and that the vault holds enough money. That is the Proof of Solvency.

## 30-second pitch

"Every sportsbook has a risk desk you cannot see. GoalFi puts it on Solana. For each match, one account holds the house's profit or loss for every possible score, and every bet is checked against it in the same transaction that moves the money. When your bet reduces the house's risk, the program pays you for it: a netting rebate, enforced on-chain, bounded so the worst case can never rise. And you do not have to trust our screen: one command recomputes the whole book's solvency from raw accounts. 104 out of 104 invariants hold. The book prices its own risk, and proves it."

## 90-second pitch

"If you want to bet on a Tuesday night football match, prediction markets often have nobody to take the other side. A traditional bookmaker will, but you cannot see how they manage risk. If you want to be the bookmaker, as an LP, you cannot see how much of your money one match can lose.

GoalFi moves the risk desk on-chain. For every match we keep a 39-state exposure matrix: the house's profit or loss for each exact score, plus three tail buckets. Every bet updates it and is checked against a red line, pool size times a risk factor times time to kick-off, in the same instruction that moves the USDC. Opposite bets net out, so the pool locks less capital.

Here is the new part. If your single bet lowers the house's worst case, the program improves your payout on the profit, up to +1.5%, in proportion to how much of the red line you free, and clamped so the worst case can never go up. The book prices its own risk, with no off-chain pricing signer involved in that adjustment. Every bet event records the exposure before and after, the red line and the rebate. The bet slip shows all of it before you sign, and tells you the largest stake the program will accept.

And you do not have to believe our UI. Proof of Solvency recomputes the book's invariants from raw accounts: every matrix replayed from every bet, locked equals the sum of worst cases, the vault covers every obligation. It runs in your browser in the Risk Room and as `bun scripts/verify.ts`. 104 of 104 hold on our localnet book.

This works on Solana because the risk check, the rebate and the transfer are one cheap atomic instruction, and each match is its own account. GoalFi is the sportsbook that prices its own risk and proves it is solvent."

## Judge FAQ

**1. Is this a real product or a demo?** Honest answer: a working end-to-end prototype on test USDC. The program, keeper, app, rebate and solvency proof work end to end on localnet (`cargo test` 22 passed, vitest 47 passed in `src/solana`, `verify.ts` 104/104); the program is deployed on devnet and the app is public at https://goalfi.fulinlabs.com. We have no users and no volume, and the flow bot's bets are labelled as simulated. The "real user and problem" is the LP who cannot see per-match exposure and the bettor who lacks liquidity on small matches; we have not validated demand with real users.

**2. The oracle is centralised. Why trust it?** Today, the keeper's key sets prices and results, so the oracle is a trusted party. What is bounded: the program refuses a stale price (`OddsStale`), prices come with an odds floor the bettor sets (`OddsMoved`), and the red line limits what a bad price can cost in a single match. The staleness window is `max_odds_age` = 1800 s (`setup.ts`), now bounded on-chain to 60..3600 s. Settlement now requires `now >= kickoff` (error 6020), but the oracle can still move `kickoff` via `update_odds`. What is not solved: the same key also posts final scores and can move `kickoff`, so a malicious or compromised oracle can settle any market with any score and drain up to about TVL across matches (TEST_REPORT finding 3). The red line does not bound that. The path forward is multiple oracle signers, a dispute window on settlement, and result data from more than one provider. We do not claim that today.

**3. Why not an order book?** Order books need a counterparty for every bet. On small football matches liquidity is thin, so many bets would not fill. A pool gives instant fill at a quoted price; the cost is that someone (LPs) holds the risk. Our answer to that cost is the exposure matrix and red line: bounded, visible risk. We are not claiming a pool is better in every case, only for long-tail matches.

**4. What stops LPs from losing everything?** The program refuses any risk-increasing bet that would push one match's worst case past its red line (TVL x alpha x lambda) or the book-wide total of worst cases past TVL (`locked_after <= tvl`, where `tvl` = LP equity + reserve), and a parlay payout is capped at min(5% TVL, 50k USDC). Caveats: parlay liability is booked as slices in each leg's match and released when that match settles while the parlay is still open, so outstanding parlay liability can exceed TVL (TEST_REPORT finding 2); and a wrong oracle score can settle against the pool (finding 3). So this is a bounded-at-bet-time check, not a guarantee. Losses go through a waterfall: first-loss band (3% of equity), then the platform reserve, then LPs pro rata. The waterfall runs per settlement event, so the first-loss band and reserve cap restart on each event; it protects against single large losses, not cumulative drawdown. LPs can still lose money. The Risk Room shows the sum of worst cases (Open liability) against TVL. We have not run a full portfolio stress simulation.

**5. Is it legal? Regulatory?** Not solved. Real-money sports betting is licensed and restricted in most jurisdictions. This prototype uses test USDC on a test network and is not offered to the public as a betting service. Any production launch would need licensing and geo-restrictions or a partnership with a licensed operator. We have not taken legal advice.

**6. What if the keeper dies?** Prices go stale and the program stops accepting bets on those markets (`OddsStale`). Existing bets are safe, and `claim` is permissionless. Settlement and voiding would wait for the keeper (or a replacement oracle key). The keeper exposes `/health`, which reports 503 if no cycle finished in about three intervals. There is no automatic failover yet.

**7. How is the matrix size bounded?** It is a fixed array of 39 signed integers per `Market` account, so the account size is constant regardless of the number of bets. Update cost is constant per bet. The tail buckets (any score above 5 goals, split by home, away, draw) are treated as winning for the bettor whenever any score inside them could win, which is the house-worst case, so the approximation errs conservative. One side effect: a bet on a very high-scoring outcome looks worse than it is.

**8. How are parlays handled? What about correlation?** Parlay legs must be on different matches (the program returns `SameMatch` otherwise), so we avoid correlation within a single match by construction. The liability of a parlay is spread across its legs' matrices with fixed weights, and every leg's red line is checked in the same transaction. This is an allocation rule, not a correlation model: correlation across different matches (for example two league games affected by the same event) is not modelled.

**9. Is the preview exactly what the program does?** The preview uses a TypeScript mirror of the program's integer math, including the netting rebate (same test vectors as `math.rs`). It is covered by unit tests (`risk.test.ts`, `solanaRiskSettlement.test.ts`). `demo.ts` checks that the TS max-loss of the stored matrix equals the program's stored `max_loss` and that a hedge bet gets a rebate on-chain; the preview-versus-program prediction was verified by four manual spot-checks (E2E_LOCALNET). The preview does not model `paused`, market status, the 60 s pre-kickoff close or the odds-age check, so it can show green and the program can still refuse (for example `OddsStale` or `MarketClosed`). The state can still change between preview and signing (someone else's bet lands), so the preview is a prediction about the current state. The slip also sets a minimum-odds guard.

**10. Is the Risk Room data real or mocked?** The matrices, TVL, red lines, reserve and bets come from on-chain accounts. The match names come from the GoalFi data API. Two things are labelled: the what-if settlement is a simulation over real state; bets from the flow bot are labelled "Simulated flow" and use test USDC. Screenshots in `docs/hackathon/screenshots/after/` are from localnet.

**11. Why is the bot there? Isn't that faking volume?** The bot exists so a judge opening the app sees a live book instead of an empty one. It is labelled in the UI and in `flowbots.json`, places small bets with test USDC, is capped per bot per day, and we do not quote its bets as users or volume anywhere. Disclosure: the bot is configured (`FLOW_NET_PCT`, default 50) to pick risk-reducing bets about half the time (`flowbot.ts`), so the netting metric shown live, and the rebates that fire, partly reflect the bot's behaviour.

**12. Can the rebate be gamed?** Not profitably, as far as we can tell, but this is our own analysis and the program has no external audit. The rebate applies only to single bets that strictly reduce the match's worst case, at most +1.5% on the profit part (`MAX_REBATE_BPS` = 150), and it is clamped by `rebate_headroom` so a rebated bet can never raise `max_loss`. Wash trading both sides pays the house margin twice (2.5% on 1X2, 3% on lines), which is larger than the rebate, and only the risk-reducing leg gets any rebate. Parlays get none. Rounding floors toward the vault. Residual risks: the rebate is a real cost to LPs when it fires, the safety of the argument depends on the rebate cap staying below the house margin (true for the current constants; changing them needs a program upgrade), and the quoted price itself is oracle-set. `prop_rebate_never_increases_max_loss` (1,500 random books) checks the safety bound; it does not model economic attacks.

**13. How do I know the UI isn't lying?** You do not have to. `solvency.ts` recomputes the book's invariants from raw accounts and runs in three places: the Risk Room panel, the CLI `bun scripts/verify.ts --rpc <URL>` (exit code 0 or 1) and 11 vitest cases on synthetic tampered books. It replays every single bet and parlay slice into each matrix and compares with the stored matrix and `max_loss`, checks stake and bet counters, locked = sum of worst cases, open stakes, unclaimed payouts, locked <= TVL, vault balance >= open stakes + unclaimed + reserve, payouts if every match ends at its worst score, and gUSDC NAV x supply = LP equity. On our localnet book it reports 104/104. Limits: it proves internal consistency of on-chain state, not that prices or scores are right (the oracle is trusted), and the `reserve` ledger is taken as stated and only checked to be covered by the balance. The count of checks scales with markets and bets.

**14. What would you build next?** Multi-signer oracle with dispute window, portfolio-level exposure cap, a historical risk and NAV chart, mainnet-grade audit, and real-money readiness only with a licensed partner.

## Known limitations

- Screenshots in `screenshots/` are from localnet; the demo video is from the live devnet site.
- Test USDC only. No real-money path and no legal clearance.
- Single trusted oracle key (prices, kickoff, results; `max_odds_age` = 1800 s, bounded 60..3600 s on-chain). No dispute mechanism; the oracle can still move `kickoff`.
- Netting rebate: singles only, at most +1.5% on profit; economic-attack analysis is informal. The vault starts with an empty reserve (it fills from 40% of house profit), so the reserve tier of the waterfall does little at launch.
- Proof of Solvency checks consistency of on-chain accounts, not oracle truth; the `reserve` ledger is taken as stated. It does not fix the parlay-lock caveat (TEST_REPORT finding 2); it makes it visible.
- Per-match red lines and a book-wide `locked <= tvl` cap are enforced at bet time. Caveats: parlay liability is sliced per leg and released as each leg's match settles, and `tvl` includes the reserve. The oracle can post any score, so the cap does not bound oracle abuse.
- Parlays: different matches only; no cross-match correlation model.
- Tail buckets are conservative approximations.
- The what-if panel is a simulation, and previews can go stale between preview and signing.
- Risk Room updates are a websocket trigger plus a full account re-read (3 s polling fallback), not event streaming and not an indexer; events (now with exposure deltas) are not consumed by the app.
- No external audit of the program. Not tested at scale; no benchmarks claimed.
- Wallet support: Demo Wallet tested; Phantom and Solflare via Wallet Standard but manually unverified on this branch.
- Frontend audit findings (two betting entry points, no deep link for match detail, lint warnings) are not all closed; see `AUDIT_FRONTEND.md`.
