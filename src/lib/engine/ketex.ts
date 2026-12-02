import {
  atr,
  customAtr,
  ema,
  highest,
  htfAtIndex,
  lowest,
  resample,
  rsi,
} from "./math.ts";
import {
  TF_MS,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type KlineTf,
  type Signal,
  type Timeframe,
} from "./types.ts";

// Exact defaults from trex_mtf__ketex_pro_v4.txt ("Dual-TP (1R->BE->2R)")
const RR = 2.0;
const TP1_R = 1.0;
const TP1_WEIGHT = 0.5;
const RETRACE_PCT = 0.72;
const LIM_WAIT_BARS = 11;
const FEE_BE_MULT = 0.08 / 100.0; // +0.08% fee buffer on entry for BE SL

const LEG_LOOKBACK = 40;
const LTF_MIN_LEG_ATR = 2.35;
const HTF_MIN_LEG_ATR = 2.1;
const LTF_BAND_ATR = 0.8;
const HTF_BAND_ATR = 0.98;
const MIN_AWAY_ATR = 1.0;
const MIN_ROOM_MULT = 1.7;
const FTC_WAIT = 9;
const COOLDOWN_BARS = 18;
const MIN_DEEP_FTC = 0.04;
const MAX_DEEP_FTC = 0.65;

const USE_DUAL_HTF = true;
const USE_HTF2_EMA55 = true;
const USE_DAILY_ON_LTF = true;
const USE_EMA_STACK = true;
const MAX_HTF1_RSI = 82.0;
const MAX_ATR_RATIO = 1.85;
const MAX_E84_DIST = 9.0;
const CLOSE_LOC_MIN = 0.55;
const SL_ATR_HTF = 0.95;
const SL_ATR_LTF = 1.25;
const HTF_STOP_FLOOR = 0.45;

function ketexTfs(tf: Timeframe): { htf1: KlineTf; htf2: KlineTf } {
  if (tf === "5m") return { htf1: "20m", htf2: "80m" };
  if (tf === "15m") return { htf1: "1h", htf2: "4h" };
  if (tf === "1h") return { htf1: "4h", htf2: "1d" };
  return { htf1: "1d", htf2: "4d" };
}

function getTfBars(
  bars: Bar[],
  targetTf: KlineTf,
  explicit?: Bar[],
  htfMap?: HtfMap,
): Bar[] {
  const fromMap = htfMap?.[targetTf];
  if (fromMap && fromMap.length) return fromMap;
  if (explicit && explicit.length) return explicit;
  return resample(bars, TF_MS[targetTf]);
}

