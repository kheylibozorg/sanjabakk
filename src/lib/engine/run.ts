import { resample } from "./math.ts";
import { runFractalEngine } from "./fractal.ts";
import { runKetexEngine } from "./ketex.ts";
import { runRange2Engine } from "./range2.ts";
import { runReversalEngine } from "./reversal.ts";
import {
  SCAN_RULE,
  TF_MS,
  isApexName,
  isFractalName,
  isKetexName,
  isRangeName,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type IndicatorName,
  type KlineTf,
  type Signal,
  type Timeframe,
} from "./types.ts";

export function runIndicator(
  bars: Bar[],
  tf: Timeframe,
  name: IndicatorName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  if (isApexName(name)) {
    return runReversalEngine(bars, tf, name, htfBars, htf2Bars, htfMap);
  }
  if (isFractalName(name)) {
    return runFractalEngine(bars, tf, htfBars, htf2Bars, htfMap);
  }
  if (isKetexName(name)) {
    return runKetexEngine(bars, tf, htfBars, htf2Bars, htfMap);
  }
  if (isRangeName(name)) {
    return runRange2Engine(bars, tf, htfBars, htf2Bars, htfMap);
  }
  return runReversalEngine(bars, tf, "APEX1", htfBars, htf2Bars, htfMap);
}

/** Drop the still-forming candle. Never slice blindly — at exact close the last row is already closed. */
export function onlyClosedBars(bars: Bar[], tf: KlineTf, now = Date.now()): Bar[] {
  const ms = TF_MS[tf];
  return bars.filter((b) => Number.isFinite(b.time) && b.time + ms <= now + 2000);
}

/** Resample closed lower-timeframe bars into strictly closed target-timeframe buckets. */
export function resampleClosed(bars: Bar[], targetTf: KlineTf, now = Date.now()): Bar[] {
  return onlyClosedBars(resample(bars, TF_MS[targetTf]), targetTf, now);
}

export function scanBarClosed(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  lastN = 1,
  htf2Bars?: Bar[],
  names?: readonly IndicatorName[],
  htfMap?: HtfMap,
): Signal[] {
  const list = names === undefined ? SCAN_RULE[tf] : names;
  if (!bars.length || !list.length) return [];
  const n = Math.max(1, Math.min(8, lastN));
  const want = new Set(bars.slice(-n).map((b) => b.time));
  const found: Signal[] = [];
  for (const name of list) {
    try {
      const res = runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap);
      for (const sig of res.signals) {
        if (!want.has(sig.barTime)) continue;
        found.push(sig);
      }
    } catch {
      /* isolate single engine failure so remaining engines continue scanning */
    }
  }
  return found;
}

export function scanArmedClosed(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  names?: readonly IndicatorName[],
  htfMap?: HtfMap,
): ArmedSetup[] {
  const list = names === undefined ? SCAN_RULE[tf] : names;
  if (!bars.length || !list.length) return [];
  const found: ArmedSetup[] = [];
  for (const name of list) {
    try {
      const res = runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap);
      if (res.armedSetups && res.armedSetups.length) {
        found.push(...res.armedSetups);
      } else if (res.armedSetup) {
        found.push(res.armedSetup);
      }
    } catch {
      /* isolate single engine failure so remaining engines continue scanning */
    }
  }
  return found;
}

export function allSignals(
  bars: Bar[],
  tf: Timeframe,
  name: IndicatorName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
) {
  return runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap).signals;
}

export { resample };
export { TF_MS, HTF_MS, type ArmedSetup } from "./types.ts";
