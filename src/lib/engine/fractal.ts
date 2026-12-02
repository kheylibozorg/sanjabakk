import {
  adaptiveCatr,
  atr,
  ema,
  highest,
  htfAtIndex,
  lowest,
  resample,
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

const LEG_LOOKBACK = 30;
const MIN_LEG_ATR = 2.3;
const AWAY_MIN_ATR = 1.5;
const SHIBU_MIN = 0.33;
const REQUIRE_STOP_HUNT = true;
const SH_MAX_PAT_BARS = 45;
const MAX_SWEEP_ATR = 1.8;
const MIN_BOUNCE_ATR = 0.6;
const REQ_NODE_ENGULF = true;
const NEED_THIRD = true;

const ENTRY_SHIFT_ATR = 0.25;
const SL_ATR_MULT = 2.0;
const TP_R = 1.15;
const BE_AT_R = 0.6;
const BE_LOCK_R = 0.1;
const MIN_READY_PAT_BARS = 2.0;
const BLOCK_BUILDUP = true;
const MAX_NEAR_PAT_BARS = 4;
const MAX_EMA50_DIST = 3.5;
const MAX_ORDER_BARS = 800;
const MIN_STOP_PCT = 0.25;
const FEE_PCT = 0.03;
const COOLDOWN_BARS = 2;

const USE_MTF_ALIGN = true;
const REQUIRE_MACRO_MTF = true;
const STRICT_MACRO_MTF = true;

function fractalTfs(tf: Timeframe): { pat: KlineTf; str: KlineTf; mac: KlineTf; patMult: number } {
  if (tf === "5m") return { pat: "30m", str: "2h", mac: "4h", patMult: 6 };
  if (tf === "15m") return { pat: "1h", str: "4h", mac: "1d", patMult: 4 };
  if (tf === "1h") return { pat: "4h", str: "1d", mac: "3d", patMult: 4 };
  return { pat: "1d", str: "1w", mac: "1w", patMult: 4 };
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

/** 1:1 port of TREX_Fractal_Limit_Pro_v5.txt (`TREX_FRACTAL`). */
export function runFractalEngine(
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

  const cAtr = adaptiveCatr(high, low, close);
  const ema21 = ema(close, 21);
  const ema50 = ema(close, 50);
  const ema200 = ema(close, 200);

  const { pat: patTf, str: strTf, mac: macTf, patMult } = fractalTfs(tf);
  const patMs = TF_MS[patTf];
  const strMs = TF_MS[strTf];
  const macMs = TF_MS[macTf];

  // Pick closest available explicit fallback only when map lacks exact key
  const pBars = getTfBars(bars, patTf, tf === "15m" || tf === "1h" || tf === "4h" ? htfBars : undefined, htfMap);
  const sBars = getTfBars(bars, strTf, tf === "15m" || tf === "1h" || tf === "4h" ? htf2Bars : undefined, htfMap);
  const mBars = getTfBars(bars, macTf, undefined, htfMap);

  const pTimes = pBars.map((b) => b.time);
  const pOpens = pBars.map((b) => b.open);
  const pHighs = pBars.map((b) => b.high);
  const pLows = pBars.map((b) => b.low);
  const pCloses = pBars.map((b) => b.close);
  const pCatrs = adaptiveCatr(pHighs, pLows, pCloses);
  const pEma21s = ema(pCloses, 21);
  const pEma50s = ema(pCloses, 50);

  const sTimes = sBars.map((b) => b.time);
  const sCloses = sBars.map((b) => b.close);
  const sEma21s = ema(sCloses, 21);
  const sEma50s = ema(sCloses, 50);

  const mTimes = mBars.map((b) => b.time);
  const mCloses = mBars.map((b) => b.close);
  const mEma21s = ema(mCloses, 21);
  const mEma50s = ema(mCloses, 50);

  const pSwingHiArr = highest(high, LEG_LOOKBACK * patMult);
  const pSwingLoArr = lowest(low, LEG_LOOKBACK * patMult);

  const macTolUp = STRICT_MACRO_MTF ? 1.0 : 0.995;
  const macTolDn = STRICT_MACRO_MTF ? 1.0 : 1.005;
  const autoMinStopPct = MIN_STOP_PCT;

  let patSeq = 0;
  const patHighArr: number[] = [];
  const patHighSeq: number[] = [];
  const patLowArr: number[] = [];
  const patLowSeq: number[] = [];
  const pHisHi: number[] = [];
  const pHisLo: number[] = [];
  let prevPTime = NaN;

  let pendEntry = NaN;
  let pendSl = NaN;
  let pendTp = NaN;
  let pendRef = NaN;
  let pendLeg = 0;
  let pendLastNode = NaN;
  let pendPatA = NaN;
  let pendAway = 0;
  let pendMaxAw = 0;
  let pendEngulfed = false;
  let pendNearCnt = 0;
  let pendReady = false;
  let pendReadyBar = 0;
  let pendDir = 0;
  let pendStart = 0;
  let lastFill = -9999;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";
  let lastReadyArmed = false;

  function checkSweptLow(curLow: number, curA: number): boolean {
    if (!REQUIRE_STOP_HUNT) return true;
    if (!patLowArr.length || !pHisHi.length) return false;
    const hisLen = pHisHi.length;
    for (let idx = patLowArr.length - 1; idx >= 0; idx--) {
      const pPx = patLowArr[idx]!;
      const pSq = patLowSeq[idx]!;
      const ageP = (patSeq - 1) - pSq;
      const swp = pPx - curLow;
      if (swp >= 0 && swp <= MAX_SWEEP_ATR * curA && ageP >= 3 && ageP <= SH_MAX_PAT_BARS) {
        const startOff = Math.max(0, hisLen - 1 - ageP);
        let bMx = curLow;
        for (let m = startOff; m <= hisLen - 2; m++) {
          const v = pHisHi[m]!;
          if (v > bMx) bMx = v;
        }
        if (bMx - pPx >= MIN_BOUNCE_ATR * curA) return true;
      }
    }
    return false;
  }

  function checkSweptHigh(curHigh: number, curA: number): boolean {
    if (!REQUIRE_STOP_HUNT) return true;
    if (!patHighArr.length || !pHisLo.length) return false;
    const hisLen = pHisLo.length;
    for (let idx = patHighArr.length - 1; idx >= 0; idx--) {
      const pPx = patHighArr[idx]!;
      const pSq = patHighSeq[idx]!;
      const ageP = (patSeq - 1) - pSq;
      const swp = curHigh - pPx;
      if (swp >= 0 && swp <= MAX_SWEEP_ATR * curA && ageP >= 3 && ageP <= SH_MAX_PAT_BARS) {
        const startOff = Math.max(0, hisLen - 1 - ageP);
        let bMn = curHigh;
        for (let m = startOff; m <= hisLen - 2; m++) {
          const v = pHisLo[m]!;
          if (v < bMn) bMn = v;
        }
        if (pPx - bMn >= MIN_BOUNCE_ATR * curA) return true;
      }
    }
    return false;
  }

  for (let i = 0; i < n; i++) {
    const barTime = bars[i]!.time;
    const h = high[i]!;
    const l = low[i]!;
    const c = close[i]!;
    const e21 = ema21[i]!;
    const e50 = ema50[i]!;
    const e200 = ema200[i]!;

    // request.security(..., [1], lookahead_on): latest completed HTF bar whose close <= current bar open time
    const pIdx = htfAtIndex(pTimes, barTime, patMs);
    const sIdx = htfAtIndex(sTimes, barTime, strMs);
    const mIdx = htfAtIndex(mTimes, barTime, macMs);

    const pTime = pIdx >= 0 ? pTimes[pIdx]! : NaN;
    const newPatBar = Number.isFinite(pTime) && pTime !== prevPTime;
    if (Number.isFinite(pTime)) prevPTime = pTime;

    const pHigh = pIdx >= 0 ? pHighs[pIdx]! : NaN;
    const pLow = pIdx >= 0 ? pLows[pIdx]! : NaN;
    const pClose = pIdx >= 0 ? pCloses[pIdx]! : NaN;
    const pEma21 = pIdx >= 0 ? pEma21s[pIdx]! : NaN;
    const pEma21Prev3 = pIdx >= 3 ? pEma21s[pIdx - 3]! : NaN;
    const pEma50 = pIdx >= 0 ? pEma50s[pIdx]! : NaN;

    const pOpen2 = pIdx >= 1 ? pOpens[pIdx - 1]! : NaN;
    const pHigh2 = pIdx >= 1 ? pHighs[pIdx - 1]! : NaN;
    const pLow2 = pIdx >= 1 ? pLows[pIdx - 1]! : NaN;
    const pClose2 = pIdx >= 1 ? pCloses[pIdx - 1]! : NaN;
    const pCatr2 = pIdx >= 1 ? pCatrs[pIdx - 1]! : NaN;
    const pPrevLow3 = pIdx >= 2 ? pLows[pIdx - 2]! : NaN;
    const pPrevHigh3 = pIdx >= 2 ? pHighs[pIdx - 2]! : NaN;

    const sClose = sIdx >= 0 ? sCloses[sIdx]! : NaN;
    const sEma21 = sIdx >= 0 ? sEma21s[sIdx]! : NaN;
    const sEma50 = sIdx >= 0 ? sEma50s[sIdx]! : NaN;

    const mClose = mIdx >= 0 ? mCloses[mIdx]! : NaN;
    const mEma21 = mIdx >= 0 ? mEma21s[mIdx]! : NaN;
    const mEma21Prev2 = mIdx >= 2 ? mEma21s[mIdx - 2]! : NaN;
    const mEma50 = mIdx >= 0 ? mEma50s[mIdx]! : NaN;

    const patLongOk =
      Number.isFinite(pEma50) &&
      pClose > pEma50 &&
      pEma21 > pEma50 &&
      (Number.isFinite(pEma21Prev3) ? pEma21 > pEma21Prev3 : true);
    const patShortOk =
      Number.isFinite(pEma50) &&
      pClose < pEma50 &&
      pEma21 < pEma50 &&
      (Number.isFinite(pEma21Prev3) ? pEma21 < pEma21Prev3 : true);

    const strLongOk = !Number.isFinite(sEma50)
      ? !Number.isFinite(sEma21) || sClose > sEma21
      : sClose > sEma50 && sEma21 > sEma50;
    const strShortOk = !Number.isFinite(sEma50)
      ? !Number.isFinite(sEma21) || sClose < sEma21
      : sClose < sEma50 && sEma21 < sEma50;

    const macLongOk =
      !REQUIRE_MACRO_MTF ||
      !Number.isFinite(mEma21) ||
      (mClose > mEma21 &&
        (!Number.isFinite(mEma50) || mEma21 >= mEma50 * macTolUp) &&
        (!STRICT_MACRO_MTF || !Number.isFinite(mEma21Prev2) || mEma21 > mEma21Prev2));
    const macShortOk =
      !REQUIRE_MACRO_MTF ||
      !Number.isFinite(mEma21) ||
      (mClose < mEma21 &&
        (!Number.isFinite(mEma50) || mEma21 <= mEma50 * macTolDn) &&
        (!STRICT_MACRO_MTF || !Number.isFinite(mEma21Prev2) || mEma21 < mEma21Prev2));

    const chtLongOk =
      Number.isFinite(e200) && c > e200 && e50 > e200 && e21 >= e50 * macTolUp;
    const chtShortOk =
      Number.isFinite(e200) && c < e200 && e50 < e200 && e21 <= e50 * macTolDn;

    const htfLongOk = !USE_MTF_ALIGN || (patLongOk && strLongOk && macLongOk && chtLongOk);
    const htfShortOk = !USE_MTF_ALIGN || (patShortOk && strShortOk && macShortOk && chtShortOk);
    lastBias = htfLongOk ? "LONG" : htfShortOk ? "SHORT" : "FLAT";

    if (newPatBar) {
      patSeq += 1;
      pHisHi.push(pHigh);
      pHisLo.push(pLow);
      if (pHisHi.length > 120) {
        pHisHi.shift();
        pHisLo.shift();
      }
    }

    const pRng = Math.max(pHigh - pLow, 1e-10);
    const pRng2 = Math.max(pHigh2 - pLow2, 1e-10);
    const pBody2 = Math.abs(pClose2 - pOpen2);
    const pUp2 = pHigh2 - Math.max(pClose2, pOpen2);
    const pDn2 = Math.min(pClose2, pOpen2) - pLow2;

    const pIsMasterDn =
      Number.isFinite(pCatr2) &&
      pRng2 / pCatr2 >= 0.8 &&
      pRng2 / pCatr2 <= 1.2 &&
      pClose2 < pOpen2 &&
      (pBody2 / pRng2 >= 0.75 || pUp2 / pRng2 >= 0.75 || pDn2 / pRng2 >= 0.75);
    const pIsMasterUp =
      Number.isFinite(pCatr2) &&
      pRng2 / pCatr2 >= 0.8 &&
      pRng2 / pCatr2 <= 1.2 &&
      pClose2 > pOpen2 &&
      (pBody2 / pRng2 >= 0.75 || pUp2 / pRng2 >= 0.75 || pDn2 / pRng2 >= 0.75);
    const pIsLong2 = Number.isFinite(pCatr2) && pRng2 / pCatr2 >= 1.2;

    const lineBull = pIsMasterDn ? pHigh2 : pIsLong2 ? pLow2 + pCatr2 : NaN;
    const lineBear = pIsMasterUp ? pLow2 : pIsLong2 ? pHigh2 - pCatr2 : NaN;

    const pSwingHi = pSwingHiArr[i]!;
    const pSwingLo = pSwingLoArr[i]!;

    const rawBullPivot =
      newPatBar &&
      Number.isFinite(lineBull) &&
      pClose > lineBull &&
      (!NEED_THIRD || pClose >= pHigh - pRng / 3.0);
    const rawBearPivot =
      newPatBar &&
      Number.isFinite(lineBear) &&
      pClose < lineBear &&
      (!NEED_THIRD || pClose <= pLow + pRng / 3.0);

    let newPatBullPivot = false;
    let newPatBearPivot = false;
    let bullLeg = 0;
    let bearLeg = 0;

    if (rawBullPivot && Number.isFinite(pCatr2)) {
      const sweptL = checkSweptLow(pLow2, pCatr2);
      patLowArr.push(pLow2);
      patLowSeq.push(patSeq - 1);
      if (patLowArr.length > 25) {
        patLowArr.shift();
        patLowSeq.shift();
      }
      bullLeg = pSwingHi - pLow2;
      if (sweptL && bullLeg >= MIN_LEG_ATR * pCatr2) newPatBullPivot = true;
    }

    if (rawBearPivot && Number.isFinite(pCatr2)) {
      const sweptH = checkSweptHigh(pHigh2, pCatr2);
      patHighArr.push(pHigh2);
      patHighSeq.push(patSeq - 1);
      if (patHighArr.length > 25) {
        patHighArr.shift();
        patHighSeq.shift();
      }
      bearLeg = pHigh2 - pSwingLo;
      if (sweptH && bearLeg >= MIN_LEG_ATR * pCatr2) newPatBearPivot = true;
    }

    // Step A: Evaluate existing pending limit BEFORE arming new one
    if (Number.isFinite(pendEntry) && pendDir !== 0) {
      const maxLife = Math.min(MAX_ORDER_BARS, patMult * 75);
      if (i - pendStart > maxLife) {
        pendEntry = NaN;
        pendDir = 0;
      } else if (!pendReady) {
        pendMaxAw = Math.max(pendMaxAw, pendDir === 1 ? h - pendRef : pendRef - l);
        const brokenEarly = pendDir === 1 ? c < pendSl : c > pendSl;
        if (brokenEarly) {
          pendEntry = NaN;
          pendDir = 0;
        } else {
          if (
            pendMaxAw >= SHIBU_MIN * pendLeg &&
            (!REQ_NODE_ENGULF || (pendDir === 1 ? c > pendLastNode : c < pendLastNode))
          ) {
            pendEngulfed = true;
          }
          const clearedEntry =
            pendDir === 1 ? c > pendEntry + 0.25 * pendPatA : c < pendEntry - 0.25 * pendPatA;
          if (pendMaxAw >= pendAway && pendEngulfed && clearedEntry) {
            pendReady = true;
            pendReadyBar = i;
          }
        }
      } else {
        const nearEntry =
          pendDir === 1
            ? l <= pendEntry + 0.6 * pendPatA && l > pendEntry && h < pendEntry + 1.5 * pendPatA
            : h >= pendEntry - 0.6 * pendPatA && h < pendEntry && l > pendEntry - 1.5 * pendPatA;
        if (nearEntry) {
          pendNearCnt += 1;
        } else if (pendDir === 1 ? c > pendEntry + 1.8 * pendPatA : c < pendEntry - 1.8 * pendPatA) {
          pendNearCnt = 0;
        }

        const inv = pendDir === 1 ? l <= pendSl : h >= pendSl;
        const tag = pendDir === 1 ? l <= pendEntry : h >= pendEntry;
        const trendOk = pendDir === 1 ? htfLongOk : htfShortOk;
        const buildupOk = !BLOCK_BUILDUP || pendNearCnt < patMult * MAX_NEAR_PAT_BARS;
        const readyAgeOk = i - pendReadyBar >= Math.round(patMult * MIN_READY_PAT_BARS);
        const proxOk =
          MAX_EMA50_DIST <= 0 ||
          (Number.isFinite(pEma50) &&
            Math.abs(pendEntry - pEma50) / Math.max(pendPatA, 1e-10) <= MAX_EMA50_DIST);

        if (tag && !inv && trendOk && buildupOk && readyAgeOk && proxOk && i - lastFill >= COOLDOWN_BARS) {
          lastFill = i;
          signals.push({
            barIndex: i,
            barTime,
            indicator: "TREX_FRACTAL",
            side: pendDir === 1 ? "long" : "short",
            entry: pendEntry,
            sl: pendSl,
            tp: pendTp,
            rr: TP_R,
            atr: Number.isFinite(cAtr[i]) ? cAtr[i]! : pendPatA,
            beAtR: BE_AT_R,
            beOffsetR: BE_LOCK_R,
            cancelOnTp: false,
            reason: `TREX Fractal 1.15R ${pendDir === 1 ? "long" : "short"} limit fill`,
          });
          pendEntry = NaN;
          pendDir = 0;
        } else if (inv || tag) {
          pendEntry = NaN;
          pendDir = 0;
        }
      }
    }

    // Step B: Register new pattern-TF sweep pivot
    if (newPatBullPivot) {
      const e = pLow2 - ENTRY_SHIFT_ATR * pCatr2;
      const s = pLow2 - SL_ATR_MULT * pCatr2;
      const d = Math.abs(e - s);
      const sp = (d / Math.max(e, 1e-10)) * 100.0;
      const fr = FEE_PCT / Math.max(sp, 1e-6);
      if (sp >= autoMinStopPct && TP_R - fr >= 0.92) {
        pendEntry = e;
        pendSl = s;
        pendTp = e + TP_R * d;
        pendRef = pLow2;
        pendLeg = bullLeg;
        pendLastNode = Math.max(pHigh2, Number.isFinite(pPrevHigh3) ? pPrevHigh3 : pHigh2);
        pendPatA = pCatr2;
        pendAway = AWAY_MIN_ATR * pCatr2;
        pendMaxAw = 0;
        pendEngulfed = false;
        pendNearCnt = 0;
        pendReady = false;
        pendReadyBar = i;
        pendDir = 1;
        pendStart = i;
      }
    }

    if (newPatBearPivot) {
      const e = pHigh2 + ENTRY_SHIFT_ATR * pCatr2;
      const s = pHigh2 + SL_ATR_MULT * pCatr2;
      const d = Math.abs(e - s);
      const sp = (d / Math.max(e, 1e-10)) * 100.0;
      const fr = FEE_PCT / Math.max(sp, 1e-6);
      if (sp >= autoMinStopPct && TP_R - fr >= 0.92) {
        pendEntry = e;
        pendSl = s;
        pendTp = e - TP_R * d;
        pendRef = pHigh2;
        pendLeg = bearLeg;
        pendLastNode = Math.min(pLow2, Number.isFinite(pPrevLow3) ? pPrevLow3 : pLow2);
        pendPatA = pCatr2;
        pendAway = AWAY_MIN_ATR * pCatr2;
        pendMaxAw = 0;
        pendEngulfed = false;
        pendNearCnt = 0;
        pendReady = false;
        pendReadyBar = i;
        pendDir = -1;
        pendStart = i;
      }
    }

    // Track whether ready-to-fill state is armed on final bar
    if (i === n - 1) {
      if (Number.isFinite(pendEntry) && pendDir !== 0 && pendReady) {
        const trendOk = pendDir === 1 ? htfLongOk : htfShortOk;
        const buildupOk = !BLOCK_BUILDUP || pendNearCnt < patMult * MAX_NEAR_PAT_BARS;
        const readyAgeOk = i - pendReadyBar >= Math.round(patMult * MIN_READY_PAT_BARS);
        const proxOk =
          MAX_EMA50_DIST <= 0 ||
          (Number.isFinite(pEma50) &&
            Math.abs(pendEntry - pEma50) / Math.max(pendPatA, 1e-10) <= MAX_EMA50_DIST);
        lastReadyArmed = trendOk && buildupOk && readyAgeOk && proxOk && i - lastFill >= COOLDOWN_BARS;
      } else {
        lastReadyArmed = false;
      }
    }
  }

  let armedSetup: ArmedSetup | null = null;
  if (lastReadyArmed && Number.isFinite(pendEntry) && pendDir !== 0 && n > 0) {
    const lastIdx = n - 1;
    const maxLife = Math.min(MAX_ORDER_BARS, patMult * 75);
    const remLife = Math.max(1, maxLife - (lastIdx - pendStart));
    armedSetup = {
      indicator: "TREX_FRACTAL",
      side: pendDir === 1 ? "long" : "short",
      entry: pendEntry,
      sl: pendSl,
      tp: pendTp,
      rr: TP_R,
      atr: Number.isFinite(cAtr[lastIdx]) ? cAtr[lastIdx]! : pendPatA,
      armAge: Math.max(0, lastIdx - pendReadyBar),
      ftcWait: remLife,
      armedBarIndex: lastIdx,
      armedBarTime: bars[lastIdx]!.time,
      beAtR: BE_AT_R,
      beOffsetR: BE_LOCK_R,
      cancelOnTp: false,
      reason: `TREX Fractal 1.15R ${pendDir === 1 ? "long" : "short"} armed limit`,
    };
  }

  const last = n - 1;
  return {
    signals,
    lastAtr: last >= 0 && Number.isFinite(cAtr[last]) ? cAtr[last]! : 0,
    lastClose: last >= 0 ? close[last]! : 0,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
  };
}
