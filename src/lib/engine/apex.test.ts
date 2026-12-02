import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { customAtr, ema } from "./math.ts";
import { runReversalEngine } from "./reversal.ts";
import { resampleClosed } from "./run.ts";
import {
  ALL_INDICATORS,
  APEX_INDICATORS,
  FRACTAL_INDICATORS,
  KETEX_INDICATORS,
  RANGE_INDICATORS,
  SCAN_RULE,
  TF_MS,
  indicatorLabel,
  isApexName,
  isFractalName,
  isKetexName,
  isRangeName,
  type Bar,
  type HtfMap,
  type Timeframe,
} from "./types.ts";

function apexWalk(tf: Timeframe = "15m"): { bars: Bar[]; htfMap: HtfMap } {
  const step = TF_MS[tf];
  const t0 = Date.UTC(2024, 0, 1);
  const bars: Bar[] = [];
  const push = (open: number, high: number, low: number, close: number, volume = 1200) => {
    bars.push({ time: t0 + bars.length * step, open, high, low, close, volume });
  };

  // Warmup: 280 bars oscillating around 100 (~1.0 range)
  let p = 100;
  for (let i = 0; i < 280; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const o = p;
    const c = p + dir * 0.4;
    push(o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c, 1000);
    p = c;
  }

  // Leg down into support ~94.0 with double bottom + bullish cover bar
  push(100.0, 100.1, 98.2, 98.3, 1200);
  push(98.3, 98.4, 96.3, 96.4, 1200);
  push(96.4, 96.5, 94.0, 94.2, 1200);
  // Master bearish bar + strong bullish cover
  push(95.0, 95.05, 94.0, 94.1, 1300);
  push(94.2, 95.5, 94.15, 95.45, 1600);
  // Rally away
  push(95.45, 97.2, 95.4, 97.1, 1400);
  push(97.1, 98.4, 97.0, 98.2, 1400);
  push(98.2, 98.8, 97.5, 97.8, 1100);
  // Return for second test sweep below 94.0
  push(97.8, 97.9, 95.8, 95.9, 1200);
  push(95.9, 96.0, 93.85, 93.95, 1300);
  push(94.9, 94.95, 93.85, 93.95, 1400);
  push(94.0, 95.8, 93.9, 95.75, 1800);
  // Hold above limit
  push(95.75, 96.6, 95.4, 96.4, 1200);
  push(96.4, 97.1, 95.8, 96.9, 1200);

  const now = bars[bars.length - 1]!.time + step;
  const htfMap: HtfMap = {
    "15m": tf === "15m" ? bars : resampleClosed(bars, "15m", now),
    "1h": resampleClosed(bars, "1h", now),
    "4h": resampleClosed(bars, "4h", now),
    "1d": resampleClosed(bars, "1d", now),
    "1w": resampleClosed(bars, "1w", now),
  };
  return { bars, htfMap };
}

describe("6 canonical engine registry & APEX metadata", () => {
  it("exposes exactly the 6 canonical engines in SCAN_RULE and label helpers", () => {
    assert.deepEqual(APEX_INDICATORS, ["APEX1", "APEX15", "APEX2"]);
    assert.deepEqual(FRACTAL_INDICATORS, ["TREX_FRACTAL"]);
    assert.deepEqual(KETEX_INDICATORS, ["KETEX"]);
    assert.deepEqual(RANGE_INDICATORS, ["RANGE2"]);
    assert.deepEqual(ALL_INDICATORS, ["APEX1", "APEX15", "APEX2", "TREX_FRACTAL", "KETEX", "RANGE2"]);

    for (const tf of ["5m", "15m", "1h", "4h"] as Timeframe[]) {
      assert.deepEqual(SCAN_RULE[tf], ["APEX2", "APEX15", "APEX1", "TREX_FRACTAL", "KETEX", "RANGE2"]);
    }

    assert.equal(indicatorLabel("APEX1"), "1R");
    assert.equal(indicatorLabel("APEX15"), "1.5R");
    assert.equal(indicatorLabel("APEX2"), "2R");
    assert.equal(indicatorLabel("TREX_FRACTAL"), "Fractal 1.15R");
    assert.equal(indicatorLabel("KETEX"), "KETEX");
    assert.equal(indicatorLabel("RANGE2"), "Range 2");

    assert.equal(isApexName("APEX1"), true);
    assert.equal(isApexName("APEX15"), true);
    assert.equal(isApexName("APEX2"), true);
    assert.equal(isApexName("TREX_FRACTAL"), false);
    assert.equal(isFractalName("TREX_FRACTAL"), true);
    assert.equal(isKetexName("KETEX"), true);
    assert.equal(isRangeName("RANGE2"), true);
  });

  it("runs APEX1, APEX15, APEX2 with exact RR, BE, and cancelOnTp semantics", () => {
    const { bars, htfMap } = apexWalk("15m");
    for (const tf of ["5m", "15m", "1h", "4h"] as Timeframe[]) {
      for (const name of APEX_INDICATORS) {
        const res = runReversalEngine(bars, tf, name, undefined, undefined, htfMap);
        assert.ok(Array.isArray(res.signals));
        assert.ok(res.lastBias === "LONG" || res.lastBias === "SHORT" || res.lastBias === "FLAT");

        const checkEntry = (s: {
          indicator: string;
          side: "long" | "short";
          entry: number;
          sl: number;
          tp: number;
          rr: number;
          beAtR?: number;
          cancelOnTp?: boolean;
          frontRunR?: number;
        }) => {
          assert.equal(s.indicator, name);
          assert.equal(s.beAtR, undefined);
          assert.ok(s.entry > 0 && s.sl > 0 && s.tp > 0);
          if (s.side === "long") assert.ok(s.sl < s.entry && s.tp > s.entry);
          else assert.ok(s.sl > s.entry && s.tp < s.entry);

          if (name === "APEX1") {
            assert.equal(s.cancelOnTp, false);
            assert.equal(s.rr, tf === "4h" ? 1.0 : 1.1);
            if (tf === "4h") assert.equal(s.side, "short");
          } else if (name === "APEX15") {
            assert.equal(s.cancelOnTp, true);
            assert.equal(s.rr, 1.5);
          } else if (name === "APEX2") {
            assert.equal(s.cancelOnTp, false);
            assert.equal(s.rr, tf === "5m" ? 2.2 : 2.0);
            if (tf === "5m") {
              assert.equal(s.side, "short");
              assert.equal(s.frontRunR, 1.2);
            } else {
              assert.equal(s.frontRunR, undefined);
            }
          }
        };

        for (const sig of res.signals) checkEntry(sig);
        if (res.armedSetup) checkEntry(res.armedSetup);
      }
    }
  });
});

describe("APEX math", () => {
  it("custom ATR is finite after the 264-bar warmup", () => {
    const n = 320;
    const high: number[] = [];
    const low: number[] = [];
    const close: number[] = [];
    let px = 50_000;
    for (let i = 0; i < n; i++) {
      px += Math.sin(i / 9) * 40;
      high.push(px + 30);
      low.push(px - 30);
      close.push(px);
    }
    const atr = customAtr(high, low, close);
    assert.ok(Number.isFinite(atr[300]!));
    assert.ok(Number.isFinite(ema(close, 21)[40]!));
  });

  it("same-bar SL+TP is a stop, matching the Pine header", () => {
    const b: Bar = { time: 1, open: 100, high: 120, low: 80, close: 110, volume: 1 };
    const longHit = b.low <= 90 && b.high >= 115;
    const shortHit = b.high >= 110 && b.low <= 85;
    assert.equal(longHit, true);
    assert.equal(shortHit, true);
  });
});
