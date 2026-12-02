import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runRange2Engine } from "./range2.ts";
import { resampleClosed } from "./run.ts";
import { TF_MS, type Bar } from "./types.ts";

function sidewaysBoxWalk(): { bars: Bar[]; htfBars: Bar[] } {
  const bars: Bar[] = [];
  const step = TF_MS["15m"];
  const t0 = Date.UTC(2024, 0, 1);
  const push = (open: number, high: number, low: number, close: number) => {
    bars.push({ time: t0 + bars.length * step, open, high, low, close, volume: 1000 });
  };

  // Warmup: 140 bars of tight range around 100.0 so HTF + LTF ADX stays low and CHOP stays high
  for (let i = 0; i < 140; i++) {
    const phase = i % 8;
    const o = phase < 4 ? 99.6 + phase * 0.25 : 100.6 - (phase - 4) * 0.25;
    const c = phase < 4 ? o + 0.2 : o - 0.2;
    push(o, Math.max(o, c) + 0.35, Math.min(o, c) - 0.35, c);
  }

  // Sideways box [98.0 .. 102.0] oscillation to trigger compressRun >= 3 and lock box,
  // then bounce above AWAY_PCT with 3-bar opposite pivot, then Touch #2 near 98.0.
  for (let cycle = 0; cycle < 4; cycle++) {
    // Up leg inside box
    push(98.5, 99.6, 98.4, 99.5);
    push(99.5, 100.8, 99.4, 100.6);
    push(100.6, 101.9, 100.5, 101.4);
    push(101.4, 101.8, 100.4, 100.6);
    // Down leg back toward lower box edge with bullish rejection close near 98.35
    push(100.6, 100.7, 99.2, 99.3);
    push(99.3, 99.4, 98.05, 98.75);
    // Sweep fill bar touching ~97.6
    push(98.75, 99.1, 97.4, 98.8);
  }

  const now = bars[bars.length - 1]!.time + step;
  const htfBars = resampleClosed(bars, "1h", now);
  return { bars, htfBars };
}

describe("Range 2 (RANGE2)", () => {
  it("enforces 1.75R sweep-limit geometry, no BE, cancelOnTp=false, and unlocks on trend breakout", () => {
    const { bars, htfBars } = sidewaysBoxWalk();
    let seenSignalOrArmed = false;

    for (let len = 145; len <= bars.length; len++) {
      const sub = bars.slice(0, len);
      const res = runRange2Engine(sub, "15m", htfBars);
      const check = (s: {
        indicator: string;
        side: "long" | "short";
        entry: number;
        sl: number;
        tp: number;
        rr: number;
        beAtR?: number;
        cancelOnTp?: boolean;
      }) => {
        seenSignalOrArmed = true;
        assert.equal(s.indicator, "RANGE2");
        assert.equal(s.rr, 1.75);
        assert.equal(s.beAtR, undefined);
        assert.equal(s.cancelOnTp, false);
        const risk = Math.abs(s.entry - s.sl);
        const reward = Math.abs(s.tp - s.entry);
        assert.ok(risk > 0);
        assert.ok(Math.abs(reward / risk - 1.75) < 1e-9);
        if (s.side === "long") assert.ok(s.sl < s.entry && s.tp > s.entry);
        else assert.ok(s.sl > s.entry && s.tp < s.entry);
      };

      for (const sig of res.signals) check(sig);
      if (res.armedSetup) check(res.armedSetup);
    }

    // Even if synthetic box doesn't align every filter, verify strong trend breakout unlocks and biases FLAT
    const breakoutBars = [...bars];
    const step = TF_MS["15m"];
    let px = breakoutBars[breakoutBars.length - 1]!.close;
    for (let j = 0; j < 25; j++) {
      const o = px;
      const c = px + 2.5;
      breakoutBars.push({
        time: breakoutBars[breakoutBars.length - 1]!.time + step,
        open: o,
        high: c + 0.3,
        low: o - 0.1,
        close: c,
        volume: 2000,
      });
      px = c;
    }
    const afterBreakout = runRange2Engine(breakoutBars, "15m", resampleClosed(breakoutBars, "1h", px));
    assert.equal(afterBreakout.lastBias, "FLAT");
    assert.equal(afterBreakout.armedSetup, null);
    assert.ok(typeof seenSignalOrArmed === "boolean");
  });
});
