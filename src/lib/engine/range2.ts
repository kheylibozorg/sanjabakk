import {
  atr,
  customAtr,
  dmi,
  ema,
  htfAtIndex,
  resample,
  trueRange,
} from "./math.ts";
import {
  HTF_OF,
  TF_MS,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type Signal,
  type Timeframe,
} from "./types.ts";

// Exact defaults from range 2 .txt ("Strict" Pivot + Range Mode)
const RR = 1.75;
const SWEEP_ATR = 0.36;
const SL_ATR_MULT = 0.75;
const FTC_WAIT = 14;
const COOLDOWN_BARS = 2;

const MIN_AGE = 2;
const OPP_PIV_FRAC = 0.4;
const ARM_LOC_MIN = 0.52;

const BOX_LEN = 16;
const MIN_COMPRESS = 3;
const UNLOCK_BARS = 12;
const ADX_MAX = 26.0;
const CHOP_MIN = 38.0;
const SQUEEZE_MAX = 1.08;
const EMA_SEP_MAX = 2.0;
const HTF_ADX_MAX = 28.0;
const HTF_CHOP_MIN = 38.0;
const HTF_EMA_SEP_MAX = 2.0;
const BREAK_ATR = 0.14;

const EDGE_PCT = 0.2;
const AWAY_PCT = 0.28;
const ENTRY_MAX_PCT = 0.34;
const MAX_POKE_ATR = 0.55;
const BUF_FRAC = 0.03;
const MAX_SL_FRAC = 0.45;
const MAX_TP_BOX_FRAC = 0.85;
const MIN_RANGE_ATR = 0.9;
const MAX_RANGE_ATR = 6.0;
const ADX_KILL = 33.0;

function pineCatr(high: number[], low: number[], close: number[]): number[] {
  const full = customAtr(high, low, close);
  const a14 = atr(high, low, close, 14);
  return full.map((v, i) => (Number.isFinite(v) ? v : a14[i]!));
}

function pineChop(high: number[], low: number[], close: number[], length = 14): number[] {
  const n = high.length;
  const out = new Array<number>(n).fill(NaN);
  const tr = trueRange(high, low, close);
  const logLen = Math.log10(length);
  for (let i = length - 1; i < n; i++) {
    let trSum = 0;
    let hh = -Infinity;
    let ll = Infinity;
    let valid = true;
    for (let j = i - length + 1; j <= i; j++) {
      const t = tr[j]!;
      const hj = high[j]!;
      const lj = low[j]!;
      if (!Number.isFinite(t) || !Number.isFinite(hj) || !Number.isFinite(lj)) {
        valid = false;
        break;
      }
      trSum += t;
      if (hj > hh) hh = hj;
      if (lj < ll) ll = lj;
    }
    if (valid) {
      out[i] =
        (100.0 * Math.log10(Math.max(trSum, 1e-10) / Math.max(hh - ll, 1e-10))) / logLen;
    }
  }
  return out;
}

/** `highest(src[1], len)` and `abs(highestbars(src[1], len))` at bar `i`. */
function highestPrevWithAge(src: number[], i: number, len: number): { val: number; age: number } {
  if (i < len) return { val: NaN, age: NaN };
  let best = -Infinity;
  let age = 0;
  for (let off = 0; off < len; off++) {
    const v = src[i - 1 - off]!;
    if (!Number.isFinite(v)) return { val: NaN, age: NaN };
    if (v > best) {
      best = v;
      age = off;
    }
  }
  return { val: best, age };
}

/** `lowest(src[1], len)` and `abs(lowestbars(src[1], len))` at bar `i`. */
function lowestPrevWithAge(src: number[], i: number, len: number): { val: number; age: number } {
  if (i < len) return { val: NaN, age: NaN };
  let best = Infinity;
  let age = 0;
  for (let off = 0; off < len; off++) {
    const v = src[i - 1 - off]!;
    if (!Number.isFinite(v)) return { val: NaN, age: NaN };
    if (v < best) {
      best = v;
      age = off;
    }
  }
  return { val: best, age };
}

