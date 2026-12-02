import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canQueueLimitOrder,
  clampLimitTtlBars,
  evaluatePendingLimit,
  parseEntryMode,
  resolveLimitTtlBars,
  type PendingLimitSpec,
} from "./limit-queue.ts";
import { TF_MS, type ArmedSetup, type Bar } from "./types.ts";

const T0 = Date.UTC(2025, 0, 1);
const TF = "15m" as const;
const STEP = TF_MS[TF];

function barAt(idx: number, open: number, high: number, low: number, close: number): Bar {
  return { time: T0 + idx * STEP, open, high, low, close, volume: 100 };
}

function baseOrder(over?: Partial<PendingLimitSpec>): PendingLimitSpec {
  return {
    symbol: "BTCUSDT",
    timeframe: TF,
    indicator: "APEX15",
    side: "long",
    entry: 100,
    sl: 95,
    tp: 107.5,
    rr: 1.5,
    cancelOnTp: true,
    armedBarTime: T0,
    ftcWait: 8,
    ...over,
  };
}

function matchingArmed(over?: Partial<ArmedSetup>): ArmedSetup {
  return {
    indicator: "APEX15",
    side: "long",
    entry: 100,
    sl: 95,
    tp: 107.5,
    rr: 1.5,
    atr: 2,
    armAge: 1,
    ftcWait: 8,
    armedBarIndex: 270,
    armedBarTime: T0,
    cancelOnTp: true,
    reason: "test",
    ...over,
  };
}

describe("limit-queue settings & Safe Limit Cap", () => {
  it("keeps strict limit-only entry mode and preserves native indicator TTL bars", () => {
    assert.equal(parseEntryMode("limit"), "limit");
    assert.equal(parseEntryMode("MARKET"), "limit");
    assert.equal(parseEntryMode(undefined), "limit");
    assert.equal(clampLimitTtlBars(0), 0);
    assert.equal(clampLimitTtlBars(120), 0);
    assert.equal(resolveLimitTtlBars(0, 12), 12);
    assert.equal(resolveLimitTtlBars(5, 800), 800);
    assert.equal(resolveLimitTtlBars(0, 0), 8);
  });

  it("enforces Safe Limit Cap (open + pending <= maxPositions) and HTF cap", () => {
    const base = {
      safeLimitMode: true,
      maxPositions: 3,
      htfMaxPositions: 2,
      timeframe: "15m" as const,
      coin: "ETH",
      heldCoins: new Set(["BTC"]),
      pendingCoins: new Set(["SOL"]),
      openCount: 1,
      pendingCount: 1,
      htfOpenCount: 0,
      htfPendingCount: 0,
      sideOn: true,
      side: "long" as const,
      entry: 100,
      sl: 95,
      tp: 110,
    };

    assert.deepEqual(canQueueLimitOrder(base), { ok: true });

    const blockedSafe = canQueueLimitOrder({ ...base, pendingCount: 2 });
    assert.equal(blockedSafe.ok, false);
    assert.equal((blockedSafe as { reason: string }).reason, "safe limit cap reached");

    const allowedUnsafe = canQueueLimitOrder({ ...base, safeLimitMode: false, pendingCount: 2 });
    assert.deepEqual(allowedUnsafe, { ok: true });

    assert.equal(canQueueLimitOrder({ ...base, coin: "BTC" }).ok, false);
    assert.equal(canQueueLimitOrder({ ...base, coin: "SOL" }).ok, false);

    const htfBlocked = canQueueLimitOrder({
      ...base,
      timeframe: "1h",
      htfOpenCount: 1,
      htfPendingCount: 1,
    });
    assert.equal(htfBlocked.ok, false);
    assert.equal((htfBlocked as { reason: string }).reason, "safe htf cap reached");

    assert.equal(canQueueLimitOrder({ ...base, side: "long", sl: 102 }).ok, false);
    assert.equal(canQueueLimitOrder({ ...base, side: "short", sl: 98, tp: 90 }).ok, false);
  });
});

