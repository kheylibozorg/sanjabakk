export type Timeframe = "5m" | "15m" | "1h" | "4h";
export type KlineTf =
  | Timeframe
  | "20m"
  | "30m"
  | "80m"
  | "2h"
  | "1d"
  | "3d"
  | "4d"
  | "1w";
export type Side = "long" | "short";
export type ApexName = "APEX1" | "APEX15" | "APEX2";
export type FractalName = "TREX_FRACTAL";
export type KetexName = "KETEX";
export type RangeName = "RANGE2";
export type IndicatorName = ApexName | FractalName | KetexName | RangeName;
export type VenueId = "paper" | "hyperliquid" | "lighter" | "aster" | "ourbit";
export type TradeMode = "paper" | "live";
export type SidesFilter = "Both" | "Long" | "Short";

export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type HtfMap = Partial<Record<KlineTf, Bar[]>>;

export const INDICATOR_LABEL: Record<IndicatorName, string> = {
  APEX1: "1R",
  APEX15: "1.5R",
  APEX2: "2R",
  TREX_FRACTAL: "Fractal 1.15R",
  KETEX: "KETEX",
  RANGE2: "Range 2",
};

export function indicatorLabel(name: string): string {
  if (name === "APEX1") return "1R";
  if (name === "APEX15") return "1.5R";
  if (name === "APEX2") return "2R";
  if (name === "TREX_FRACTAL") return "Fractal 1.15R";
  if (name === "KETEX") return "KETEX";
  if (name === "RANGE2") return "Range 2";
  return name;
}

export function isApexName(name: string): name is ApexName {
  return name === "APEX1" || name === "APEX15" || name === "APEX2";
}

export function isFractalName(name: string): name is FractalName {
  return name === "TREX_FRACTAL";
}

export function isKetexName(name: string): name is KetexName {
  return name === "KETEX";
}

export function isRangeName(name: string): name is RangeName {
  return name === "RANGE2";
}

export type NativeExitRules = {
  /** Scaled exit TP1 price (e.g. KETEX +1.0R). */
  tp1?: number;
  /** Fraction of qty closed at TP1 (e.g. KETEX 0.50). Remaining qty moves SL to BE. */
  tp1Frac?: number;
  /** R multiple trigger to move stop to entry + beOffsetR * risk (e.g. TREX_FRACTAL 0.60R). */
  beAtR?: number;
  /** Offset in R for BE stop placement (e.g. TREX_FRACTAL +0.10R, KETEX +0.08% fee buffer). */
  beOffsetR?: number;
  /** Max bars held after fill before time-stop exit. */
  maxHoldBars?: number;
  /** Cancel resting limit if TP (or TP1 when splitBe) is reached before fill. */
  cancelOnTp?: boolean;
  /** APEX2 5m front-run invalidation R multiple (1.2R). */
  frontRunR?: number;
  /** Gap-open guard: if bar opens past limit and tags backwards, cancel rather than fill. */
  openGapGuard?: boolean;
  /** Stateless 1-bar cancel/replace behavior. */
  replaceEveryBar?: boolean;
};

export type Signal = NativeExitRules & {
  barIndex: number;
  barTime: number;
  indicator: IndicatorName;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  atr: number;
  reason: string;
};

export type ArmedSetup = NativeExitRules & {
  indicator: IndicatorName;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  atr: number;
  armAge: number;
  ftcWait: number;
  armedBarIndex: number;
  armedBarTime: number;
  reason: string;
};

export type EngineResult = {
  signals: Signal[];
  lastAtr: number;
  lastClose: number;
  lastBias: "LONG" | "SHORT" | "FLAT";
  armed: "LONG" | "SHORT" | null;
  armedSetup?: ArmedSetup | null;
  armedSetups?: ArmedSetup[];
};

export const FEE_BPS = 4;
/** Longest custom ATR length is 264. Signals before this bar are noise. */
export const WARMUP = 266;

export const TF_MS: Record<KlineTf, number> = {
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "20m": 20 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "80m": 80 * 60 * 1000,
  "2h": 2 * 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
  "3d": 3 * 24 * 60 * 60 * 1000,
  "4d": 4 * 24 * 60 * 60 * 1000,
  "1w": 7 * 24 * 60 * 60 * 1000,
};

/** @deprecated alias — same map as TF_MS */
export const HTF_MS = TF_MS;

/** Pine htfOf() — 4x */
export const HTF_OF: Record<Timeframe, KlineTf> = {
  "5m": "15m",
  "15m": "1h",
  "1h": "4h",
  "4h": "1d",
};

/** Pine htf2Of() — 16x */
export const HTF2_OF: Record<Timeframe, KlineTf> = {
  "5m": "1h",
  "15m": "4h",
  "1h": "1d",
  "4h": "1w",
};

export const APEX_INDICATORS: ApexName[] = ["APEX1", "APEX15", "APEX2"];
export const FRACTAL_INDICATORS: FractalName[] = ["TREX_FRACTAL"];
export const KETEX_INDICATORS: KetexName[] = ["KETEX"];
export const RANGE_INDICATORS: RangeName[] = ["RANGE2"];

export const SCAN_RULE: Record<Timeframe, IndicatorName[]> = {
  "5m": ["APEX2", "APEX15", "APEX1", "TREX_FRACTAL", "KETEX", "RANGE2"],
  "15m": ["APEX2", "APEX15", "APEX1", "TREX_FRACTAL", "KETEX", "RANGE2"],
  "1h": ["APEX2", "APEX15", "APEX1", "TREX_FRACTAL", "KETEX", "RANGE2"],
  "4h": ["APEX2", "APEX15", "APEX1", "TREX_FRACTAL", "KETEX", "RANGE2"],
};

export const ALL_INDICATORS: IndicatorName[] = [
  "APEX1",
  "APEX15",
  "APEX2",
  "TREX_FRACTAL",
  "KETEX",
  "RANGE2",
];