/** 1:1 port of range 2 .txt (`RANGE2`). */
export function runRange2Engine(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  _htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  const open = bars.map((b) => b.open);
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const barMs = TF_MS[tf];
  const minStopPct = tf === "5m" ? 0.0025 : tf === "15m" ? 0.0028 : 0.0032;
  const minTpPct = tf === "5m" ? 0.003 : tf === "15m" ? 0.004 : 0.005;

  const htfTf = HTF_OF[tf];
  const htfMs = TF_MS[htfTf];
  const hBars =
    htfMap?.[htfTf] && htfMap[htfTf]!.length
      ? htfMap[htfTf]!
      : htfBars && htfBars.length
        ? htfBars
        : resample(bars, htfMs);

  const hTimes = hBars.map((b) => b.time);
  const hHighs = hBars.map((b) => b.high);
  const hLows = hBars.map((b) => b.low);
  const hCloses = hBars.map((b) => b.close);
  const hCatrs = pineCatr(hHighs, hLows, hCloses);
  const hEma21 = ema(hCloses, 21);
  const hEma84 = ema(hCloses, 84);
  const hAdx = dmi(hHighs, hLows, hCloses, 14, 14).adx;
  const hChop = pineChop(hHighs, hLows, hCloses, 14);
  const hHtfOk = hCloses.map((_, idx) => {
    const a = hCatrs[idx]!;
    const e21 = hEma21[idx]!;
    const e84 = hEma84[idx]!;
    const ax = hAdx[idx]!;
    const ch = hChop[idx]!;
    const sep = Number.isFinite(a) && a > 0 && Number.isFinite(e21) && Number.isFinite(e84) ? Math.abs(e21 - e84) / a : 0;
    const adxOk = !Number.isFinite(ax) || ax <= HTF_ADX_MAX;
    const chopOk = !Number.isFinite(ch) || ch >= HTF_CHOP_MIN;
    return adxOk && chopOk && sep <= HTF_EMA_SEP_MAX;
  });

  const catr = pineCatr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const atr100 = atr(high, low, close, 100);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const adxArr = dmi(high, low, close, 14, 14).adx;
  const chopArr = pineChop(high, low, close, 14);

  let compressRun = 0;
  let unlockRun = 0;
  let locked = false;
  let lockHi = NaN;
  let lockLo = NaN;
  let loTouches = 0;
  let hiTouches = 0;
  let leftLo = false;
  let leftHi = false;
  let sawOppForLo = false;
  let sawOppForHi = false;
  let lastFill = -9999;

  let armFtc = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armDir = 0;
  let armAge = 0;
  let armStart = -1;
  let armAtr = NaN;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const o = open[i]!;
    const h = high[i]!;
    const l = low[i]!;
    const c = close[i]!;
    const a = catr[i]!;
    const a14 = atr14[i]!;
    const a100 = atr100[i]!;
    const e21 = ema21[i]!;
    const e84 = ema84[i]!;
    const ax = adxArr[i]!;
    const ch = chopArr[i]!;

    const barCloseTime = bars[i]!.time + barMs;
    const hIdx = htfAtIndex(hTimes, barCloseTime, htfMs);
    const htfOk = hIdx >= 0 ? Boolean(hHtfOk[hIdx]) : false;

    const pivHi3 = i >= 2 && high[i - 1]! >= high[i - 2]! && high[i - 1]! >= h;
    const pivLo3 = i >= 2 && low[i - 1]! <= low[i - 2]! && low[i - 1]! <= l;

    const { val: boxHi, age: hiAge } = highestPrevWithAge(high, i, BOX_LEN);
    const { val: boxLo, age: loAge } = lowestPrevWithAge(low, i, BOX_LEN);
    const boxHt = boxHi - boxLo;
    const emaSep = Number.isFinite(a) && a > 0 ? Math.abs(e21 - e84) / a : 99.0;
    const atrRatio = Number.isFinite(a14) && Number.isFinite(a100) ? a14 / Math.max(a100, 1e-12) : NaN;

    let compressing = false;
    if (htfOk && Number.isFinite(a) && a > 0 && Number.isFinite(boxHt) && boxHt > 0) {
      const ha = boxHt / a;
      const adxOk = !Number.isFinite(ax) || ax <= ADX_MAX;
      const sqOk = !Number.isFinite(atrRatio) || atrRatio <= SQUEEZE_MAX;
      const chopOk = !Number.isFinite(ch) || ch >= CHOP_MIN;
      const emaOk = emaSep <= EMA_SEP_MAX;
      const ageOk = hiAge >= MIN_AGE && loAge >= MIN_AGE;
      const widthOk = ha >= MIN_RANGE_ATR && ha <= MAX_RANGE_ATR;
      compressing = adxOk && sqOk && chopOk && emaOk && ageOk && widthOk;
    }

    compressRun = compressing ? compressRun + 1 : 0;
    unlockRun = compressing ? 0 : unlockRun + 1;

    let justLocked = false;
    if (!locked && compressRun >= MIN_COMPRESS && Number.isFinite(boxHi) && Number.isFinite(boxLo)) {
      locked = true;
      lockHi = boxHi;
      lockLo = boxLo;
      loTouches = 1;
      hiTouches = 1;
      const ht0 = lockHi - lockLo;
      leftLo = c >= lockLo + AWAY_PCT * ht0;
      leftHi = c <= lockHi - AWAY_PCT * ht0;
      sawOppForLo = false;
      sawOppForHi = false;
      armFtc = NaN;
      armSl = NaN;
      armTp = NaN;
      armDir = 0;
      justLocked = true;
    }

    const height = lockHi - lockLo;
    const broke =
      locked && Number.isFinite(a) && (c > lockHi + BREAK_ATR * a || c < lockLo - BREAK_ATR * a);
    const adxDead = locked && Number.isFinite(ax) && ax >= ADX_KILL;

    if (
      locked &&
      (broke || adxDead || unlockRun >= UNLOCK_BARS || !htfOk || !Number.isFinite(height) || height <= 0)
    ) {
      locked = false;
      lockHi = NaN;
      lockLo = NaN;
      armFtc = NaN;
      armSl = NaN;
      armTp = NaN;
      armDir = 0;
      loTouches = 0;
      hiTouches = 0;
      leftLo = false;
      leftHi = false;
      sawOppForLo = false;
      sawOppForHi = false;
    }

    if (locked && !justLocked && Number.isFinite(height) && height > 0) {
      if (pivHi3 && high[i - 1]! >= lockLo + OPP_PIV_FRAC * height) sawOppForLo = true;
      if (pivLo3 && low[i - 1]! <= lockHi - OPP_PIV_FRAC * height) sawOppForHi = true;
    }

    // 1) Check pending resting limit order fill
    if (locked && !justLocked && armDir !== 0 && Number.isFinite(armFtc)) {
      armAge += 1;
      const tagged = armDir === 1 ? l <= armFtc : h >= armFtc;
      const invalidated = armDir === 1 ? c < armSl : c > armSl;
      if (armAge > FTC_WAIT) {
        armFtc = NaN;
        armDir = 0;
      } else if (tagged) {
        if (i - lastFill >= COOLDOWN_BARS) {
          const entry =
            armDir === 1 && o < armFtc ? o : armDir === -1 && o > armFtc ? o : armFtc;
          const risk = Math.abs(entry - armSl);
          if (risk > 0) {
            const tp = armDir === 1 ? entry + RR * risk : entry - RR * risk;
            if (armDir === 1) {
              leftLo = false;
              sawOppForLo = false;
            } else {
              leftHi = false;
              sawOppForHi = false;
            }
            lastFill = i;
            signals.push({
              barIndex: i,
              barTime: bars[i]!.time,
              indicator: "RANGE2",
              side: armDir === 1 ? "long" : "short",
              entry,
              sl: armSl,
              tp,
              rr: RR,
              atr: Number.isFinite(armAtr) ? armAtr : a,
              cancelOnTp: false,
              reason: `Range 2 Touch #2 ${armDir === 1 ? "long" : "short"} sweep limit fill`,
            });
          }
        }
        armFtc = NaN;
        armSl = NaN;
        armTp = NaN;
        armDir = 0;
      } else if (invalidated) {
        armFtc = NaN;
        armSl = NaN;
        armTp = NaN;
        armDir = 0;
      }
    }

    // 2) Project pre-arrival limit order at Touch #2
    const rng = Math.max(h - l, 1e-10);
    const closeLocL = (c - l) / rng;
    const closeLocS = (h - c) / rng;

    if (
      locked &&
      !justLocked &&
      armDir === 0 &&
      i - lastFill >= COOLDOWN_BARS &&
      Number.isFinite(a) &&
      a > 0 &&
      height > 0
    ) {
      const nearLo = l <= lockLo + EDGE_PCT * height;
      const nearHi = h >= lockHi - EDGE_PCT * height;
      const pokeOkLo = l < lockLo ? lockLo - l <= MAX_POKE_ATR * a : true;
      const pokeOkHi = h > lockHi ? h - lockHi <= MAX_POKE_ATR * a : true;

      if (nearLo) loTouches += 1;
      else if (c >= lockLo + AWAY_PCT * height) leftLo = true;

      if (nearHi) hiTouches += 1;
      else if (c <= lockHi - AWAY_PCT * height) leftHi = true;

      const pivOkL = OPP_PIV_FRAC <= 0 || sawOppForLo;
      const pivOkS = OPP_PIV_FRAC <= 0 || sawOppForHi;

      let goL =
        pivOkL &&
        leftLo &&
        nearLo &&
        pokeOkLo &&
        loTouches >= 2 &&
        c >= lockLo &&
        c - lockLo <= ENTRY_MAX_PCT * height &&
        closeLocL >= ARM_LOC_MIN;
      let goS =
        pivOkS &&
        leftHi &&
        nearHi &&
        pokeOkHi &&
        hiTouches >= 2 &&
        c <= lockHi &&
        lockHi - c <= ENTRY_MAX_PCT * height &&
        closeLocS >= ARM_LOC_MIN;

      if (goL && goS) {
        if (c - lockLo <= lockHi - c) goS = false;
        else goL = false;
      }

      const armSide = goL ? 1 : goS ? -1 : 0;
      if (armSide !== 0) {
        const ftc =
          armSide === 1 ? Math.min(l, lockLo) - SWEEP_ATR * a : Math.max(h, lockHi) + SWEEP_ATR * a;
        const minSl = minStopPct * ftc;
        let slDist = Math.max(SL_ATR_MULT * a, minSl, (minTpPct * ftc) / RR);
        const room =
          armSide === 1
            ? lockHi - BUF_FRAC * height - ftc
            : ftc - (lockLo + BUF_FRAC * height);
        if (room > 0) {
          if (slDist > room / RR) slDist = room / RR;
          const tpDist = RR * slDist;
          const slOk = slDist >= minSl && slDist <= MAX_SL_FRAC * height;
          const tpOk = tpDist / ftc + 1e-12 >= minTpPct;
          const tpBoxOk = tpDist / height <= MAX_TP_BOX_FRAC + 1e-12;
          if (slOk && tpOk && tpBoxOk) {
            armFtc = ftc;
            armSl = armSide === 1 ? ftc - slDist : ftc + slDist;
            armTp = armSide === 1 ? ftc + tpDist : ftc - tpDist;
            armDir = armSide;
            armAge = 0;
            armStart = i;
            armAtr = a;
          }
        }
      }
    }

    lastBias = locked
      ? c <= (lockLo + lockHi) / 2
        ? "LONG"
        : "SHORT"
      : "FLAT";
  }

  let armedSetup: ArmedSetup | null = null;
  if (locked && armDir !== 0 && Number.isFinite(armFtc) && armStart >= 0 && n > 0) {
    armedSetup = {
      indicator: "RANGE2",
      side: armDir === 1 ? "long" : "short",
      entry: armFtc,
      sl: armSl,
      tp: armTp,
      rr: RR,
      atr: Number.isFinite(armAtr) ? armAtr : 0,
      armAge,
      ftcWait: FTC_WAIT,
      armedBarIndex: armStart,
      armedBarTime: bars[armStart]!.time,
      cancelOnTp: false,
      reason: `Range 2 Touch #2 ${armDir === 1 ? "long" : "short"} sweep limit`,
    };
  }

  const last = n - 1;
  return {
    signals,
    lastAtr: last >= 0 && Number.isFinite(catr[last]) ? catr[last]! : 0,
    lastClose: last >= 0 ? close[last]! : 0,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
  };
}