describe("evaluatePendingLimit — style invalidation & fills", () => {
  it("cancels queued order immediately when max positions cap is reached", () => {
    const res = evaluatePendingLimit({
      order: baseOrder(),
      closedBars: [barAt(0, 102, 104, 101, 103)],
      ttlBars: 8,
      gateMuted: false,
      capReached: true,
      duplicateHeld: false,
      currentArmed: matchingArmed(),
    });
    assert.deepEqual(res, { action: "cancel", cancelReason: "max positions reached", barsElapsed: 0 });
  });

  it("fills at limit entry when price pulls back to FTC without breaching SL", () => {
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 103, 104, 101.2, 102),
      barAt(2, 102, 103, 99.6, 101),
    ];
    const res = evaluatePendingLimit({
      order: baseOrder(),
      closedBars: bars,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed(),
    });
    assert.deepEqual(res, {
      action: "fill",
      fillBarTime: T0 + 2 * STEP,
      fillPrice: 100,
      barsWaited: 2,
    });
  });

  it("cancels as sl engulfed if SL is breached on the bar before or alongside entry tag", () => {
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 102, 102, 94.5, 95),
    ];
    const res = evaluatePendingLimit({
      order: baseOrder(),
      closedBars: bars,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: null,
    });
    assert.equal(res.action, "cancel");
    if (res.action === "cancel") {
      assert.equal(res.cancelReason, "sl engulfed");
    }
  });

  it("cancels as target reached without RTP when TP hits before returning to FTC", () => {
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 103, 106, 102, 105),
      barAt(2, 105, 108, 104, 107.5),
    ];
    const res = evaluatePendingLimit({
      order: baseOrder(),
      closedBars: bars,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed(),
    });
    assert.equal(res.action, "cancel");
    if (res.action === "cancel") {
      assert.equal(res.cancelReason, "target reached without RTP");
    }
  });

  it("cancels KETEX pending limit when TP1 (1.0R) hits before return to entry even if TP2 (2.0R) is unreached", () => {
    const ketexOrder = baseOrder({
      indicator: "KETEX",
      side: "long",
      entry: 100,
      sl: 95,
      tp1: 105,
      tp: 110,
      rr: 2.0,
      cancelOnTp: true,
    });
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 103, 105.2, 102.5, 104.8), // hits TP1=105 without touching entry=100 or TP2=110
    ];
    const res = evaluatePendingLimit({
      order: ketexOrder,
      closedBars: bars,
      ttlBars: 11,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed({ indicator: "KETEX", tp1: 105, tp: 110, rr: 2.0 }),
    });
    assert.equal(res.action, "cancel");
    if (res.action === "cancel") {
      assert.equal(res.cancelReason, "target reached without RTP");
    }
  });

  it("cancels APEX2 5m pending limit when price front-runs >= 1.2R without tagging entry", () => {
    const apex2Short = baseOrder({
      indicator: "APEX2",
      timeframe: "5m",
      side: "short",
      entry: 100,
      sl: 102,
      tp: 95.6,
      rr: 2.2,
      cancelOnTp: false,
      frontRunR: 1.2, // cancels at <= 100 - 1.2*2 = 97.6
    });
    const bars = [
      barAt(0, 99, 99.5, 98.5, 98.8),
      barAt(1, 98.8, 99.2, 97.5, 97.8), // front-runs 97.6 without returning to 100
    ];
    const res = evaluatePendingLimit({
      order: apex2Short,
      closedBars: bars,
      ttlBars: 12,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed({ indicator: "APEX2", side: "short", entry: 100, sl: 102, tp: 95.6, rr: 2.2 }),
    });
    assert.equal(res.action, "cancel");
    if (res.action === "cancel") {
      assert.equal(res.cancelReason, "target reached without RTP");
    }
  });

  it("handles short target reached without RTP and short fills accurately", () => {
    const shortOrder = baseOrder({ side: "short", entry: 100, sl: 105, tp: 92.5, cancelOnTp: true });
    const barsMiss = [
      barAt(0, 98, 99, 97, 98),
      barAt(1, 98, 99, 92.0, 93),
    ];
    const missRes = evaluatePendingLimit({
      order: shortOrder,
      closedBars: barsMiss,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed({ side: "short", entry: 100, sl: 105, tp: 92.5 }),
    });
    assert.equal(missRes.action, "cancel");
    if (missRes.action === "cancel") assert.equal(missRes.cancelReason, "target reached without RTP");

    const barsFill = [
      barAt(0, 98, 99, 97, 98),
      barAt(1, 98, 100.4, 97.5, 98),
    ];
    const fillRes = evaluatePendingLimit({
      order: shortOrder,
      closedBars: barsFill,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed({ side: "short", entry: 100, sl: 105, tp: 92.5 }),
    });
    assert.equal(fillRes.action, "fill");
  });

  it("cancels as queue expired when TTL bars elapse without fill", () => {
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 103, 104, 101, 102),
      barAt(2, 102, 104, 101, 103),
      barAt(3, 103, 105, 101, 104),
    ];
    const res = evaluatePendingLimit({
      order: baseOrder({ ftcWait: 8 }),
      closedBars: bars,
      ttlBars: 3,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed(),
    });
    assert.equal(res.action, "cancel");
    if (res.action === "cancel") {
      assert.equal(res.cancelReason, "queue expired");
      assert.equal(res.barsElapsed, 3);
    }
  });

  it("cancels as pattern failed when closed-bar indicator disarms or flips side early", () => {
    const bars = [
      barAt(0, 102, 104, 101, 103),
      barAt(1, 103, 104, 101, 102),
    ];
    const disarmed = evaluatePendingLimit({
      order: baseOrder({ ftcWait: 8 }),
      closedBars: bars,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: null,
    });
    assert.deepEqual(disarmed, { action: "cancel", cancelReason: "pattern failed", barsElapsed: 1 });

    const flipped = evaluatePendingLimit({
      order: baseOrder({ ftcWait: 8 }),
      closedBars: bars,
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: matchingArmed({ side: "short" }),
    });
    assert.deepEqual(flipped, { action: "cancel", cancelReason: "pattern failed", barsElapsed: 1 });
  });

  it("keeps pending if klines unavailable (currentArmed === undefined) unless cap/gate violated", () => {
    const res = evaluatePendingLimit({
      order: baseOrder(),
      closedBars: [],
      ttlBars: 8,
      gateMuted: false,
      capReached: false,
      duplicateHeld: false,
      currentArmed: undefined,
    });
    assert.deepEqual(res, { action: "keep", barsElapsed: 0 });
  });
});
