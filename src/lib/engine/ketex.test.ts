import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runKetexEngine } from "./ketex.ts";
import { walkPath } from "./paper.ts";
import { resampleClosed } from "./run.ts";
import {
  TF_MS,
  isApexName,
  isFractalName,
  isKetexName,
  isRangeName,
  type Bar,
  type HtfMap,
} from "./types.ts";

function ketexWalk(n = 360): { bars: Bar[]; htfMap: HtfMap } {
  const bars: Bar[] = [];
  let px = 100;
  const t0 = Date.UTC(2024, 0, 1);
  const step = TF_MS["5m"];
  for (let i = 0; i < n; i++) {
    px += Math.sin(i / 11) * 0.35 + Math.cos(i / 29) * 0.15;
    const high = px + 0.4 + (i % 7) * 0.02;
    const low = px - 0.4 - (i % 5) * 0.02;
    bars.push({
      time: t0 + i * step,
      open: px - 0.05,
      high,
      low,
      close: px,
      volume: 1000 + (i % 20) * 10,
    });
  }
  const now = bars[bars.length - 1]!.time + step;
  const htfMap: HtfMap = {
    "15m": resampleClosed(bars, "15m", now),
    "20m": resampleClosed(bars, "20m", now),
    "80m": resampleClosed(bars, "80m", now),
    "1h": resampleClosed(bars, "1h", now),
    "4h": resampleClosed(bars, "4h", now),
    "1d": resampleClosed(bars, "1d", now),
    "4d": resampleClosed(bars, "4d", now),
  };
  return { bars, htfMap };
}

describe("KETEX Pro v4 (Dual-TP 1R -> BE+fee -> 2R)", () => {
  it("verifies KETEX type guards", () => {
    assert.equal(isKetexName("KETEX"), true);
    assert.equal(isKetexName("APEX2"), false);
    assert.equal(isApexName("KETEX"), false);
    assert.equal(isFractalName("KETEX"), false);
    assert.equal(isRangeName("KETEX"), false);
  });

  it("never emits on warmup, enforces Dual-TP 1R->BE->2R geometry and cancelOnTp across TFs", () => {
    const { bars, htfMap } = ketexWalk(360);
    for (const tf of ["5m", "15m", "1h", "4h"] as const) {
      const res = runKetexEngine(bars, tf, undefined, undefined, htfMap);
      assert.ok(Array.isArray(res.signals));
      assert.ok(res.lastBias === "LONG" || res.lastBias === "SHORT" || res.lastBias === "FLAT");

      const checkSetup = (s: {
        indicator: string;
        side: "long" | "short";
        entry: number;
        sl: number;
        tp: number;
        tp1?: number;
        tp1Frac?: number;
        beOffsetR?: number;
        cancelOnTp?: boolean;
        rr: number;
      }) => {
        assert.equal(s.indicator, "KETEX");
        assert.equal(s.rr, 2.0);
        assert.equal(s.tp1Frac, 0.5);
        assert.equal(s.cancelOnTp, true);
        assert.ok(s.entry > 0 && s.sl > 0 && s.tp > 0 && (s.tp1 ?? 0) > 0);
        const slDist = Math.abs(s.entry - s.sl);
        const tpDist = Math.abs(s.tp - s.entry);
        const tp1Dist = Math.abs((s.tp1 ?? 0) - s.entry);
        assert.ok(Math.abs(tpDist / slDist - 2.0) < 1e-9);
        assert.ok(Math.abs(tp1Dist / slDist - 1.0) < 1e-9);
        const expectedBeOffsetR = (s.entry * 0.0008) / Math.max(slDist, 1e-10);
        assert.ok(Math.abs((s.beOffsetR ?? 0) - expectedBeOffsetR) < 1e-9);
        if (s.side === "long") {
          assert.ok(s.sl < s.entry && s.tp1! > s.entry && s.tp > s.tp1!);
        } else {
          assert.ok(s.sl > s.entry && s.tp1! < s.entry && s.tp < s.tp1!);
        }
      };

      for (const s of res.signals) {
        assert.ok(s.barIndex > 270);
        checkSetup(s);
      }
      if (res.armedSetup) checkSetup(res.armedSetup);
    }
  });

  it("executes TP1 50% scale-out and moves remaining SL to +0.08% BE buffer in walkPath", () => {
    const t0 = Date.UTC(2025, 0, 1);
    const step = TF_MS["5m"];
    const entry = 100;
    const sl = 98; // slDist = 2
    const tp1 = 102; // 1.0R
    const tp2 = 104; // 2.0R
    const beOffsetR = (entry * 0.0008) / 2; // 0.04R -> +0.08 price = 100.08

    const bars: Bar[] = [
      { time: t0, open: 100, high: 102.3, low: 99.6, close: 101.8, volume: 100 }, // hits TP1 without hitting TP2 or SL
      { time: t0 + step, open: 101.8, high: 102.0, low: 100.05, close: 100.2, volume: 100 }, // pulls back to 100.08 BE stop!
    ];
    const res = walkPath({
      side: "long",
      entry,
      sl,
      origSl: sl,
      tp: tp2,
      tp1,
      tp1Frac: 0.5,
      beOffsetR,
      bars,
    });
    assert.equal(res.tp1Hit, true);
    assert.equal(res.tp1BarTime, t0);
    assert.equal(res.beMoved, true);
    assert.equal(res.hit?.reason, "be");
    assert.ok(Math.abs((res.hit?.exit ?? 0) - 100.08) < 1e-9);
  });
});
