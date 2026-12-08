# GoalFi demo video: voiceover script

Video: `goalfi-demo-silent.mp4` (2:38, 1440×810, no audio). Recorded on the live site https://goalfi.fulinlabs.com, Solana devnet, 8 Dec 2026.
Every bet shown is a real devnet transaction.

Read at a calm pace, about 150 words per minute. Each block starts at the timestamp shown; if you finish early, just pause. Numbers in **bold** are on screen at that moment.

---

**0:00 · Risk Room, Barcelona v Manchester City → cursor on the red-line formula**
This is a sportsbook's risk book, made public. Each cell is the house's profit or loss if the match ends on that score, read from a Solana account. The worst cell is capped by a red line: pool size, times a risk factor, times time to kick-off.

**0:17 · bet tape**
Bets on the tape come from a clearly labelled bot using test USDC. Real transactions, so the book is live.

**0:25 · match page → Away Win → stake 350**
Let's back Manchester City. As I type a stake, the slip runs the same risk check the program will run.

**0:36 · Confirm screen: "Will be refused on-chain"**
This stake would push the worst case past the red line, so the program would refuse it: error 6014. The slip shows the largest stake it accepts: **209.92**.

**0:48 · Use → Sign & Place → Bet Placed**
I take it and sign once. Price, risk check, book update and USDC transfer, all in one transaction. The worst case lands exactly on the red line.

**1:03 · Home Win → stake 500 → "Reduces house risk"**
Now the other side. Backing Barcelona takes risk off the house, so it's always accepted, even at the limit. The worst case falls by five hundred dollars.

**1:16 · odds 2.0000 → 2.0032 → green rebate box → Sign**
And the program pays me for it. This is our netting rebate: up to one and a half percent extra on profit, scaled by how much of the red line I free, and clamped so the worst case can never rise. Here, plus **1.60** USDC. The book prices its own risk.

**1:35 · back in the Risk Room, bet tape**
Back in the Risk Room, the grid re-colours and both bets are on the tape, with exposure before and after.

**1:43 · click a red score → "What if it ends…"**
Click any score to see who absorbs a loss: LP first loss, then the reserve, then LPs pro rata. A labelled simulation on live state.

**1:55 · Proof of solvency panel**
You don't have to trust this screen. This panel rebuilds every matrix from every bet, in your browser, and checks that the vault covers every obligation. Sixty-eight of sixty-eight hold.

**2:08 · terminal: `bun scripts/verify.ts`**
The same check runs from a terminal, against any RPC. No UI, no keeper in the loop. Our tests tamper with a cell or hide a bet, and a check turns red. Here: sixty-eight out of sixty-eight.

**2:28 · back to the Risk Room**
GoalFi: the sportsbook that prices its own risk on-chain, and proves it's solvent. One cheap, atomic instruction on Solana. Risk Engine Live.

---

## Recording tips
- Record in a quiet room, phone voice memo is fine. One take per block is easier to fix than one long take.
- Send me the audio file(s) (m4a/mp3/wav) and I'll sync them to the video and export the final MP4.
- If you'd rather record straight over the video, play `goalfi-demo-silent.mp4` muted and read along with the timestamps.
