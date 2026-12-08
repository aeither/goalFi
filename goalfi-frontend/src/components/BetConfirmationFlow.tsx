import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchProfileBets, pollUntilBetIndexed, profileBetsQueryKey } from "@/lib/profileBetsQuery";
import { parlayMatchStatusLabel, ticketMatchStatusLabel, withMatchResultStatus } from "@/lib/ticketMatchStatus";
import { useAppStore } from "@/store/useAppStore";
import { useVaultPlaceBet, useEffectiveUser, generateTicketId, uuidToBigInt } from "@/hooks/useVaultWrites";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import { useScrollLock } from "@/hooks/useScrollLock";
import {
  parseSignBetConflict,
  parseStakeCounterOffer,
  parlayErrorCode,
} from "@/services/riskEngine";
import { parlayErrorMessage } from "@/lib/parlayErrors";
import {
  MARKET_CLOSED_SINGLE_TEXT,
  MATCH_CLOSED_SINGLE_TEXT,
  MAX_PAYOUT_TEXT,
  closedMarketMessage,
  finalBetErrorMessage,
  signBetClosedKind,
  signBetRejectionMessage,
  transportErrorMessage,
} from "@/lib/betErrors";
import {
  BET_NOT_PLACED_TEXT,
  ORDER_EXPIRED_TEXT,
  SEND_BUTTON,
  VAULT_PAUSED_TEXT,
  describeBetWriteError,
  knownVaultErrorMessage,
  vaultErrorName,
} from "@/lib/vaultErrors";
import { useVaultPaused } from "@/hooks/useVaultPaused";
import { encodeBetMarket, encodeParlayMarket, type BetMarketContext } from "@/lib/betMarketEncoding";
import { resolveBetKickoffTimes } from "@/lib/betKickoff";
import { computeCombinedOdds, describeAllowedParlayLegCounts, isSignableParlayLegCount } from "@/lib/parlayUtils";
import type { ParlayLeg } from "@/types/domain";
import { resolveBetMarketContext } from "@/lib/betMarketContext";
import { useParlayQuote } from "@/hooks/useParlayQuote";
import { useParlayConfig } from "@/hooks/useParlayConfig";
import { useSelectionStatuses } from "@/hooks/useSelectionStatuses";
import { BETTING_CLOSED_TEXT, MARKET_SUSPENDED_TEXT, selectionStatusInput } from "@/lib/selectionStatus";
import { BettingSessionError } from "@/lib/bettingSession";
import { friendlyError, programErrorCode } from "@/solana/sdk";
import { programLine } from "@/solana/risk";
import { useRiskPreview, type PreviewLeg } from "@/hooks/useRiskPreview";
import { RiskPreviewPanel } from "@/components/solana/RiskPreviewPanel";
import { OnChainConfirmation } from "@/components/solana/OnChainConfirmation";

/** Transaction signature per placed ticket (bet address). Module-level: the flow can remount after a bet. */
const placedSignatures = new Map<string, string>();
/** House worst case on the match before/after a placed ticket (base units), read off the preview at send time. */
const placedWorstCase = new Map<string, { before: bigint; after: bigint }>();

/** A pre-send check stopped the bet. Show the message on the banner when present. */
class SlipBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlipBlockedError";
  }
}

/** Seconds of signature life we want left before handing it to the wallet; less is re-signed. */
const MIN_SIGNATURE_SECONDS = 3;
import { usdcFromNumber } from "@/lib/odds";

/** What a (re)send of the order carries beyond the slip: see `handleSignAndPlace`. */
interface SignOptions {
  /** Re-quoted legs the player accepted after `ODDS_CHANGED`. */
  legs?: ParlayLeg[];
  /** Re-quoted single price the player accepted after `ODDS_CHANGED`. */
  singleOdds?: ScaledOdds;
  /** Re-quoted total parlay odds the player accepted, exactly as the engine stated them. */
  parlayOdds?: ScaledOdds;
  /** The player confirmed the capped payout (`PAYOUT_CAPPED`). */
  acceptCappedPayout?: boolean;
  /** The payout the engine said the ticket locks; shown on the receipt instead of stake x odds. */
  cappedPayout?: bigint;
}
import {
  USDC_DECIMALS,
  formatBaseUnitsTruncated,
  formatScaledOdds,
  payoutBaseUnits,
  type ScaledOdds,
} from "@/lib/odds";
import { formatTokenAmount } from "@/lib/tokenAmount";
import NetworkOfflineOverlay from "./NetworkOfflineOverlay";
import ShareBetTrigger, { type ShareBetData } from "./ShareBetTicket";
import { BetSubmitted, ParlaySubmitted } from "./BetPlacedScreens";
import { isDebugMode, reportFallback } from "@/lib/fallback";
import { MatchPickerDrawer, uniquePickableMatches } from "./MatchPickerDrawer";
import { SINGLE_BG_STYLE as CONFIRM_BG_STYLE } from "@/lib/betScreenBackground";
import ParlayLegRow from "./ParlayLegRow";
import { SettlementRuleDisclaimer } from "./SettlementRuleNotice";
import { isMatchEnded, isActuallyLive, isMatchFinished, isMatchPast, getMatchStatusInfo } from "@/lib/timeUtils";
import {
  ChevronLeft,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
} from "lucide-react";
import { CaretLeftIcon, ClockCountdownIcon } from "@phosphor-icons/react";
import type { Match } from "@/types/domain";

const WALLET_MISMATCH_TEXT = `This order was prepared for a different wallet. Tap ${SEND_BUTTON} to sign again.`;
const CHECK_SIGNER_COMMAND = "solana program show 3YGNQXegT7ALx2tnxqsPbeXmW1DfMcNvczhmPbQv7Fae";
const CHECK_DOMAIN_COMMAND = CHECK_SIGNER_COMMAND;

/** "Match Status" pill for the Bet Placed screen, off the fixture's live state. */
/** How long a re-quoted price (Odds changed / counter-offer) stays acceptable, in seconds. */
const COUNTER_OFFER_SECONDS = 15;

const singleMatchStatus = (
  match: Parameters<typeof getMatchStatusInfo>[0] | undefined,
): { label: string; tone: "neutral" | "green" | "lime" | "red" } => {
  if (!match) {
    reportFallback("bet-placed-match-status", "fixture not in the matches store");
    return { label: "—", tone: "neutral" };
  }
  const { category, badge } = getMatchStatusInfo(match);
  switch (category) {
    case "live": return { label: badge, tone: "lime" };
    case "finished": return { label: "Finished", tone: "neutral" };
    case "cancelled": return { label: "Cancelled", tone: "red" };
    case "postponed": return { label: "Postponed", tone: "neutral" };
    default: return { label: "Not started yet", tone: "neutral" };
  }
};

const toContractMatchId = (matchId: string, matchLabel: string) => {
  const trimmed = matchId.trim();
  if (!trimmed || !/^\d+$/.test(trimmed) || BigInt(trimmed) <= 0n) {
    throw new Error(`Missing match ID for ${matchLabel || "selected match"} — please reselect this bet`);
  }
  return trimmed;
};

// ── Timer Bar ─────────────────────────────────────────────────
const TimerBar = ({
  seconds,
  onExpire,
}: {
  seconds: number;
  onExpire: () => void;
}) => {
  const [remaining, setRemaining] = useState(seconds);
  const startTimeRef = useRef<number>(performance.now());

  useEffect(() => {
    setRemaining(seconds);
    startTimeRef.current = performance.now();

    const interval = setInterval(() => {
      const elapsed = performance.now() - startTimeRef.current;
      const newRemaining = Math.max(0, seconds - elapsed / 1000);
      setRemaining(newRemaining);

      if (newRemaining <= 0) {
        clearInterval(interval);
        onExpire();
      }
    }, 100);

    return () => clearInterval(interval);
  }, [seconds, onExpire]);

  const pct = (remaining / seconds) * 100;
  const color = remaining <= 1 ? "#EA1955" : remaining <= 2 ? "#FFA500" : "#00E676";

  return (
    <div className="w-full">
      <div className="flex justify-between mb-1.5">
        <span className="font-oxanium text-[11px] text-[#9FBAD4]">
          Offer expires in
        </span>
        <span
          className="font-oxanium font-bold text-[13px]"
          style={{ color }}
        >
          {Math.ceil(remaining)}s
        </span>
      </div>
      <div
        className="w-full h-[4px] rounded-full overflow-hidden"
        style={{ background: "rgba(255,255,255,0.06)" }}
      >
        <div
          className="h-full rounded-full"
          style={{
            width: `${pct}%`,
            background: color,
            boxShadow: `0 0 6px ${color}80`,
            transition: "width 0.1s linear, background 0.3s",
          }}
        />
      </div>
    </div>
  );
};

// ── Securing Odds Toast (Figma node 328:2810) ───────────────
const SecuringOddsToast = ({ onDone }: { onDone: () => void }) => {
  const [remaining, setRemaining] = useState(3);
  const startTimeRef = useRef<number>(performance.now());

  useEffect(() => {
    startTimeRef.current = performance.now();

    const interval = setInterval(() => {
      const elapsed = performance.now() - startTimeRef.current;
      const newRemaining = Math.max(0, 3 - elapsed / 1000);
      setRemaining(newRemaining);

      if (newRemaining <= 0) {
        clearInterval(interval);
        onDone();
      }
    }, 100);

    return () => clearInterval(interval);
  }, [onDone]);

  const pct = (remaining / 3) * 100;

  return (
    <div className="fixed bottom-24 left-1/2 z-[60] w-[92%] max-w-[400px] -translate-x-1/2">
      <div
        className="animate-fade-scale-in rounded-[10px] overflow-hidden"
        style={{
          background: "#0b151f",
          border: "0.5px solid rgba(0,230,118,0.18)",
        }}
      >
        {/* Main content row */}
        <div className="flex items-center gap-3.5 px-[18px] py-4">
          {/* Icon container with green glow */}
          <div
            className="flex items-center justify-center rounded-[12px] size-[42px] flex-shrink-0"
            style={{
              background: "rgba(0,230,118,0.1)",
              border: "0.5px solid rgba(0,230,118,0.5)",
              boxShadow:
                "0 0 4px rgba(0,230,118,0.6), 0 0 8px rgba(0,230,118,0.4)",
            }}
          >
            <ClockCountdownIcon
              size={24}
              weight="fill"
              className="text-[#00E676]"
            />
          </div>
          {/* Text block */}
          <div className="flex-1 min-w-0 flex flex-col gap-[3px]">
            <p className="font-oxanium font-semibold text-[14px] leading-[22px] text-[#F1F9FF]">
              Securing your odds...
            </p>
            <p className="font-oxanium font-normal text-[12px] leading-[18px] text-[#9FBAD4]">
              This market has a 3 second delay
            </p>
          </div>
        </div>
        {/* Bottom progress bar */}
        <div
          className="h-[3px] w-full overflow-hidden"
          style={{ background: "rgba(255,255,255,0.05)" }}
        >
          <div
            className="h-full rounded-r-[2px]"
            style={{
              width: `${pct}%`,
              background: "#00E676",
              boxShadow:
                "0 0 4px rgba(0,230,118,0.6), 0 0 8px rgba(0,230,118,0.4)",
              transition: "width 0.1s linear",
            }}
          />
        </div>
      </div>
    </div>
  );
};

