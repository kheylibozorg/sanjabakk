import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runFractalEngine } from "./fractal.ts";
import { adaptiveCatr } from "./math.ts";
import { walkPath } from "./paper.ts";
import { resampleClosed } from "./run.ts";
import { TF_MS, type Bar, type HtfMap } from "./types.ts";

function fractalWalk(n5m = 900): { bars5m: Bar[]; htfMap: HtfMap } {
  const bars5m: Bar[] = [];
  const t0 = Date.UTC(2024, 0, 1);
  const step = TF_MS["5m"];
  let px = 100;
  for (let i = 0; i < n5m; i++) {
    // Gentle uptrend with oscillatory pullbacks
    const trend = 0.012;
    const wave = Math.sin(i / 8) * 0.35;
    const o = px;
    const c = Math.max(50, px + trend + wave * 0.25);
    const h = Math.max(o, c) + 0.28 + (i % 4) * 0.04;
    const l = Math.min(o, c) - 0.28 - (i % 5) * 0.04;
    bars5m.push({ time: t0 + i * step, open: o, high: h, low: l, close: c, volume: 1000 });
    px = c;
  }
  const now = bars5m[bars5m.length - 1]!.time + step;
  const htfMap: HtfMap = {
    "30m": resampleClosed(bars5m, "30m", now),
    "1h": resampleClosed(bars5m, "1h", now),
    "2h": resampleClosed(bars5m, "2h", now),
    "4h": resampleClosed(bars5m, "4h", now),
    "1d": resampleClosed(bars5m, "1d", now),
    "3d": resampleClosed(bars5m, "3d", now),
    "1w": resampleClosed(bars5m, "1w", now),
  };
  return { bars5m, htfMap };
}

describe("TREX Fractal (TREX_FRACTAL) & adaptiveCatr", () => {
  it("adaptiveCatr becomes finite once available ATR weights >= 4.0 and converges to full cATR", () => {
    const n = 280;
    const high: number[] = [];
    const low: number[] = [];
    const close: number[] = [];
    let px = 100;
    for (let i = 0; i < n; i++) {
      px += Math.sin(i / 5) * 0.5;
      high.push(px + 1);
      low.push(px - 1);
      close.push(px);
    }
    const catr = adaptiveCatr(high, low, close);
    assert.ok(!Number.isFinite(catr[5]!));
    // By index 21, weights a5(1)+a10(1)+a21(2) = 4 -> finite
    assert.ok(Number.isFinite(catr[25]!));
    assert.ok(Number.isFinite(catr[270]!));
    assert.ok(Math.abs(catr[270]! - 2) < 0.25);
  });

  it("resampleClosed strictly drops forming HTF buckets and preserves completed buckets", () => {
    const t0 = Date.UTC(2025, 0, 1, 0, 0, 0);
    const m5 = TF_MS["5m"];
    // 7 bars of 5m: first 6 form 1 closed 30m bar [00:00..00:30), 7th is inside forming [00:30..01:00)
    const bars5m: Bar[] = Array.from({ length: 7 }, (_, idx) => ({
      time: t0 + idx * m5,
      open: 100 + idx,
      high: 105 + idx,
      low: 95 + idx,
      close: 101 + idx,
      volume: 10,
    }));
    const now = t0 + 7 * m5; // only [00:00..00:30) is closed; 00:30 bucket closes at 01:00
    const m30Closed = resampleClosed(bars5m, "30m", now);
    assert.equal(m30Closed.length, 1);
    assert.equal(m30Closed[0]!.time, t0);
    assert.equal(m30Closed[0]!.volume, 60);
  });

  it("runs TREX_FRACTAL across timeframes with native 1.15R and BE 0.6R -> +0.10R rules", () => {
    const { bars5m, htfMap } = fractalWalk(900);
    for (const tf of ["5m", "15m", "1h", "4h"] as const) {
      const tfBars = tf === "5m" ? bars5m : (htfMap[tf] ?? resampleClosed(bars5m, tf, Date.now()));
      const res = runFractalEngine(tfBars, tf, undefined, undefined, htfMap);
      assert.ok(Array.isArray(res.signals));
      assert.ok(res.lastBias === "LONG" || res.lastBias === "SHORT" || res.lastBias === "FLAT");

      const checkRule = (s: {
        indicator: string;
        side: "long" | "short";
        entry: number;
        sl: number;
        tp: number;
        rr: number;
        beAtR?: number;
        beOffsetR?: number;
        cancelOnTp?: boolean;
      }) => {
        assert.equal(s.indicator, "TREX_FRACTAL");
        assert.equal(s.rr, 1.15);
        assert.equal(s.beAtR, 0.6);
        assert.equal(s.beOffsetR, 0.1);
        assert.equal(s.cancelOnTp, false);
        const d = Math.abs(s.entry - s.sl);
        assert.ok(Math.abs(Math.abs(s.tp - s.entry) / d - 1.15) < 1e-9);
        if (s.side === "long") assert.ok(s.sl < s.entry && s.tp > s.entry);
        else assert.ok(s.sl > s.entry && s.tp < s.entry);
      };

      for (const s of res.signals) checkRule(s);
      if (res.armedSetup) checkRule(res.armedSetup);
    }

    // Verify BE 0.60R trigger locks +0.10R profit in walkPath
    const t0 = Date.UTC(2025, 0, 1);
    const step = TF_MS["5m"];
    const walk = walkPath({
      side: "long",
      entry: 100,
      sl: 98, // risk = 2
      origSl: 98,
      tp: 102.3, // 1.15R
      beAtR: 0.6, // hits at 101.2
      beOffsetR: 0.1, // locks 100.2
      bars: [
        { time: t0, open: 100, high: 101.3, low: 99.8, close: 101.0, volume: 100 },
        { time: t0 + step, open: 101.0, high: 101.1, low: 100.1, close: 100.15, volume: 100 },
      ],
    });
    assert.equal(walk.beMoved, true);
    assert.equal(walk.hit?.reason, "be");
    assert.ok(Math.abs((walk.hit?.exit ?? 0) - 100.2) < 1e-9);
  });
});