/** 1:1 port of trex_mtf__ketex_pro_v4.txt (`KETEX`). */
export function runKetexEngine(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  const open = bars.map((b) => b.open);
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const barMs = TF_MS[tf];
  const isLtf = barMs < 3600 * 1000;
  const is4h = barMs >= 14400 * 1000;
  const minLegAtr = isLtf ? LTF_MIN_LEG_ATR : HTF_MIN_LEG_ATR;
  const bandAtr = isLtf ? LTF_BAND_ATR : HTF_BAND_ATR;
  const slMult = isLtf ? SL_ATR_LTF : SL_ATR_HTF;
  const minRisk = isLtf ? 0.004 : 0.0032;

  const { htf1, htf2 } = ketexTfs(tf);
  const h1Ms = TF_MS[htf1];
  const h2Ms = TF_MS[htf2];
  const dMs = TF_MS["1d"];

  const h1Bars = getTfBars(bars, htf1, tf === "15m" || tf === "1h" || tf === "4h" ? htfBars : undefined, htfMap);
  const h2Bars = getTfBars(bars, htf2, tf === "15m" || tf === "1h" ? htf2Bars : undefined, htfMap);
  const dBars = getTfBars(bars, "1d", undefined, htfMap);

  const h1Times = h1Bars.map((b) => b.time);
  const h1Closes = h1Bars.map((b) => b.close);
  const h1Highs = h1Bars.map((b) => b.high);
  const h1Lows = h1Bars.map((b) => b.low);
  const h1Emas = ema(h1Closes, 21);
  const h1Atrs = atr(h1Highs, h1Lows, h1Closes, 14);
  const h1Rsis = rsi(h1Closes, 14);

  const h2Times = h2Bars.map((b) => b.time);
  const h2Closes = h2Bars.map((b) => b.close);
  const h2Emas = ema(h2Closes, 21);
  const h2Ema55s = ema(h2Closes, 55);

  const dTimes = dBars.map((b) => b.time);
  const dCloses = dBars.map((b) => b.close);
  const dEma21s = ema(dCloses, 21);
  const dEma55s = ema(dCloses, 55);

  const catr = customAtr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const ema200 = ema(close, 200);

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  let openDir = 0;
  let openEntry = NaN;
  let openSl = NaN;
  let openTp1 = NaN;
  let openTp2 = NaN;
  let openTp1Hit = false;
  let lastFill = -9999;

  let pendDir = 0;
  let pendLim = NaN;
  let pendSl = NaN;
  let pendTp1 = NaN;
  let pendTp2 = NaN;
  let pendAge = 0;
  let pendBar = -1;
  let pendAtr = NaN;

  let armFtc = NaN;
  let armSl = NaN;
  let armDir = 0;
  let armAge = 0;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  function cTypAt(idx: number): number {
    const a = catr[idx]!;
    if (!Number.isFinite(a) || a <= 0) return 0;
    const rngE = Math.max(high[idx]! - low[idx]!, 1e-10);
    const ratio = rngE / a;
    return ratio < 0.8 ? 0 : ratio <= 1.2 ? 1 : ratio <= 2.5 ? 2 : 3;
  }

  function coverHighAt(i: number, eOff: number): [boolean, number, number] {
    const idx = i - eOff;
    if (idx < 0) return [false, NaN, NaN];
    const extreme = high[idx]!;
    const inner = Math.min(open[idx]!, close[idx]!);
    const a = catr[idx]!;
    let ok = false;
    if (Number.isFinite(a) && a > 0) {
      const rngE = Math.max(high[idx]! - low[idx]!, 1e-10);
      const brE = Math.abs(close[idx]! - open[idx]!) / rngE;
      const shE =
        Math.max(
          high[idx]! - Math.max(close[idx]!, open[idx]!),
          Math.min(close[idx]!, open[idx]!) - low[idx]!,
        ) / rngE;
      const ct = cTypAt(idx);
      const master = ct === 1 && close[idx]! > open[idx]! && (brE >= 0.8 || shE >= 0.8);
      const longish = ct >= 2;
      const line = master ? low[idx]! : longish ? high[idx]! - a : NaN;
      if (Number.isFinite(line)) {
        let origL = low[idx]!;
        const startK = Math.max(0, i - (eOff + LEG_LOOKBACK));
        for (let k = idx; k >= startK; k--) {
          if (low[k]! < origL) origL = low[k]!;
        }
        const rngCur = Math.max(high[i]! - low[i]!, 1e-10);
        if (
          high[idx]! - origL >= minLegAtr * a &&
          close[i]! < line &&
          close[i]! <= low[i]! + rngCur / 3.0
        ) {
          ok = true;
        }
      }
    }
    return [ok, extreme, inner];
  }

  function coverLowAt(i: number, eOff: number): [boolean, number, number] {
    const idx = i - eOff;
    if (idx < 0) return [false, NaN, NaN];
    const extreme = low[idx]!;
    const inner = Math.max(open[idx]!, close[idx]!);
    const a = catr[idx]!;
    let ok = false;
    if (Number.isFinite(a) && a > 0) {
      const rngE = Math.max(high[idx]! - low[idx]!, 1e-10);
      const brE = Math.abs(close[idx]! - open[idx]!) / rngE;
      const shE =
        Math.max(
          high[idx]! - Math.max(close[idx]!, open[idx]!),
          Math.min(close[idx]!, open[idx]!) - low[idx]!,
        ) / rngE;
      const ct = cTypAt(idx);
      const master = ct === 1 && close[idx]! < open[idx]! && (brE >= 0.8 || shE >= 0.8);
      const longish = ct >= 2;
      const line = master ? high[idx]! : longish ? low[idx]! + a : NaN;
      if (Number.isFinite(line)) {
        let origH = high[idx]!;
        const startK = Math.max(0, i - (eOff + LEG_LOOKBACK));
        for (let k = idx; k >= startK; k--) {
          if (high[k]! > origH) origH = high[k]!;
        }
        const rngCur = Math.max(high[i]! - low[i]!, 1e-10);
        if (
          origH - low[idx]! >= minLegAtr * a &&
          close[i]! > line &&
          close[i]! >= high[i]! - rngCur / 3.0
        ) {
          ok = true;
        }
      }
    }
    return [ok, extreme, inner];
  }

  function lowestLook(i: number, look: number): number {
    let mn = low[i]!;
    const start = Math.max(0, i - look);
    for (let k = i; k >= start; k--) if (low[k]! < mn) mn = low[k]!;
    return mn;
  }

  function highestLook(i: number, look: number): number {
    let mx = high[i]!;
    const start = Math.max(0, i - look);
    for (let k = i; k >= start; k--) if (high[k]! > mx) mx = high[k]!;
    return mx;
  }

  function highestCloseLook(i: number, look: number): number {
    let mx = close[i]!;
    const start = Math.max(0, i - look);
    for (let k = i; k >= start; k--) if (close[k]! > mx) mx = close[k]!;
    return mx;
  }

  function lowestCloseLook(i: number, look: number): number {
    let mn = close[i]!;
    const start = Math.max(0, i - look);
    for (let k = i; k >= start; k--) if (close[k]! < mn) mn = close[k]!;
    return mn;
  }

  function roomR(dir: number, ext: number, slDist: number): number {
    if (slDist <= 0) return 0;
    if (dir === 1) {
      let best = 1e20;
      for (const px of resPx) if (px > ext && px < best) best = px;
      return best < 1e20 ? (best - ext) / slDist : 99;
    }
    let best = -1e20;
    for (const px of supPx) if (px < ext && px > best) best = px;
    return best > -1e20 ? (ext - best) / slDist : 99;
  }

  for (let i = 0; i < n; i++) {
    const o = open[i]!;
    const h = high[i]!;
    const l = low[i]!;
    const c = close[i]!;
    const rng = Math.max(h - l, 1e-10);
    const a = catr[i]!;
    const a14 = atr14[i]!;
    const e21 = ema21[i]!;
    const e84 = ema84[i]!;
    const e200 = ema200[i]!;

    const barCloseTime = bars[i]!.time + barMs;
    const h1Idx = htfAtIndex(h1Times, barCloseTime, h1Ms);
    const h2Idx = htfAtIndex(h2Times, barCloseTime, h2Ms);
    const dIdx = htfAtIndex(dTimes, barCloseTime, dMs);

    const h1Close = h1Idx >= 0 ? h1Closes[h1Idx]! : NaN;
    const h1Ema = h1Idx >= 0 ? h1Emas[h1Idx]! : NaN;
    const h1EmaPrev = h1Idx >= 1 ? h1Emas[h1Idx - 1]! : NaN;
    const h1Atr = h1Idx >= 0 ? h1Atrs[h1Idx]! : NaN;
    const h1Rsi = h1Idx >= 0 ? h1Rsis[h1Idx]! : NaN;

    const h2Close = h2Idx >= 0 ? h2Closes[h2Idx]! : NaN;
    const h2Ema = h2Idx >= 0 ? h2Emas[h2Idx]! : NaN;
    const h2EmaPrev = h2Idx >= 1 ? h2Emas[h2Idx - 1]! : NaN;
    const h2Ema55 = h2Idx >= 0 ? h2Ema55s[h2Idx]! : NaN;

    const dClose = dIdx >= 0 ? dCloses[dIdx]! : NaN;
    const dEma21 = dIdx >= 0 ? dEma21s[dIdx]! : NaN;
    const dEma55 = dIdx >= 0 ? dEma55s[dIdx]! : NaN;

    const ready = i > 270 && Number.isFinite(a) && a > 0;

    // 4. Cover anatomy
    let newH = false;
    let newL = false;
    let highExt = NaN;
    let highIn = NaN;
    let lowExt = NaN;
    let lowIn = NaN;
    if (ready) {
      const [cH1, xH1, iH1] = coverHighAt(i, 1);
      const [cH2, xH2, iH2] = coverHighAt(i, 2);
      const [cL1, xL1, iL1] = coverLowAt(i, 1);
      const [cL2, xL2, iL2] = coverLowAt(i, 2);
      newH = cH1 || (cH2 && !cH1);
      newL = cL1 || (cL2 && !cL1);
      highExt = cH1 ? xH1 : xH2;
      highIn = cH1 ? iH1 : iH2;
      lowExt = cL1 ? xL1 : xL2;
      lowIn = cL1 ? iL1 : iL2;
      if (newH && newL) {
        if (highExt - highIn >= lowIn - lowExt) newL = false;
        else newH = false;
      }
    }

    // 5. Reversal pivots
    let isRevH = false;
    let isRevL = false;
    let prevH = NaN;
    let prevL = NaN;
    if (newH) {
      for (let idx = resPx.length - 1; idx >= 0; idx--) {
        const px = resPx[idx]!;
        const pa = resAtr[idx]!;
        const pb = resBar[idx]!;
        if (Math.abs(highExt - px) <= bandAtr * Math.max(a, pa) && i - pb >= 4) {
          const look = Math.min(300, i - pb);
          const lowMin = lowestLook(i, look);
          const closeMax = highestCloseLook(i, look);
          if (px - lowMin >= MIN_AWAY_ATR * pa && closeMax <= px + 0.2 * pa) {
            isRevH = true;
            prevH = px;
          }
          break;
        }
      }
      resPx.push(highExt);
      resAtr.push(a);
      resBar.push(i);
      if (resPx.length > 40) {
        resPx.shift();
        resAtr.shift();
        resBar.shift();
      }
    }

    if (newL) {
      for (let idx = supPx.length - 1; idx >= 0; idx--) {
        const px = supPx[idx]!;
        const pa = supAtr[idx]!;
        const pb = supBar[idx]!;
        if (Math.abs(lowExt - px) <= bandAtr * Math.max(a, pa) && i - pb >= 4) {
          const look = Math.min(300, i - pb);
          const highMax = highestLook(i, look);
          const closeMin = lowestCloseLook(i, look);
          if (highMax - px >= MIN_AWAY_ATR * pa && closeMin >= px - 0.2 * pa) {
            isRevL = true;
            prevL = px;
          }
          break;
        }
      }
      supPx.push(lowExt);
      supAtr.push(a);
      supBar.push(i);
      if (supPx.length > 40) {
        supPx.shift();
        supAtr.shift();
        supBar.shift();
      }
    }

    // 6. Track open position
    if (openDir === 1) {
      if (l <= openSl) {
        openDir = 0;
      } else {
        if (!openTp1Hit && h >= openTp1) {
          openTp1Hit = true;
          openSl = openEntry * (1 + FEE_BE_MULT);
        }
        if (h >= openTp2) openDir = 0;
      }
    } else if (openDir === -1) {
      if (h >= openSl) {
        openDir = 0;
      } else {
        if (!openTp1Hit && l <= openTp1) {
          openTp1Hit = true;
          openSl = openEntry * (1 - FEE_BE_MULT);
        }
        if (l <= openTp2) openDir = 0;
      }
    }

    // 7. Pending limit order lifecycle
    if (pendDir !== 0 && openDir === 0) {
      pendAge += 1;
      const cancelTarget = pendTp1; // splitBe = true -> cancel on TP1
      const tpBefore = pendDir === 1 ? h >= cancelTarget && l > pendLim : l <= cancelTarget && h < pendLim;
      const slBefore = pendDir === 1 ? l <= pendSl && h < pendLim : h >= pendSl && l > pendLim;
      if (tpBefore || slBefore) {
        pendDir = 0;
      } else {
        const filled = pendDir === 1 ? l <= pendLim : h >= pendLim;
        if (filled) {
          lastFill = i;
          const fillPx = pendDir === 1 ? Math.min(o, pendLim) : Math.max(o, pendLim);
          const slDist = pendDir === 1 ? fillPx - pendSl : pendSl - fillPx;
          const tp1Fill = pendDir === 1 ? fillPx + TP1_R * slDist : fillPx - TP1_R * slDist;
          const tp2Fill = pendDir === 1 ? fillPx + RR * slDist : fillPx - RR * slDist;
          const sameBarSl = (pendDir === 1 ? l <= pendSl : h >= pendSl) || slDist <= 0;
          if (slDist > 0) {
            signals.push({
              barIndex: i,
              barTime: bars[i]!.time,
              indicator: "KETEX",
              side: pendDir === 1 ? "long" : "short",
              entry: fillPx,
              sl: pendSl,
              tp: tp2Fill,
              tp1: tp1Fill,
              tp1Frac: TP1_WEIGHT,
              beOffsetR: (fillPx * FEE_BE_MULT) / Math.max(slDist, 1e-10),
              cancelOnTp: true,
              rr: RR,
              atr: Number.isFinite(pendAtr) ? pendAtr : a,
              reason: `KETEX ${pendDir === 1 ? "long" : "short"} 72% FTC limit fill (1R->BE->2R)`,
            });
          }
          if (!sameBarSl) {
            openDir = pendDir;
            openEntry = fillPx;
            openSl = pendSl;
            openTp1 = tp1Fill;
            openTp2 = tp2Fill;
            openTp1Hit = false;
          }
          pendDir = 0;
        } else if (pendAge >= LIM_WAIT_BARS) {
          pendDir = 0;
        }
      }
    }

    // 8. MTF alignment & FTC arming
    const h1L =
      !Number.isFinite(h1Ema) || !Number.isFinite(h1EmaPrev) || (h1Close >= h1Ema && h1Ema >= h1EmaPrev);
    const h1S =
      !Number.isFinite(h1Ema) || !Number.isFinite(h1EmaPrev) || (h1Close <= h1Ema && h1Ema <= h1EmaPrev);

    const useE55 = USE_HTF2_EMA55 && !is4h;
    const h2L =
      !USE_DUAL_HTF ||
      !Number.isFinite(h2Ema) ||
      !Number.isFinite(h2EmaPrev) ||
      (h2Close >= h2Ema && h2Ema >= h2EmaPrev && (!useE55 || !Number.isFinite(h2Ema55) || h2Close >= h2Ema55));
    const h2S =
      !USE_DUAL_HTF ||
      !Number.isFinite(h2Ema) ||
      !Number.isFinite(h2EmaPrev) ||
      (h2Close <= h2Ema && h2Ema <= h2EmaPrev && (!useE55 || !Number.isFinite(h2Ema55) || h2Close <= h2Ema55));

    const macroL =
      !isLtf ||
      !USE_DAILY_ON_LTF ||
      !Number.isFinite(dEma55) ||
      !Number.isFinite(dEma21) ||
      !(dClose < dEma21 && dClose < dEma55);
    const macroS =
      !isLtf ||
      !USE_DAILY_ON_LTF ||
      !Number.isFinite(dEma55) ||
      !Number.isFinite(dEma21) ||
      !(dClose > dEma21 && dClose > dEma55);

    lastBias = h1L && h2L && macroL ? "LONG" : h1S && h2S && macroS ? "SHORT" : "FLAT";

    const htfFloor = isLtf ? HTF_STOP_FLOOR * (Number.isFinite(h1Atr) ? h1Atr : a * 2.0) : 0.0;

    if (isRevH && h1S && h2S && macroS && ready) {
      const refExt = Math.max(highExt, prevH);
      const sl = refExt + Math.max(slMult * a, htfFloor);
      const ftc = Math.min(0.5 * (highExt + highIn), highExt - 0.2 * a);
      if (roomR(-1, highExt, Math.abs(ftc - sl)) >= MIN_ROOM_MULT && i - lastFill >= COOLDOWN_BARS) {
        armFtc = ftc;
        armSl = sl;
        armDir = -1;
        armAge = 0;
      }
    }

    if (isRevL && h1L && h2L && macroL && ready) {
      const refExt = Math.min(lowExt, prevL);
      const sl = refExt - Math.max(slMult * a, htfFloor);
      const ftc = Math.max(0.5 * (lowExt + lowIn), lowExt + 0.2 * a);
      if (roomR(1, lowExt, Math.abs(ftc - sl)) >= MIN_ROOM_MULT && i - lastFill >= COOLDOWN_BARS) {
        armFtc = ftc;
        armSl = sl;
        armDir = 1;
        armAge = 0;
      }
    }

    // 9. FTC rejection confirmation -> place explicit limit order
    if (Number.isFinite(armFtc) && armDir !== 0 && ready) {
      armAge += 1;
      const invalidated = armDir === 1 ? l <= armSl : h >= armSl;
      const tagged = armDir === 1 ? l <= armFtc : h >= armFtc;
      if (invalidated) {
        armFtc = NaN;
        armDir = 0;
      } else if (tagged) {
        const regL = !USE_EMA_STACK || (c >= e84 && c >= e200 && e21 >= e84);
        const regS = !USE_EMA_STACK || (c <= e84 && c <= e200 && e21 <= e84);
        const barL = c > o && (c - l) / rng >= CLOSE_LOC_MIN;
        const barS = c < o && (h - c) / rng >= CLOSE_LOC_MIN;

        const deep =
          armDir === 1
            ? (armFtc - l) / Math.max(armFtc - armSl, 1e-10)
            : (h - armFtc) / Math.max(armSl - armFtc, 1e-10);
        const depthOk = deep >= MIN_DEEP_FTC && deep <= MAX_DEEP_FTC;
        const atrRatio = a > 0 && Number.isFinite(a14) ? a14 / a : 1.0;
        const e84Dist = a > 0 && Number.isFinite(e84) ? Math.abs(c - e84) / a : 0.0;
        const volOk = atrRatio <= MAX_ATR_RATIO && e84Dist <= MAX_E84_DIST;
        const rsiOkL = !Number.isFinite(h1Rsi) || h1Rsi <= MAX_HTF1_RSI;
        const rsiOkS = !Number.isFinite(h1Rsi) || h1Rsi >= 100.0 - MAX_HTF1_RSI;

        if (
          armDir === 1 &&
          c > armFtc &&
          regL &&
          barL &&
          depthOk &&
          volOk &&
          rsiOkL &&
          openDir === 0 &&
          pendDir === 0
        ) {
          const lim = c - RETRACE_PCT * (c - armFtc);
          const slDist = lim - armSl;
          if (slDist / c >= minRisk) {
            pendDir = 1;
            pendLim = lim;
            pendSl = armSl;
            pendTp1 = lim + TP1_R * slDist;
            pendTp2 = lim + RR * slDist;
            pendAge = 0;
            pendBar = i;
            pendAtr = a;
          }
        } else if (
          armDir === -1 &&
          c < armFtc &&
          regS &&
          barS &&
          depthOk &&
          volOk &&
          rsiOkS &&
          openDir === 0 &&
          pendDir === 0
        ) {
          const lim = c + RETRACE_PCT * (armFtc - c);
          const slDist = armSl - lim;
          if (slDist / c >= minRisk) {
            pendDir = -1;
            pendLim = lim;
            pendSl = armSl;
            pendTp1 = lim - TP1_R * slDist;
            pendTp2 = lim - RR * slDist;
            pendAge = 0;
            pendBar = i;
            pendAtr = a;
          }
        }
        armFtc = NaN;
        armDir = 0;
      } else if (armAge >= FTC_WAIT) {
        armFtc = NaN;
        armDir = 0;
      }
    }
  }

  let armedSetup: ArmedSetup | null = null;
  if (pendDir !== 0 && openDir === 0 && pendBar >= 0 && n > 0) {
    const slDist = Math.abs(pendLim - pendSl);
    armedSetup = {
      indicator: "KETEX",
      side: pendDir === 1 ? "long" : "short",
      entry: pendLim,
      sl: pendSl,
      tp: pendTp2,
      tp1: pendTp1,
      tp1Frac: TP1_WEIGHT,
      beOffsetR: (pendLim * FEE_BE_MULT) / Math.max(slDist, 1e-10),
      cancelOnTp: true,
      rr: RR,
      atr: Number.isFinite(pendAtr) ? pendAtr : 0,
      armAge: pendAge,
      ftcWait: LIM_WAIT_BARS,
      armedBarIndex: pendBar,
      armedBarTime: bars[pendBar]!.time,
      reason: `KETEX ${pendDir === 1 ? "long" : "short"} 72% FTC limit (1R->BE->2R)`,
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