// ── Odds Changed Single ──────────────────────────────────────
const OddsChangedSingle = ({
  matchLabel,
  selection,
  oldOdds,
  newOdds,
  onAccept,
  onDecline,
  onExpire,
}: {
  matchLabel: string;
  selection: string;
  oldOdds: ScaledOdds;
  newOdds: ScaledOdds;
  onAccept: () => void;
  onDecline: () => void;
  onExpire: () => void;
}) => {
  const oddsUp = newOdds > oldOdds;
  // A percentage move is a ratio, not money — the scale cancels, so reading it off the
  // integers is exact and needs no descaling.
  const diffPct = Math.abs(((newOdds - oldOdds) / oldOdds) * 100).toFixed(1);

  return (
    <div
      className="fixed inset-0 z-[65] flex flex-col items-center justify-end overscroll-contain touch-none"
      style={{ background: "rgba(0,0,0,0.6)" }}
    >
      <div
        className="w-full max-w-[430px] rounded-t-[20px] overflow-hidden"
        style={{
          background:
            "linear-gradient(180deg, rgba(13,21,37,0.98) 0%, rgba(8,12,24,0.99) 100%)",
        }}
      >
        {/* Warning stripe */}
        <div
          className="h-[3px] w-full"
          style={{ background: "linear-gradient(90deg, #FFA500, #EA1955)" }}
        />

        <div className="flex flex-col px-5 pt-5 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          {/* Header */}
          <div className="flex items-center gap-3 mb-5">
            <div
              className="w-10 h-10 rounded-[10px] flex items-center justify-center flex-shrink-0"
              style={{
                background: "rgba(255,165,0,0.12)",
                border: "0.5px solid rgba(255,165,0,0.4)",
              }}
            >
              <AlertTriangle className="w-5 h-5 text-[#FFA500]" />
            </div>
            <div>
              <p className="font-oxanium font-bold text-[15px] text-[#F1F9FF]">
                Odds Changed
              </p>
              <p className="font-oxanium font-normal text-[11px] text-[#9FBAD4]">
                Market moved {oddsUp ? "up" : "down"} {diffPct}% since you
                selected
              </p>
            </div>
          </div>

          {/* Match info */}
          <div
            className="rounded-[10px] p-3 mb-4"
            style={{
              background: "rgba(255,255,255,0.03)",
              border: "0.5px solid rgba(255,255,255,0.06)",
            }}
          >
            <p className="font-oxanium font-semibold text-[13px] text-[#F1F9FF] mb-1">
              {selection}
            </p>
            <p className="font-oxanium text-[11px] text-[#9FBAD4]">
              {matchLabel}
            </p>
          </div>

          {/* Was / Now */}
          <div className="flex items-center justify-between mb-5">
            <div className="text-center flex-1">
              <p className="font-oxanium text-[11px] text-[#9FBAD4] mb-1">
                Was
              </p>
              <p className="font-oxanium font-bold text-[20px] text-[#9FBAD4] line-through">
                {formatScaledOdds(oldOdds)}
              </p>
            </div>
            <div className="mx-4">
              {oddsUp ? (
                <TrendingUp className="w-5 h-5 text-[#00E676]" />
              ) : (
                <TrendingDown className="w-5 h-5 text-[#EA1955]" />
              )}
            </div>
            <div className="text-center flex-1">
              <p className="font-oxanium text-[11px] text-[#9FBAD4] mb-1">
                Now
              </p>
              <p
                className="font-oxanium font-bold text-[20px]"
                style={{ color: oddsUp ? "#00E676" : "#EA1955" }}
              >
                {formatScaledOdds(newOdds)}
              </p>
            </div>
          </div>

          {/* Timer */}
          <div className="mb-5">
            <TimerBar seconds={COUNTER_OFFER_SECONDS} onExpire={onExpire} />
          </div>

          {/* Buttons */}
          <div className="flex gap-3">
            <button
              onClick={onDecline}
              className="flex-1 h-[48px] rounded-[10px] font-oxanium font-semibold text-[14px] text-[#9FBAD4]"
              style={{
                background: "rgba(255,255,255,0.06)",
                border: "0.5px solid rgba(255,255,255,0.1)",
              }}
            >
              Cancel Bet
            </button>
            <button
              onClick={onAccept}
              className="flex-1 h-[48px] rounded-[10px] font-oxanium font-semibold text-[14px] text-[#0A0F1A]"
              style={{
                background: "#00E676",
                boxShadow: "0 0 16px rgba(0,230,118,0.3)",
              }}
            >
              Accept New Odds
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Odds Changed Parlay ──────────────────────────────────────
const OddsChangedParlay = ({
  legs,
  oldCombinedOdds,
  newCombinedOdds,
  onAccept,
  onDecline,
  onExpire,
}: {
  legs: Array<{
    matchLabel: string;
    selection: string;
    oldOdds: ScaledOdds;
    newOdds: ScaledOdds;
  }>;
  oldCombinedOdds: ScaledOdds;
  newCombinedOdds: ScaledOdds;
  onAccept: () => void;
  onDecline: () => void;
  onExpire: () => void;
}) => {
  const combinedUp = newCombinedOdds > oldCombinedOdds;

  return (
    <div
      className="fixed inset-0 z-[65] flex flex-col items-center justify-end overscroll-contain touch-none"
      style={{ background: "rgba(0,0,0,0.6)" }}
    >
      <div
        className="w-full max-w-[430px] rounded-t-[20px] overflow-hidden"
        style={{
          background:
            "linear-gradient(180deg, rgba(13,21,37,0.98) 0%, rgba(8,12,24,0.99) 100%)",
        }}
      >
        {/* Warning stripe */}
        <div
          className="h-[3px] w-full"
          style={{ background: "linear-gradient(90deg, #FFA500, #EA1955)" }}
        />

        <div className="flex flex-col px-5 pt-5 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] max-h-[70dvh] overflow-y-auto touch-auto overscroll-contain">
          {/* Header */}
          <div className="flex items-center gap-3 mb-5">
            <div
              className="w-10 h-10 rounded-[10px] flex items-center justify-center flex-shrink-0"
              style={{
                background: "rgba(255,165,0,0.12)",
                border: "0.5px solid rgba(255,165,0,0.4)",
              }}
            >
              <AlertTriangle className="w-5 h-5 text-[#FFA500]" />
            </div>
            <div>
              <p className="font-oxanium font-bold text-[15px] text-[#F1F9FF]">
                Odds Changed
              </p>
              <p className="font-oxanium font-normal text-[11px] text-[#9FBAD4]">
                Some legs have updated odds
              </p>
            </div>
          </div>

          {/* Per-leg changes */}
          <div className="space-y-2 mb-4">
            {legs.map((leg, i) => {
              const legUp = leg.newOdds > leg.oldOdds;
              return (
                <div
                  key={i}
                  className="rounded-[10px] p-3"
                  style={{
                    background: "rgba(255,255,255,0.03)",
                    border: "0.5px solid rgba(255,255,255,0.06)",
                  }}
                >
                  <div className="flex items-center justify-between mb-1">
                    <p className="font-oxanium font-semibold text-[13px] text-[#F1F9FF]">
                      {leg.selection}
                    </p>
                    <div className="flex items-center gap-1">
                      {legUp ? (
                        <TrendingUp className="w-3 h-3 text-[#00E676]" />
                      ) : (
                        <TrendingDown className="w-3 h-3 text-[#EA1955]" />
                      )}
                      <span
                        className="font-oxanium font-bold text-[12px]"
                        style={{ color: legUp ? "#00E676" : "#EA1955" }}
                      >
                        {formatScaledOdds(leg.newOdds)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="font-oxanium text-[11px] text-[#9FBAD4]">
                      {leg.matchLabel}
                    </p>
                    <span className="font-oxanium text-[11px] text-[#9FBAD4] line-through">
                      {formatScaledOdds(leg.oldOdds)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Combined odds change */}
          <div
            className="rounded-[10px] p-3 mb-4"
            style={{
              background: "rgba(255,255,255,0.03)",
              border: "0.5px solid rgba(255,255,255,0.06)",
            }}
          >
            <div className="flex items-center justify-between">
              <p className="font-oxanium font-semibold text-[13px] text-[#F1F9FF]">
                Combined Odds
              </p>
              <div className="flex items-center gap-2">
                <span className="font-oxanium text-[12px] text-[#9FBAD4] line-through">
                  {formatScaledOdds(oldCombinedOdds)}
                </span>
                {combinedUp ? (
                  <TrendingUp className="w-3 h-3 text-[#00E676]" />
                ) : (
                  <TrendingDown className="w-3 h-3 text-[#EA1955]" />
                )}
                <span
                  className="font-oxanium font-bold text-[14px]"
                  style={{ color: combinedUp ? "#00E676" : "#EA1955" }}
                >
                  {formatScaledOdds(newCombinedOdds)}
                </span>
              </div>
            </div>
          </div>

          {/* Timer */}
          <div className="mb-5">
            <TimerBar seconds={COUNTER_OFFER_SECONDS} onExpire={onExpire} />
          </div>

          {/* Buttons */}
          <div className="flex gap-3">
            <button
              onClick={onDecline}
              className="flex-1 h-[48px] rounded-[10px] font-oxanium font-semibold text-[14px] text-[#9FBAD4]"
              style={{
                background: "rgba(255,255,255,0.06)",
                border: "0.5px solid rgba(255,255,255,0.1)",
              }}
            >
              Cancel Parlay
            </button>
            <button
              onClick={onAccept}
              className="flex-1 h-[48px] rounded-[10px] font-oxanium font-semibold text-[14px] text-[#0A0F1A]"
              style={{
                background: "#00E676",
                boxShadow: "0 0 16px rgba(0,230,118,0.3)",
              }}
            >
              Accept New Odds
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ── Main Flow ────────────────────────────────────────────────
/** One 40px summary line with its hairline — the Bet Summary rows of Figma 3378:4187. */
const ConfirmRow = ({
  label,
  value,
  labelTone = "primary",
  valueTone = "primary",
}: {
  label: string;
  value: string;
  labelTone?: "primary" | "secondary";
  valueTone?: "primary" | "green";
}) => (
  <div className="flex h-[40.25px] items-center justify-between border-b border-[rgba(241,249,255,0.07)]">
    <span
      className={`font-oxanium font-normal text-[12px] leading-[18px] ${labelTone === "secondary" ? "text-[#9FBAD4]" : "text-[#F1F9FF]"}`}
    >
      {label}
    </span>
    <span
      className={`font-oxanium font-semibold text-[14px] leading-[22px] ${valueTone === "green" ? "text-[#00E676]" : "text-[#F1F9FF]"}`}
    >
      {value}
    </span>
  </div>
);

const BetConfirmationFlow = () => {
  const { address: effectiveAddress } = useEffectiveUser();
  const { placeBet, hash, isPending, error: writeError, receipt, reset, smartAccount: vaultSmartAccount } = useVaultPlaceBet();
  const address = vaultSmartAccount ?? effectiveAddress;
  // The send handler can still be awaiting /sign-bet when the connected wallet changes.
  const senderAddressRef = useRef(address);
  useLayoutEffect(() => {
    senderAddressRef.current = address;
  }, [address]);
  const { isOnline } = useNetworkStatus();
  const queryClient = useQueryClient();

  const {
    betFlowOpen,
    betFlowMode,
    betFlowType,
    betFlowPhase,
    betFlowMatchLabel,
    betFlowMatchId,
    betFlowKickoffTime,
    betFlowSelection,
    betFlowOdds,
    betFlowStake,
    betFlowPotentialPayout,
    betFlowTicketId,
    betFlowParlayLegs,
    betFlowNewOdds,
    betFlowError,
    betFlowStatus,
    closeBetFlow,
    setBetFlowPhase,
    setBetFlowNewOdds,
    setBetFlowError,
    applyBetFlowQuote,
    clearParlayCart,
    showToast,
    setActiveTab,
    matches,
    bettingPaused,
  } = useAppStore();
  // The vault's pause flag (QA #53), re-read as the slip opens and after a failed send: a
  // paused vault refuses every bet, so Sign & Place Bet is blocked while it is set.
  const { refetch: refetchVaultPaused } = useVaultPaused(betFlowOpen && betFlowMode === "place");

  // Live prices on the confirm page, as on the cart and stake sheet: the slip opened with the
  // quote the player accepted, but it must not sit frozen while the engine's prices move.
  // A rise or small fall is written into the slip; a fall past the tolerance stays pending
  // here and is put to the player by the sign step's re-quote prompt.
  const parlayConfig = useParlayConfig();
  const liveQuoteState = useParlayQuote({
    legs: betFlowParlayLegs,
    stakeBaseUnits: betFlowStake,
    matches,
    enabled:
      betFlowOpen && betFlowMode === "place" && betFlowType === "parlay" && betFlowPhase === "confirm" && betFlowStake > 0n,
    refreshSeconds: Math.floor(parlayConfig.quoteTtlSeconds * 0.8),
    ttlSeconds: parlayConfig.quoteTtlSeconds,
  });
  const liveQuoteExpired = liveQuoteState.expired;
  const liveQuote = liveQuoteState.status === "ready" ? liveQuoteState.quote : null;
  const livePending = liveQuoteState.status === "ready" ? liveQuoteState.pendingQuote : null;
  useEffect(() => {
    if (!liveQuote || usdcFromNumber(liveQuote.stake) !== betFlowStake) return;
    const legs = betFlowParlayLegs.map((leg) => {
      const priced = liveQuote.legs.find((q) => String(q.matchId) === String(leg.matchId));
      return priced ? { ...leg, odds: Math.round(priced.odds * 1000) } : leg;
    });
    const payout = usdcFromNumber(liveQuote.estimatedPayout);
    const same =
      liveQuote.combinedOddsScaled === betFlowOdds &&
      payout === betFlowPotentialPayout &&
      legs.every((leg, i) => leg.odds === betFlowParlayLegs[i].odds);
    if (same) return;
    applyBetFlowQuote({ odds: liveQuote.combinedOddsScaled, legs, potentialPayout: payout });
  }, [liveQuote, betFlowStake, betFlowOdds, betFlowPotentialPayout, betFlowParlayLegs, applyBetFlowQuote]);

  // Live market state of the slip's picks (#113/#56), polled while the confirm page is up and
  // asked once more on Sign & Place. SUSPENDED blocks Confirm until it reopens; CLOSED ends
  // the slip; a single whose price moved shows old -> new and waits for the player to accept.
  const slipStatusInputs = useMemo(
    () =>
      betFlowType === "parlay"
        ? betFlowParlayLegs.map((leg) => selectionStatusInput(leg, matches))
        : [selectionStatusInput({ matchId: betFlowMatchId, matchLabel: betFlowMatchLabel, selection: betFlowSelection }, matches)],
    [betFlowType, betFlowParlayLegs, betFlowMatchId, betFlowMatchLabel, betFlowSelection, matches],
  );
  const { statuses: slipStatuses, refresh: refreshSlipStatuses } = useSelectionStatuses(
    slipStatusInputs,
    betFlowOpen && betFlowMode === "place" && betFlowPhase === "confirm",
  );
  const slipSuspended = slipStatuses.some((status) => status?.status === "SUSPENDED");
  const slipClosed = slipStatuses.some((status) => status?.status === "CLOSED");
  // A single's new price, waiting for "Accept new odds". Null when the price stands.
  const [singleOddsChange, setSingleOddsChange] = useState<{ oldOdds: ScaledOdds; newOdds: ScaledOdds } | null>(null);
  useEffect(() => {
    setSingleOddsChange(null);
  }, [betFlowOpen, betFlowMatchId, betFlowSelection]);
  const singleStatusOdds = betFlowType === "single" && slipStatuses[0]?.status === "OPEN" ? slipStatuses[0].odds : null;
  useEffect(() => {
    if (singleStatusOdds === null || singleStatusOdds === betFlowOdds) {
      setSingleOddsChange(null);
      return;
    }
    setSingleOddsChange({ oldOdds: betFlowOdds, newOdds: singleStatusOdds });
  }, [singleStatusOdds, betFlowOdds]);

  // Risk preview: the on-chain book and red line, read live, and the program's own acceptance check
  // run on this slip (single: one leg; parlay: every leg's slice). Encoding is the same one the
  // send handler uses, so what is previewed is what gets signed.
  const previewLegs = useMemo<PreviewLeg[]>(() => {
    if (!betFlowOpen || betFlowMode !== "place") return [];
    try {
      if (betFlowType === "parlay") {
        const enc = encodeParlayMarket(
          betFlowParlayLegs.map((leg) => ({
            selection: leg.selection,
            context: resolveBetMarketContext(leg.matchId, leg.matchLabel, matches),
            explicit: leg.explicitPick,
          })),
        );
        if (enc.ambiguousLegIndexes.length > 0) return [];
        return betFlowParlayLegs.map((leg, i) => ({
          matchId: String(leg.matchId),
          label: leg.matchLabel,
          marketType: enc.legEncodings[i].marketType,
          selectionIndex: enc.legEncodings[i].selectionIndex,
          homeLine: Number(enc.legEncodings[i].lineValue),
        }));
      }
      if (!/^\d+$/.test(betFlowMatchId.trim())) return [];
      const enc = encodeBetMarket(betFlowSelection, resolveBetMarketContext(betFlowMatchId, betFlowMatchLabel, matches));
      if (enc.ambiguous) return [];
      return [
        {
          matchId: betFlowMatchId.trim(),
          label: betFlowMatchLabel,
          marketType: enc.marketType,
          selectionIndex: enc.selectionIndex,
          homeLine: Number(enc.lineValue),
        },
      ];
    } catch {
      return [];
    }
  }, [betFlowOpen, betFlowMode, betFlowType, betFlowParlayLegs, betFlowMatchId, betFlowMatchLabel, betFlowSelection, matches]);
  const riskPreview = useRiskPreview({
    legs: previewLegs,
    stake: betFlowStake,
    enabled: betFlowOpen && betFlowMode === "place" && (betFlowPhase === "confirm" || betFlowPhase === "securing"),
  });
  const riskBlocked = riskPreview.status === "ready" && riskPreview.blocking;
  const riskPreviewRef = useRef(riskPreview);
  riskPreviewRef.current = riskPreview;

  const closeSlipForClosedMarket = useCallback((closedMatchIds: readonly string[]) => {
    const store = useAppStore.getState();
    if (store.betFlowType === "parlay") {
      // Legs that came from the cart leave it; a one-click smart parlay never touched it.
      const closedIds = new Set(closedMatchIds);
      store.parlayCart
        .filter((leg) => closedIds.has(String(leg.matchId)) && store.betFlowParlayLegs.some((l) => l.id === leg.id))
        .forEach((leg) => store.removeParlayLeg(leg.id, true));
    }
    store.closeBetFlow();
    store.showToast(BETTING_CLOSED_TEXT, { variant: "warning" });
  }, []);
  useEffect(() => {
    if (!slipClosed || betFlowPhase !== "confirm") return;
    closeSlipForClosedMarket(
      slipStatuses.flatMap((status) => (status?.status === "CLOSED" ? [String(status.matchId)] : [])),
    );
  }, [slipClosed, slipStatuses, betFlowPhase, closeSlipForClosedMarket]);

  // An opened ticket's MATCH STATUS comes off `/profile/bets` `matchStatus`, not the bet's own
  // status (which stays "pending" while the match is live). Polled like the match page while open.
  const showingTicketDetails = betFlowOpen && betFlowMode !== "place" && betFlowPhase === "submitted";
  const { data: ticketBets } = useQuery({
    queryKey: profileBetsQueryKey(address),
    enabled: showingTicketDetails && !!address,
    queryFn: () => fetchProfileBets(address as `0x${string}`),
    staleTime: 10_000,
    refetchInterval: showingTicketDetails ? 10_000 : false,
    retry: false,
  });
  const liveTicket = useMemo(() => {
    if (!showingTicketDetails || !ticketBets || !betFlowTicketId) return undefined;
    const id = String(betFlowTicketId);
    const all = [...ticketBets.active.singles, ...ticketBets.finished.singles];
    const parlays = [...ticketBets.active.parlays, ...ticketBets.finished.parlays];
    return {
      single: all.find((b) => b.ticketId === id),
      parlay: parlays.find((b) => b.ticketId === id),
    };
  }, [showingTicketDetails, ticketBets, betFlowTicketId]);

  // One ref-counted lock for the whole flow: confirm, securing, odds-changed and
  // submitted are separate returns below, and every one of them covers `.app-shell`.
  useScrollLock(betFlowOpen);

  const [showSecuringToast, setShowSecuringToast] = useState(false);
  const [txSubmitted, setTxSubmitted] = useState(false);
  const [showNetworkOverlay, setShowNetworkOverlay] = useState(false);
  const [networkOverlayPhase, setNetworkOverlayPhase] = useState<"signing" | "confirm">("confirm");
  const [showDebugPanel, setShowDebugPanel] = useState(false);
  const [invalidSignerError, setInvalidSignerError] = useState(false);
  const debugAvailable = isDebugMode() || invalidSignerError;
  const [shareData, setShareData] = useState<ShareBetData | null>(null);
  const [oddsChangedData, setOddsChangedData] = useState<{
    oldOdds: number;
    newOdds: number;
    parlayLegs?: Array<{
      matchLabel: string;
      selection: string;
      oldOdds: number;
      newOdds: number;
    }>;
    oldCombinedOdds?: number;
    newCombinedOdds?: number;
    /** What to sign if the player accepts: the re-quoted legs, or the re-quoted single price. */
    legs?: ParlayLeg[];
    singleOdds?: ScaledOdds;
    parlayOdds?: ScaledOdds;
  } | null>(null);
  // Set when the engine answered PAYOUT_CAPPED: the ticket locks `cappedPayout`, not stake x odds.
  const [cappedPrompt, setCappedPrompt] = useState<{ cappedPayout?: bigint; maxEffectiveStake?: bigint } | null>(null);

  const [stakeOffer, setStakeOffer] = useState<bigint | null>(null);
  // The offer comes from a single over the max-payout cap, not from match capacity.
  const [stakeOfferIsPayoutCap, setStakeOfferIsPayoutCap] = useState(false);
  useEffect(() => {
    setStakeOffer(null);
    setStakeOfferIsPayoutCap(false);
    setCappedPrompt(null);
  }, [betFlowOpen, betFlowStake]);

  // AbortController ref for the in-flight signBet request
  const abortControllerRef = useRef<AbortController | null>(null);
  // Track whether we are actively signing to trigger network-disconnect cleanup
  const isSigningRef = useRef(false);
  // The confirm attempt currently in flight (its `flightRef` number), or null. Unlike
  // `isSigningRef` it is per attempt: a slip changed mid-flight starts a new number, so a stale
  // attempt stuck on a wallet prompt cannot block the new slip, while a second tap on the SAME
  // slip — which would mint a second ticket and ask for a second signature — is refused.
  const activeFlightRef = useRef<number | null>(null);
  // Which confirm attempt is current. Closing or re-staking the slip does not stop an attempt
  // already past /sign-bet (its balance and allowance reads, the wallet), so a failure from the
  // old stake used to land on the NEW slip: a $1 slip showing "10 USDC needed". Every attempt
  // takes a number; only the latest may write the error banner or clear the shared refs.
  const flightRef = useRef(0);
  useEffect(() => {
    flightRef.current += 1;
    abortControllerRef.current?.abort("slip-changed");
    setInvalidSignerError(false);
    setShowDebugPanel(false);
  }, [betFlowOpen, betFlowStake, betFlowMatchId, betFlowSelection]);

  // Watch for on-chain transaction completion
  useEffect(() => {
    if (!txSubmitted) return;

    // A mined-but-reverted transaction resolves as a *successful* receipt query, so the status
    // has to be read: otherwise a reverted bet is celebrated as placed.
    const reverted = false; // Solana: a failed transaction throws from sendTransaction instead
    if (receipt.isSuccess && !reverted) {
      setTxSubmitted(false);
      setShowSecuringToast(false);
      setBetFlowPhase("submitted");
      // Empty the slip now, not on Done: "Next bet" and the system back button leave the
      // receipt without Done, and the placed legs would sit in the slip to be bet twice.
      // A one-click smart parlay never touched the slip, so it must not empty it.
      const { betFlowMode: mode, betFlowType: type, betFlowParlayLegs: legs, parlayCart: cart } = useAppStore.getState();
      if (mode === "place" && type === "parlay" && legs.every((leg) => cart.some((cartLeg) => cartLeg.id === leg.id))) {
        clearParlayCart();
      }
      setActiveTab(2);
      // The bet is mined but not yet indexed (about 5s, up to ~11s), so one refetch here would read
      // the list too early. Poll until this ticket shows up; every surface that reads bets shares
      // the query, and the wallet's open-bets / P&L tiles are nudged once it lands.
      if (address) {
        pollUntilBetIndexed({
          queryClient,
          address,
          ticketId: useAppStore.getState().betFlowTicketId,
          onIndexed: () => useAppStore.getState().bumpPortfolioRefresh(),
        });
      }
      reset();
    } else if (reverted || receipt.isError || (writeError && !receipt.isLoading)) {
      // `receipt.isError` without a write error or a revert means we lost sight of the
      // transaction, not that it failed: it may well have mined. Say so, and keep looking for
      // the ticket, instead of inviting a retry that would place the bet twice.
      const lostSight = !reverted && !writeError && receipt.isError;
      if (lostSight && address) {
        pollUntilBetIndexed({
          queryClient,
          address,
          ticketId: useAppStore.getState().betFlowTicketId,
          onIndexed: () => useAppStore.getState().bumpPortfolioRefresh(),
        });
      }
      setTxSubmitted(false);
      setShowSecuringToast(false);
      if (vaultErrorName(writeError) === "InvalidSigner") {
        setInvalidSignerError(true);
        setShowDebugPanel(true);
      }
      // Never the wallet's raw error (viem's dump names the call, its args and the selector).
      // A mined revert carries no reason; if the vault turns out to be paused, that is why.
      setBetFlowError(
        lostSight
          ? "We couldn't confirm your bet yet. Check Active bets before trying again."
          : writeError
            ? describeBetWriteError(writeError)
            : BET_NOT_PLACED_TEXT,
      );
      if (!lostSight) {
        void refetchVaultPaused().then(({ data }) => {
          if (data === true && useAppStore.getState().betFlowPhase === "confirm") setBetFlowError(VAULT_PAUSED_TEXT);
        });
      }
      setBetFlowPhase("confirm");
      reset();
    }
  }, [txSubmitted, receipt.isSuccess, receipt.data, receipt.isError, receipt.isLoading, writeError, setBetFlowPhase, setBetFlowError, setActiveTab, clearParlayCart, reset, queryClient, address, refetchVaultPaused]);

  // ── Network disconnect mid-flight handler ─────────────────
  useEffect(() => {
    if (isOnline) return; // only act when going offline
    if (!isSigningRef.current) {
      // Offline but not actively signing — show generic overlay
      if (betFlowOpen && betFlowPhase === "confirm") {
        setNetworkOverlayPhase("confirm");
        setShowNetworkOverlay(true);
      }
      return;
    }

    // OFFLINE while signing — abort everything, reset state, show overlay
    abortControllerRef.current?.abort("network-disconnect");
    abortControllerRef.current = null;
    isSigningRef.current = false;

    setTxSubmitted(false);
    setShowSecuringToast(false);
    setBetFlowError("Connection lost during signing. Please reconnect and try again.");
    setBetFlowPhase("confirm");
    reset();

    setNetworkOverlayPhase("signing");
    setShowNetworkOverlay(true);
  }, [isOnline, betFlowOpen, betFlowPhase, setBetFlowPhase, setBetFlowError, reset]);

  // Fetch risk engine signature and place bet on-chain
  const handleSignAndPlace = useCallback(async (opts?: SignOptions) => {
    if (!address) {
      // Signed out under an open confirm page: say so rather than leaving a dead button.
      setBetFlowError("Your session ended. Sign in again to place this bet. Nothing was charged.");
      return;
    }
    if (activeFlightRef.current !== null && activeFlightRef.current === flightRef.current) return;
    // A paused vault refuses the bet on-chain; stop before anything is signed.
    if (useAppStore.getState().bettingPaused) {
      setBetFlowError(VAULT_PAUSED_TEXT);
      return;
    }
    // A re-confirmed re-quote signs the prices the player just accepted, not the ones the
    // slip opened with; the store catches up through `applyBetFlowQuote`.
    const legsForSign = opts?.legs ?? betFlowParlayLegs;
    const oddsForSign = opts?.singleOdds ?? betFlowOdds;

    // Guard: do not start signing while offline
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setNetworkOverlayPhase("confirm");
      setShowNetworkOverlay(true);
      return;
    }

    setBetFlowError(null);
    setInvalidSignerError(false);
    setShowDebugPanel(false);
    setBetFlowPhase("securing");
    setShowSecuringToast(true);
    isSigningRef.current = true;
    const flight = ++flightRef.current;
    activeFlightRef.current = flight;
    const superseded = () => flight !== flightRef.current;

    // Create abort controller for this signing flight
    const ac = new AbortController();
    abortControllerRef.current = ac;

    try {

      // The picks' market state, once more right before signing (#113/#56). No answer (endpoint
      // not deployed, request failed) is not a refusal: /sign-bet still checks the market.
      const preflight = await refreshSlipStatuses();
      if (superseded()) throw new Error("aborted: the slip changed while checking the market");
      if (preflight) {
        const closed = preflight.filter((status) => status?.status === "CLOSED");
        if (closed.length > 0) {
          closeSlipForClosedMarket(closed.map((status) => String(status!.matchId)));
          throw new SlipBlockedError("");
        }
        if (preflight.some((status) => status?.status === "SUSPENDED")) {
          throw new SlipBlockedError(`${MARKET_SUSPENDED_TEXT}. You can place this bet once it reopens.`);
        }
        const fresh = betFlowType === "single" && preflight[0]?.status === "OPEN" ? preflight[0].odds : null;
        if (fresh !== null && fresh !== oddsForSign) {
          setSingleOddsChange({ oldOdds: oddsForSign, newOdds: fresh });
          throw new SlipBlockedError("");
        }
      }

      const ticketId = uuidToBigInt(generateTicketId());
      const isParlay = betFlowType === "parlay";
      const matchEntries = isParlay
        ? legsForSign.map((leg) => ({ matchId: leg.matchId, matchLabel: leg.matchLabel, kickoffTime: leg.kickoffTime }))
        : [{ matchId: betFlowMatchId, matchLabel: betFlowMatchLabel, kickoffTime: betFlowKickoffTime }];

      // The signer only accepts the allowed leg counts; anything else 400s after the user
      // has already committed a stake, so stop it here with a message they can act on.
      if (isParlay && !isSignableParlayLegCount(matchEntries.length)) {
        throw new Error(
          `Parlays must have exactly ${describeAllowedParlayLegCounts()} legs — this one has ${matchEntries.length}. Add or remove a leg and try again.`,
        );
      }

      const matchIds = matchEntries.map(({ matchId, matchLabel }) =>
        toContractMatchId(matchId, matchLabel),
      );

      const kickoffTimes = resolveBetKickoffTimes(matchEntries, matches);

      // Pre-check match state for all legs before calling backend
      for (const { matchId, matchLabel } of matchEntries) {
        const match = matches.find((m) => m.id === matchId);
        if (!match) continue;
        if (isMatchEnded(match)) {
          throw new Error(`"${matchLabel}" has already ended — betting is closed`);
        }
        if (isActuallyLive(match)) {
          throw new Error(`"${matchLabel}" is in progress — betting is closed`);
        }
      }

      // Team-named selections ("FK Crvena Zvezda Win") only reveal which side was
      // picked when read against the match, so hand the encoder both team names.
      const encodedLeg = isParlay
        ? { selection: legsForSign[0]?.selection ?? "", matchId: legsForSign[0]?.matchId ?? "", matchLabel: legsForSign[0]?.matchLabel ?? "" }
        : { selection: betFlowSelection, matchId: betFlowMatchId, matchLabel: betFlowMatchLabel };

      const parlayMarketEncoding = isParlay
        ? encodeParlayMarket(
            legsForSign.map((leg) => ({
              selection: leg.selection,
              context: resolveBetMarketContext(leg.matchId, leg.matchLabel, matches),
              explicit: leg.explicitPick,
            })),
          )
        : null;

      const marketEncoding =
        parlayMarketEncoding ??
        encodeBetMarket(
          encodedLeg.selection,
          resolveBetMarketContext(encodedLeg.matchId, encodedLeg.matchLabel, matches),
        );

      if (marketEncoding.ambiguous) {
        throw new Error(
          `Couldn't tell which side "${encodedLeg.selection}" refers to for ${encodedLeg.matchLabel || "this match"} — please reselect this bet from the match page`,
        );
      }

      // Every leg is signed with its own pick and settled from it (ADR-006), so a leg whose
      // side is a guess would be settled on the guess. Leg 1 is covered above.
      const ambiguousLeg = parlayMarketEncoding?.ambiguousLegIndexes
        .map((index) => legsForSign[index])
        .find(Boolean);
      if (ambiguousLeg) {
        throw new Error(
          `Couldn't tell which side "${ambiguousLeg.selection}" refers to for ${ambiguousLeg.matchLabel || "this match"} — please remove that leg and pick it again`,
        );
      }

      // `placeBet` carries ONE market for the whole ticket, so a parlay whose legs sit on
      // different markets is recorded on-chain as N legs of leg 1's market. Nothing settles
      // off that copy — the signer records each leg's own pick (`legs[]` below) and ADR-006
      // decides every leg from it — but the chain's record is wrong for the legs named
      // here. Logged, not blocked; it goes away when the vault takes per-leg arrays.
      if (parlayMarketEncoding && parlayMarketEncoding.divergentLegIndexes.length > 0) {
        console.warn(
          `⚠️ Mixed-market parlay: the ticket is placed as ${parlayMarketEncoding.marketTypeKey}` +
            ` (selectionIndex ${parlayMarketEncoding.selectionIndex}, line ${parlayMarketEncoding.line}) from leg 1,` +
            ` so leg(s) ${parlayMarketEncoding.divergentLegIndexes.map((index) => index + 1).join(", ")} are` +
            ` recorded on-chain with a market they were not picked on.`,
          parlayMarketEncoding.divergentLegIndexes.map((index) => legsForSign[index]?.selection),
        );
      }

      // Solana: no off-chain signature. `place_bet` / `place_parlay` read the live price from the
      // match's on-chain price board, book the ticket into the 39-state risk matrix and check the
      // red line atomically. `minOdds` is the player's quote less a 2% slippage allowance; the
      // program refuses anything worse (OddsMoved) and books at the board price otherwise.
      const legEncodings = isParlay ? parlayMarketEncoding!.legEncodings : [marketEncoding];
      const withSlippage = (o: number) => Math.floor(o * 0.98);
      const combinedOdds = isParlay
        ? (opts?.parlayOdds ?? (betFlowOdds || computeCombinedOdds(legsForSign)))
        : oddsForSign;
      const selections = matchIds.map((matchId, index) => ({
        matchId,
        marketType: legEncodings[index].marketType,
        selectionIndex: legEncodings[index].selectionIndex,
        // The UI's handicap line is home-referenced; the program wants the picked side's line.
        line: programLine(legEncodings[index].marketType, legEncodings[index].selectionIndex, Number(legEncodings[index].lineValue)),
        minOdds: withSlippage(isParlay ? legsForSign[index].odds : oddsForSign),
      }));
      void ticketId;
      void kickoffTimes;
      if (superseded()) throw new Error("aborted: the slip changed before signing");
      if (!address || senderAddressRef.current !== address) throw new SlipBlockedError(WALLET_MISMATCH_TEXT);

      // Snapshot the preview before signing: once the bet lands, the live market refresh recomputes the
      // preview against the post-bet matrix, which would double-count this ticket on the receipt.
      const previewAtSign = riskPreviewRef.current;
      const { bet, signature } = await placeBet({
        isParlay,
        selections,
        stake: betFlowStake,
        minCombinedOdds: isParlay ? withSlippage(combinedOdds) : undefined,
      });
      useAppStore.getState().setBetFlowTicketId(bet);
      placedSignatures.set(String(bet), signature);
      const firstLeg = previewAtSign.status === "ready" ? previewAtSign.decision.legs[0] : undefined;
      if (firstLeg) placedWorstCase.set(String(bet), { before: firstLeg.oldLoss, after: firstLeg.newLoss });

      setTxSubmitted(true);
    } catch (e: unknown) {
      // A newer slip owns the banner, the phase and the refs now; this failure is not its.
      if (superseded()) return;
      if (e instanceof BettingSessionError || e instanceof SlipBlockedError) {
        // No transaction was sent. Keep the slip and cart ready for another attempt.
        setShowSecuringToast(false);
        setBetFlowPhase("confirm");
        if (e.message) setBetFlowError(e.message);
        return;
      }
      const isAbort =
        e instanceof Error &&
        (e.name === "AbortError" || e.message.includes("aborted"));
      // Silently swallow abort errors — the network overlay already handles UX
      if (isAbort) {
        setShowSecuringToast(false);
        setBetFlowPhase("confirm");
        isSigningRef.current = false;
        abortControllerRef.current = null;
        return;
      }
      const solanaCode = programErrorCode(e);
      if (solanaCode !== null || /reject|denied|cancel/i.test(String((e as Error)?.message ?? ""))) {
        console.error("❌ place bet error:", e);
        setShowSecuringToast(false);
        setBetFlowError(friendlyError(e));
        setBetFlowPhase("confirm");
        if (solanaCode === 6011) useAppStore.getState().reloadMatches();
        return;
      }
      const conflict = parseSignBetConflict(e);
      // Parlays answer PAYOUT_CAPPED with a quote to accept; a single is refused with the
      // largest stake that fits under the cap, and never gets the accept-capped confirm.
      const singlePayoutCapped = betFlowType === "single" && conflict?.code === "PAYOUT_CAPPED";
      const rawOffer = conflict?.code === "PAYOUT_CAPPED" && !singlePayoutCapped ? null : parseStakeCounterOffer(e);
      const offeredStake = rawOffer !== null && rawOffer < betFlowStake ? rawOffer : null;
      setStakeOffer(offeredStake);
      setStakeOfferIsPayoutCap(singlePayoutCapped && offeredStake !== null);
      if (singlePayoutCapped) {
        setShowSecuringToast(false);
        setBetFlowPhase("confirm");
        if (offeredStake === null) setBetFlowError(MAX_PAYOUT_TEXT);
        return;
      }
      if (conflict) {
        // Not signed: the engine wants the player to look at a new price or a capped win
        // first. Nothing here is an error to debug, so it never reaches the banner.
        setShowSecuringToast(false);
        setBetFlowPhase("confirm");
        if (conflict.code === "PAYOUT_CAPPED") {
          setCappedPrompt({ cappedPayout: conflict.cappedPayout, maxEffectiveStake: conflict.maxEffectiveStake });
        } else if (
          betFlowType === "parlay" &&
          conflict.code === "ODDS_CHANGED" &&
          conflict.legOdds &&
          legsForSign.every((leg) => conflict.legOdds!.some((l) => l.matchId === String(leg.matchId)))
        ) {
          const latestByMatch = new Map(conflict.legOdds.map((l) => [l.matchId, l.odds]));
          const nextLegs = legsForSign.map((leg) => ({ ...leg, odds: latestByMatch.get(String(leg.matchId)) ?? leg.odds }));
          const oldTotal = betFlowOdds || computeCombinedOdds(legsForSign);
          const newTotal = conflict.totalOdds ?? computeCombinedOdds(nextLegs);
          setOddsChangedData({
            oldOdds: oldTotal,
            newOdds: newTotal,
            parlayLegs: legsForSign.map((leg, index) => ({
              matchLabel: leg.matchLabel,
              selection: leg.selection,
              oldOdds: leg.odds,
              newOdds: nextLegs[index].odds,
            })),
            oldCombinedOdds: oldTotal,
            newCombinedOdds: newTotal,
            legs: nextLegs,
            parlayOdds: newTotal,
          });
          setBetFlowPhase("odds-changed");
        } else if (betFlowType === "single" && conflict.code === "ODDS_CHANGED" && conflict.totalOdds !== undefined) {
          setOddsChangedData({ oldOdds: oddsForSign, newOdds: conflict.totalOdds, singleOdds: conflict.totalOdds });
          setBetFlowPhase("odds-changed");
        } else if (betFlowType === "single" && conflict.code === "PRICE_CHANGED" && conflict.quotedOdds !== undefined) {
          // A single bet's price moved: the engine hands back the price it would sign now.
          setOddsChangedData({ oldOdds: oddsForSign, newOdds: conflict.quotedOdds, singleOdds: conflict.quotedOdds });
          setBetFlowPhase("odds-changed");
        } else {
          setBetFlowError("Odds changed while you were confirming. Tap Back and open the bet again to see the current prices.");
        }
        return;
      }
      console.error("❌ placeBet error:", e);
      let fullMessage = e instanceof Error ? e.message : BET_NOT_PLACED_TEXT;
      const parlayCode = parlayErrorCode(e);
      const closedKind = betFlowType === "single" ? signBetClosedKind(e) : null;
      // Engine refusals by code (capacity, paused, stake range) in our own words: the engine's
      // "GoalFi Risk: …" text names no button. A counter-offer keeps "Use suggested stake".
      const engineRejection = signBetRejectionMessage(e, { hasSuggestedStake: offeredStake !== null });
      if (closedKind === "match") {
        fullMessage = MATCH_CLOSED_SINGLE_TEXT;
      } else if (closedKind === "market") {
        fullMessage = MARKET_CLOSED_SINGLE_TEXT;
        // The market is suspended: pull fresh odds so the selection greys out behind the slip.
        useAppStore.getState().reloadMatches();
      } else if (engineRejection) {
        fullMessage = engineRejection;
      } else if (parlayCode) {
        fullMessage = parlayErrorMessage(parlayCode, fullMessage);
      } else if (knownVaultErrorMessage(e)) {
        fullMessage = knownVaultErrorMessage(e)!;
      } else if (/BetExpired/i.test(fullMessage)) {
        fullMessage = ORDER_EXPIRED_TEXT;
      } else if (/insufficient usdc balance|user (rejected|denied)|rejected the request/i.test(fullMessage)) {
        // What `placeBet` throws before sending, or the wallet's "no": ours to word.
        fullMessage = describeBetWriteError(e);
      } else {
        fullMessage = transportErrorMessage(e) ?? fullMessage;
      }
      // Map backend error messages to user-friendly text based on actual match state
      if (
        closedKind === "match" ||
        fullMessage.includes("kickoff imminent") ||
        fullMessage.includes("Market locked") ||
        fullMessage.includes("market")
      ) {
        const matchEntries2 = betFlowType === "parlay"
          ? betFlowParlayLegs.map((leg) => ({ matchId: leg.matchId, matchLabel: leg.matchLabel }))
          : [{ matchId: betFlowMatchId, matchLabel: betFlowMatchLabel }];
        const endedMatch = matchEntries2.find(({ matchId }) => {
          const m = matches.find((mm) => mm.id === matchId);
          return m && isMatchEnded(m);
        });
        if (endedMatch) {
          fullMessage = `"${endedMatch.matchLabel}" has already ended — betting is closed`;
        } else {
          const liveMatch = matchEntries2.find(({ matchId }) => {
            const m = matches.find((mm) => mm.id === matchId);
            return m && isActuallyLive(m);
          });
          if (liveMatch) {
            fullMessage = `"${liveMatch.matchLabel}" is in progress — betting is closed`;
          } else {
            fullMessage = closedMarketMessage(fullMessage) ?? fullMessage;
          }
        }
      }
      if (vaultErrorName(e) === "InvalidSigner") {
        console.log("📋 To debug InvalidSigner, set BASE_SEPOLIA_RPC_URL to your dedicated RPC endpoint and check the risk engine signer:");
        console.log(CHECK_SIGNER_COMMAND);
        console.log(CHECK_DOMAIN_COMMAND);
        console.log("Then verify the /sign-bet API is signing with a private key whose address matches.");
        setInvalidSignerError(true);
        setShowDebugPanel(true);
      }
      setShowSecuringToast(false);
      setBetFlowError(finalBetErrorMessage(e, fullMessage));
      setBetFlowPhase("confirm");
    } finally {
      if (activeFlightRef.current === flight) activeFlightRef.current = null;
      if (!superseded()) {
        isSigningRef.current = false;
        abortControllerRef.current = null;
      }
    }
  }, [
    address,
    betFlowType,
    betFlowMatchId,
    betFlowMatchLabel,
    betFlowKickoffTime,
    betFlowParlayLegs,
    betFlowStake,
    betFlowOdds,
    betFlowSelection,
    matches,
    placeBet,
    vaultSmartAccount,
    setBetFlowError,
    setBetFlowPhase,
    applyBetFlowQuote,
    refreshSlipStatuses,
    closeSlipForClosedMarket,
  ]);

  const handleSecuringDone = useCallback(() => {
    if (txSubmitted && (receipt.isSuccess || receipt.isError || writeError)) {
      return;
    }
    setShowSecuringToast(false);
  }, [txSubmitted, receipt.isSuccess, receipt.isError, writeError]);

  // The player accepted the engine's new prices: sign again at exactly those.
  const handleAcceptOdds = useCallback(() => {
    if (!oddsChangedData) return;
    const { legs, singleOdds, parlayOdds } = oddsChangedData;
    setOddsChangedData(null);
    void handleSignAndPlace({ legs, singleOdds, parlayOdds });
  }, [oddsChangedData, handleSignAndPlace]);

  const handleCancelBet = useCallback(() => {
    closeBetFlow();
    showToast("Bet cancelled", { variant: "warning" });
  }, [closeBetFlow, showToast]);

  const handleTimerExpire = useCallback(() => {
    handleCancelBet();
    showToast("Offer expired. Odds may have changed.", {
      variant: "warning",
    });
  }, [handleCancelBet, showToast]);

  // Order Detail's "View match →" (GOA-487): close the ticket, then open that match's Market tab.
  const [matchPickerOpen, setMatchPickerOpen] = useState(false);
  const parlayMatchOptions = useMemo(() => uniquePickableMatches(betFlowParlayLegs), [betFlowParlayLegs]);
  const handleViewMatch = useCallback(
    (matchId: string) => {
      setMatchPickerOpen(false);
      closeBetFlow();
      useAppStore.getState().requestMatchDetail(matchId, "Market");
    },
    [closeBetFlow],
  );
  const handleViewParlayMatch = useCallback(() => {
    if (parlayMatchOptions.length === 1) handleViewMatch(parlayMatchOptions[0].matchId);
    else setMatchPickerOpen(true);
  }, [parlayMatchOptions, handleViewMatch]);

  const handleDone = useCallback(() => {
    closeBetFlow();
    if (betFlowMode === "place") {
      showToast("Bet placed successfully!", { variant: "confirm" });
    }
  }, [betFlowMode, closeBetFlow, showToast]);

  const handleShare = useCallback(() => {
    const ticketStatus = betFlowStatus === "won" ? "won" : "pending";
    if (betFlowType === "single") {
      const match = matches.find((m) => m.id === betFlowMatchId);
      const [homeFromLabel, awayFromLabel] = betFlowMatchLabel.split(/ vs\.? /i);
      const odds = betFlowNewOdds ?? betFlowOdds;
      const finalScore =
        match && isMatchFinished(match)
          ? `${match.homeScore} · ${match.awayScore}`
          : undefined;
      setShareData({
        type: "single",
        homeTeam: match?.homeTeam ?? homeFromLabel ?? betFlowMatchLabel,
        awayTeam: match?.awayTeam ?? awayFromLabel ?? "",
        selection: betFlowSelection,
        odds,
        stake: betFlowStake,
        payout: betFlowPotentialPayout ?? payoutBaseUnits(betFlowStake, odds),
        leagueName: match?.league,
        leagueBadge: match?.leagueBadge,
        status: ticketStatus,
        finalScore,
      });
    } else {
      const combined = betFlowOdds || computeCombinedOdds(betFlowParlayLegs);
      setShareData({
        type: "parlay",
        legs: betFlowParlayLegs.map((l) => ({
          matchLabel: l.matchLabel,
          selection: l.selection,
          odds: l.odds,
        })),
        combinedOdds: combined,
        stake: betFlowStake,
        payout: betFlowPotentialPayout ?? payoutBaseUnits(betFlowStake, combined),
        status: ticketStatus,
      });
    }
  }, [
    betFlowType,
    betFlowMatchId,
    betFlowMatchLabel,
    betFlowSelection,
    betFlowNewOdds,
    betFlowOdds,
    betFlowStake,
    betFlowPotentialPayout,
    betFlowParlayLegs,
    betFlowStatus,
    matches,
  ]);

  if (!betFlowOpen) return null;

  // One price, one stake, one payout — all integers. `betFlowOdds` for a parlay is the
  // combined figure the stake drawer already quoted; recombining the legs is only a
  // fallback for a details view that arrived without one.
  const combinedOdds =
    betFlowType === "parlay"
      ? betFlowOdds || computeCombinedOdds(betFlowParlayLegs)
      : betFlowOdds;

  const payout = betFlowPotentialPayout ?? payoutBaseUnits(betFlowStake, combinedOdds);

  // Netting rebate: the program books better odds when this single reduces house risk.
  let rebateOdds: { from: string; to: string; payout: bigint } | null = null;
  if (betFlowType === "single" && riskPreview.status === "ready" && riskPreview.decision.accepted && riskPreview.decision.rebateBps > 0n && betFlowStake > 0n) {
    const eff = Number((riskPreview.decision.payout * 1000n) / betFlowStake);
    const from = formatScaledOdds(betFlowOdds);
    const to = formatScaledOdds(eff);
    // A rebate under half a tick of odds rounds to the same two decimals: show four so the change is visible.
    const exact = Number((riskPreview.decision.payout * 10_000n) / betFlowStake) / 10_000;
    rebateOdds = to === from
      ? { from: (Number(betFlowOdds) / 1000).toFixed(4), to: exact.toFixed(4), payout: riskPreview.decision.payout }
      : { from, to, payout: riskPreview.decision.payout };
    if (rebateOdds.from === rebateOdds.to) rebateOdds = null;
  }

  // ── Confirm phase (full screen page) ─────────────────────
  // The Confirm Bet page also stays mounted during the "securing" phase so the
  // "Securing your odds..." toast overlays the same screen instead of unmounting it.
  if (betFlowPhase === "confirm" || betFlowPhase === "securing") {
    const isSecuring = betFlowPhase === "securing";
    const summaryCardStyle = {
      background: "rgba(0,207,255,0.1)",
      border: "0.5px solid rgba(241,249,255,0.07)",
    } as const;

    return (
      <>
      {livePending && liveQuote && betFlowPhase === "confirm" && (
        <div role="dialog" aria-label="Odds changed" className="fixed inset-0 z-[80] flex items-end justify-center">
          <div className="absolute inset-0 bg-black/60" />
          <div
            className="relative w-full max-w-[430px] rounded-t-[14px] border-t-2 border-[#FF9500] bg-[#071019] animate-slide-up"
            style={{ boxShadow: "0 -8px 40px rgba(255,149,0,0.12)" }}
          >
            <div className="flex flex-col gap-4 p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
              <p className="font-oxanium text-[20px] font-bold leading-[36px] text-[#FF9500]">Odds changed</p>
              <p className="font-oxanium text-[14px] text-[#F1F9FF]">
                The price moved: {formatScaledOdds(liveQuote.combinedOddsScaled)}x to{" "}
                <span className="font-bold text-[#FF9500]">{formatScaledOdds(livePending.combinedOddsScaled)}x</span>.
              </p>
              <button
                type="button"
                onClick={liveQuoteState.acceptPending}
                className="h-[44px] w-full rounded-[8px] bg-[#FF9500] font-oxanium text-[14px] font-bold text-[#071019]"
              >
                Accept new odds
              </button>
              <button
                type="button"
                onClick={closeBetFlow}
                className="h-[44px] w-full rounded-[8px] bg-[rgba(241,249,255,0.07)] font-oxanium text-[14px] font-bold text-[#F1F9FF]"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="fixed inset-0 z-[54] bg-[#071019]" aria-hidden />
      <div
        className="fixed left-0 right-0 top-0 bottom-0 z-[55] flex flex-col items-center"
        style={CONFIRM_BG_STYLE}
      >
        <div className="w-full max-w-[430px] flex flex-col h-full relative">


        {/* Header: just Back — the title sits below it, as on the other screens (Figma 3378:4187) */}
        <div
          className="relative flex items-center px-4 h-[48.5px] shrink-0"
          style={{ borderBottom: "0.5px solid rgba(241,249,255,0.07)" }}
        >
          <button
            onClick={closeBetFlow}
            disabled={isSecuring}
            className="flex items-center gap-1 font-oxanium font-semibold text-[14px] leading-[22px] text-[#9FBAD4] disabled:opacity-50"
          >
            <CaretLeftIcon size={18} weight="bold" aria-hidden />
            Back
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-0 pt-6 flex flex-col">
          <h1 className="mb-4 h-[44px] pt-px text-center font-oxanium text-[24px] font-bold leading-[36px] text-[#F1F9FF]">
            {betFlowType === "single" ? "Confirm Bet" : "Confirm Parlay"}
          </h1>
          {betFlowType === "single" ? (
            <>
              {/* BET SUMMARY card — Figma 3378:4187 */}
              <div className="rounded-[10px] px-5 pb-0 pt-5 mb-4" style={summaryCardStyle}>
                <h2 className="font-oxanium font-semibold text-[12px] leading-[16px] text-[#F1F9FF] uppercase tracking-[0.6px] mb-3">
                  Bet Summary
                </h2>

                <ConfirmRow label="Selection" labelTone="secondary" value={betFlowSelection} />
                <ConfirmRow label="Match" labelTone="secondary" value={betFlowMatchLabel} />

                <ConfirmRow label="Odds" value={rebateOdds ? `${rebateOdds.from} → ${rebateOdds.to}` : formatScaledOdds(betFlowOdds)} valueTone="green" />
                <ConfirmRow label="Stake" value={`$${formatBaseUnitsTruncated(betFlowStake)} USDC`} />

                {/* Potential Payout */}
                <div className="flex h-[47px] items-center justify-between">
                  <span className="font-oxanium font-normal text-[12px] leading-[18px] text-[#F1F9FF]">Potential Payout</span>
                  <span className="font-oxanium font-bold text-[20px] leading-[36px] text-[#00E676]">${formatBaseUnitsTruncated(rebateOdds ? rebateOdds.payout : payout)}</span>
                </div>
              </div>

              <SettlementRuleDisclaimer className="mb-6" />
            </>
          ) : (
            <>
              {/* PARLAY SUMMARY card — Figma 3378:4245: the same leg component as the ticket */}
              <div className="mb-4 flex flex-col gap-5 rounded-[10px] pb-0 pt-4" style={summaryCardStyle}>
                <div className="flex items-center justify-between px-4">
                  <h2 className="font-oxanium font-semibold text-[12px] leading-[16px] text-[#F1F9FF] uppercase tracking-[0.6px]">
                    Parlay Summary
                  </h2>
                </div>

                <div className="flex flex-col px-3 pb-2">
                  {betFlowParlayLegs.map((leg, i) => (
                    <ParlayLegRow
                      key={leg.id}
                      index={i}
                      matchLabel={leg.matchLabel}
                      selection={leg.selection}
                      odds={leg.odds}
                      divider
                    />
                  ))}
                </div>

                <div className="flex flex-col px-3">
                  <div className="flex items-center justify-between border-b border-[rgba(241,249,255,0.07)] py-[6px]">
                    <span className="font-oxanium font-normal text-[12px] leading-[18px] text-[#F1F9FF]">Combined Odds</span>
                    <span className="font-oxanium font-semibold text-[16px] leading-[24px] text-[#00E676]">{formatScaledOdds(combinedOdds)}x</span>
                  </div>
                  <div className="flex items-center justify-between border-b border-[rgba(241,249,255,0.07)] py-[6px]">
                    <span className="font-oxanium font-normal text-[12px] leading-[18px] text-[#F1F9FF]">Stake</span>
                    <span className="font-oxanium font-semibold text-[16px] leading-[24px] text-[#F1F9FF]">${formatBaseUnitsTruncated(betFlowStake)} USDC</span>
                  </div>
                  <div className="flex items-center justify-between py-[6px]">
                    <span className="font-oxanium font-normal text-[12px] leading-[18px] text-[#F1F9FF]">Potential Payout</span>
                    <span className="font-oxanium font-bold text-[20px] leading-[36px] text-[#00E676]">${formatBaseUnitsTruncated(payout)}</span>
                  </div>
                </div>
              </div>

              <SettlementRuleDisclaimer className="mb-6" />
            </>
          )}

          <RiskPreviewPanel
            state={riskPreview}
            isParlay={betFlowType === "parlay"}
            disabled={isSecuring}
            onUseStake={(stake) => {
              applyBetFlowQuote({ stake });
              setBetFlowError(null);
            }}
          />

          {stakeOffer !== null && (
            <div className="mb-4 rounded-[10px] px-4 py-3 bg-[rgba(255,193,7,0.1)]">
              {stakeOfferIsPayoutCap && (
                <p className="font-oxanium font-semibold text-[12px] text-[#FFC107] mb-1">Max payout reached</p>
              )}
              <p className="font-oxanium text-[12px] text-[#F1F9FF] mb-3">
                {stakeOfferIsPayoutCap
                  ? `The maximum stake at these odds is $${formatBaseUnitsTruncated(stakeOffer, USDC_DECIMALS, 2)} USDC.`
                  : `This ${betFlowType === "parlay" ? "parlay" : "bet"} exceeds the available match capacity. Try a stake of $${formatBaseUnitsTruncated(stakeOffer, USDC_DECIMALS, 2)} USDC.`}
              </p>
              <button
                disabled={isSecuring}
                onClick={() => {
                  applyBetFlowQuote({ stake: stakeOffer });
                  setBetFlowError(null);
                  setStakeOffer(null);
                  setStakeOfferIsPayoutCap(false);
                  setCappedPrompt(null);
                }}
                className="h-[40px] px-4 rounded-[8px] font-oxanium font-bold text-[12px] text-[#0B1B2B] bg-[#FFC107]"
              >
                Use suggested stake
              </button>
            </div>
          )}

          {cappedPrompt && (
            <div className="mb-4 rounded-[10px] px-4 py-3" style={{ background: "rgba(255,193,7,0.1)", border: "0.5px solid rgba(255,193,7,0.5)" }}>
              <p className="font-oxanium font-semibold text-[12px] text-[#FFC107] mb-1">Max payout reached</p>
              <p className="font-oxanium text-[12px] text-[#F1F9FF] mb-3">
                {cappedPrompt.cappedPayout !== undefined
                  ? `This ticket can pay at most $${formatBaseUnitsTruncated(cappedPrompt.cappedPayout, USDC_DECIMALS, 2)}, less than your stake times the odds.`
                  : "This ticket is capped below your stake times the odds."}
                {cappedPrompt.maxEffectiveStake !== undefined &&
                  ` A stake above $${formatBaseUnitsTruncated(cappedPrompt.maxEffectiveStake, USDC_DECIMALS, 2)} cannot win more.`}
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    void handleSignAndPlace({ acceptCappedPayout: true, cappedPayout: cappedPrompt.cappedPayout })
                  }
                  className="flex-1 h-[40px] rounded-[8px] font-oxanium font-bold text-[12px] text-[#0B1B2B] bg-[#FFC107]"
                >
                  Confirm capped payout
                </button>
                <button
                  // The stake is set on the stake sheet, not here: this does what Back does.
                  onClick={closeBetFlow}
                  className="flex-1 h-[40px] rounded-[8px] font-oxanium font-bold text-[12px] text-[#F1F9FF]"
                  style={{ border: "0.5px solid rgba(241,249,255,0.3)" }}
                >
                  Change stake
                </button>
              </div>
            </div>
          )}

          {/* Live market state (#113/#56) and quote expiry (#31) */}
          {slipSuspended && (
            <div className="mb-4 rounded-[10px] px-4 py-3" style={{ background: "rgba(255,149,0,0.1)", border: "0.5px solid rgba(255,149,0,0.5)" }}>
              <p className="font-oxanium font-semibold text-[12px] text-[#FF9500]">{MARKET_SUSPENDED_TEXT}</p>
              <p className="font-oxanium text-[12px] text-[#F1F9FF]">You can place this bet once it reopens.</p>
            </div>
          )}
          {singleOddsChange && !slipSuspended && (
            <div className="mb-4 rounded-[10px] px-4 py-3" style={{ background: "rgba(255,149,0,0.1)", border: "0.5px solid rgba(255,149,0,0.5)" }}>
              <p className="font-oxanium font-semibold text-[12px] text-[#FF9500] mb-1">Odds changed</p>
              <p className="font-oxanium text-[12px] text-[#F1F9FF] mb-3">
                {formatScaledOdds(singleOddsChange.oldOdds)} → <span className="font-bold text-[#FF9500]">{formatScaledOdds(singleOddsChange.newOdds)}</span>
              </p>
              <button
                type="button"
                disabled={isSecuring}
                onClick={() => {
                  applyBetFlowQuote({ odds: singleOddsChange.newOdds });
                  setSingleOddsChange(null);
                  setBetFlowError(null);
                }}
                className="h-[40px] px-4 rounded-[8px] font-oxanium font-bold text-[12px] text-[#071019] bg-[#FF9500]"
              >
                Accept new odds
              </button>
            </div>
          )}
          {bettingPaused && betFlowError !== VAULT_PAUSED_TEXT && (
            <div className="mb-4 rounded-[10px] px-4 py-3" style={{ background: "rgba(255,149,0,0.1)", border: "0.5px solid rgba(255,149,0,0.5)" }}>
              <p className="font-oxanium font-semibold text-[12px] text-[#FF9500]">Betting is paused right now. Tap Back and try again shortly.</p>
            </div>
          )}
          {betFlowType === "parlay" && liveQuoteExpired && !isSecuring && (
            <p className="mb-4 text-center font-oxanium text-[12px] text-[#FF9500]">Quote expired – refreshing…</p>
          )}

          {/* Error message with debug panel */}
          {betFlowError && (
            <div className="mb-4 rounded-[10px] overflow-hidden" style={{ background: "rgba(234,25,85,0.1)", border: "0.5px solid rgba(234,25,85,0.5)" }}>
              <div className="px-4 py-3">
                <p className="font-oxanium font-semibold text-[12px] text-[#EA1955]">{betFlowError}</p>
              </div>
              {/* Signer-debug commands are for the team: testers see them only on an InvalidSigner
                  error, in dev, or with ?debug in the URL. */}
              {debugAvailable && (
                <button
                  onClick={() => setShowDebugPanel(!showDebugPanel)}
                  className="w-full px-4 py-2 font-oxanium text-[11px] text-[#9FBAD4] hover:text-[#F1F9FF] transition-colors flex items-center gap-1.5"
                  style={{ borderTop: "0.5px solid rgba(234,25,85,0.3)" }}
                >
                  <span className={showDebugPanel ? "rotate-90" : ""}>▶</span>
                  {showDebugPanel ? "Hide" : "Show"} debug info
                </button>
              )}
              {debugAvailable && showDebugPanel && (
                <div
                  className="px-4 py-3 font-mono text-[11px] leading-[1.6] overflow-x-auto whitespace-pre-wrap break-all"
                  style={{ background: "rgba(0,0,0,0.3)", borderTop: "0.5px solid rgba(234,25,85,0.3)" }}
                >
                  <div className="text-[#9FBAD4] mb-2">Check the browser console (F12) for full copyable debug info (all params, calldata, cast commands).</div>
                  <div className="text-[#EA1955] mb-1">If the error is InvalidSigner, verify:</div>
                  <div className="text-[#9FBAD4] pl-2 mb-1">1. The risk engine signer on the contract matches the /sign-bet signer</div>
                  <div className="text-[#9FBAD4] pl-2 mb-2">2. The EIP-712 domain/struct types align between frontend and contract</div>
                  <div className="text-[#9FBAD4] mb-2">Set BASE_SEPOLIA_RPC_URL to your dedicated RPC endpoint before running these commands.</div>

                  <div
                    className="mb-1.5 p-2 rounded-[6px] cursor-pointer select-all"
                    style={{ background: "rgba(255,255,255,0.05)" }}
                    onClick={() => navigator.clipboard.writeText(CHECK_SIGNER_COMMAND)}
                    title="Click to copy"
                  >
                    <div className="text-[#00E676] text-[10px] mb-0.5"># Check expected signer on contract:</div>
                    <span className="text-[#F1F9FF]">{CHECK_SIGNER_COMMAND}</span>
                  </div>

                  <div
                    className="p-2 rounded-[6px] cursor-pointer select-all"
                    style={{ background: "rgba(255,255,255,0.05)" }}
                    onClick={() => navigator.clipboard.writeText(CHECK_DOMAIN_COMMAND)}
                    title="Click to copy"
                  >
                    <div className="text-[#00E676] text-[10px] mb-0.5"># Check EIP-712 domain on contract:</div>
                    <span className="text-[#F1F9FF]">{CHECK_DOMAIN_COMMAND}</span>
                  </div>
                </div>
              )}
            </div>
          )}
          {/* Sign & Place Bet CTA pinned to bottom of scroll area */}
          <div className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-col bg-[#071019]/95 px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-3 backdrop-blur" style={{ borderTop: "0.5px solid rgba(241,249,255,0.07)" }}>
            <button
              onClick={() => void handleSignAndPlace()}
              disabled={
                isSecuring ||
                isPending ||
                !isOnline ||
                slipSuspended ||
                bettingPaused ||
                riskBlocked ||
                singleOddsChange !== null ||
                (betFlowType === "parlay" && liveQuoteExpired)
              }
              className="w-[330px] max-w-full self-center h-[54px] rounded-[10px] font-oxanium font-bold text-[16px] leading-[24px] text-[#071019] flex items-center justify-center gap-2 flex-shrink-0 disabled:opacity-60"
              style={{
                background: "#00E676",
                boxShadow: "0 0 6px rgba(0,230,118,0.8), 0 0 10px rgba(0,230,118,0.6)",
              }}
            >
              {isSecuring || isPending ? (
                <span className="flex items-center gap-2">
                  <span className="w-4 h-4 border-2 border-[#071019] border-t-transparent rounded-full animate-spin" />
                  {isPending ? "Confirming transaction..." : "Securing your odds..."}
                </span>
              ) : (
                "Sign & Place Bet"
              )}
            </button>
            <p className="text-center font-oxanium font-normal text-[12px] leading-[18px] text-[#9FBAD4] mt-[15px]">
              Your wallet signs locally; GoalFi never sees your private key
            </p>
          </div>
        </div>
        {isSecuring && showSecuringToast && (
          <SecuringOddsToast onDone={handleSecuringDone} />
        )}
        </div>
      </div>
      {showNetworkOverlay && (
        <NetworkOfflineOverlay
          phase={networkOverlayPhase}
          onDismiss={() => {
            setShowNetworkOverlay(false);
            if (betFlowPhase === "confirm") {
              setBetFlowError(null);
            }
          }}
        />
      )}
    </>
    );
  }

  // ── Odds changed phase ───────────────────────────────────
  if (betFlowPhase === "odds-changed" && oddsChangedData) {
    if (betFlowType === "single") {
      return (
        <OddsChangedSingle
          matchLabel={betFlowMatchLabel}
          selection={betFlowSelection}
          oldOdds={oddsChangedData.oldOdds}
          newOdds={oddsChangedData.newOdds}
          onAccept={handleAcceptOdds}
          onDecline={handleCancelBet}
          onExpire={handleTimerExpire}
        />
      );
    }

    return (
      <OddsChangedParlay
        legs={oddsChangedData.parlayLegs ?? []}
        oldCombinedOdds={oddsChangedData.oldCombinedOdds ?? 1}
        newCombinedOdds={oddsChangedData.newCombinedOdds ?? 1}
        onAccept={handleAcceptOdds}
        onDecline={handleCancelBet}
        onExpire={handleTimerExpire}
      />
    );
  }

  // ── Submitted phase ──────────────────────────────────────
  if (betFlowPhase === "submitted") {
    // Place flow: the ticket ID is written to the store in handleSignAndPlace.
    // Details flow: it comes from the store too (set via openBetDetails).
    const resolvedTicketId = betFlowTicketId;
    return (
      <>
        {betFlowType === "single" ? (
          <BetSubmitted
            ticketId={resolvedTicketId}
            matchLabel={betFlowMatchLabel}
            selection={betFlowSelection}
            odds={betFlowNewOdds ?? betFlowOdds}
            stake={betFlowStake}
            payout={betFlowPotentialPayout ?? payoutBaseUnits(betFlowStake, betFlowNewOdds ?? betFlowOdds)}
            onDone={handleDone}
            onShare={handleShare}
            onViewMatch={betFlowMatchId ? () => handleViewMatch(betFlowMatchId) : undefined}
            confirmation={
              betFlowMode === "place" ? (
                <OnChainConfirmation
                  signature={resolvedTicketId ? placedSignatures.get(String(resolvedTicketId)) : undefined}
                  matchId={betFlowMatchId}
                  worstCase={resolvedTicketId ? placedWorstCase.get(String(resolvedTicketId)) : undefined}
                  onNavigate={closeBetFlow}
                />
              ) : undefined
            }
            status={betFlowMode === "place" ? null : betFlowStatus}
            matchStatus={
              ticketMatchStatusLabel(
                withMatchResultStatus(liveTicket?.single?.matchStatus, matches.find((m) => m.id === betFlowMatchId)),
                { betStatus: liveTicket?.single?.status },
              ) ??
              singleMatchStatus(matches.find((m) => m.id === betFlowMatchId))
            }
          />
        ) : (
          <ParlaySubmitted
            ticketId={resolvedTicketId}
            legs={betFlowParlayLegs.map((l) => ({
              matchLabel: l.matchLabel,
              selection: l.selection,
              odds: l.odds,
              result: l.result,
              onOpenMatch: l.matchId ? () => handleViewMatch(String(l.matchId)) : undefined,
            }))}
            combinedOdds={combinedOdds}
            stake={betFlowStake}
            payout={payout}
            variant={betFlowMode === "place" ? "minted" : "details"}
            confirmation={
              betFlowMode === "place" && betFlowParlayLegs[0] ? (
                <OnChainConfirmation
                  signature={resolvedTicketId ? placedSignatures.get(String(resolvedTicketId)) : undefined}
                  matchId={String(betFlowParlayLegs[0].matchId)}
                  worstCase={resolvedTicketId ? placedWorstCase.get(String(resolvedTicketId)) : undefined}
                  onNavigate={closeBetFlow}
                />
              ) : undefined
            }
            status={betFlowStatus}
            matchStatus={parlayMatchStatusLabel(
              (liveTicket?.parlay?.legDetails ?? []).map((leg) => leg.matchStatus),
            )}
            inPlay={betFlowParlayLegs.some((leg) => {
              const legMatch = matches.find((m) => String(m.id) === String(leg.matchId));
              return legMatch ? isMatchPast(legMatch) : false;
            })}
            onDone={handleDone}
            onShare={handleShare}
            onNextBet={() => {
              closeBetFlow();
              setActiveTab(2);
            }}
            onViewMatch={betFlowMode !== "place" && parlayMatchOptions.length > 0 ? handleViewParlayMatch : undefined}
          />
        )}
        <MatchPickerDrawer
          open={matchPickerOpen}
          matches={parlayMatchOptions}
          onOpenChange={setMatchPickerOpen}
          onSelect={handleViewMatch}
        />
        {shareData && (
          <ShareBetTrigger data={shareData} onDone={() => setShareData(null)} />
        )}
      </>
    );
  }

  return (
    <>
      {showNetworkOverlay && (
        <NetworkOfflineOverlay
          phase={networkOverlayPhase}
          onDismiss={() => {
            setShowNetworkOverlay(false);
            // Nothing below the confirm/securing screen renders a live error banner,
            // so dismissing here always drops the stale message. The phase check this
            // replaced could never be true: `confirm` returns earlier, above.
            setBetFlowError(null);
          }}
        />
      )}
    </>
  );
};

export default BetConfirmationFlow;
