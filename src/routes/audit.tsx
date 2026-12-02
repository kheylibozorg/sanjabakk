import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { DeskShell } from "@/components/desk/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/lib/locale";
import { probeBtc } from "@/lib/server/functions";
import { fmtBarOpen, fmtPx } from "@/lib/utils";
import { indicatorLabel } from "@/lib/engine/types";

export const Route = createFileRoute("/audit")({
  component: Page,
});

type Tone = "ok" | "no" | "note";

function Card({
  n,
  title,
  tone,
  toneLabel,
  children,
}: {
  n: string;
  title: string;
  tone: Tone;
  toneLabel: string;
  children: ReactNode;
}) {
  return (
    <article className="rounded-lg border border-border bg-surface p-5 shadow-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-subtle">{n}</span>
        <h2 className="font-display text-xl tracking-tight">{title}</h2>
        <Badge tone={tone === "ok" ? "long" : tone === "no" ? "short" : "warn"}>{toneLabel}</Badge>
      </div>
      <div className="mt-3 grid gap-3 text-sm leading-relaxed text-muted">{children}</div>
    </article>
  );
}

type Probe = Awaited<ReturnType<typeof probeBtc>>;

function ProbePanel({ fa }: { fa: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [data, setData] = useState<Probe | null>(null);

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      setData(await probeBtc());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "probe failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={run} disabled={busy}>
          {busy ? (fa ? "در حال اجرای موتور…" : "Running engines…") : fa ? "پروب زنده BTC 15m" : "Live BTC 15m probe"}
        </Button>
        {data ? (
          <span className="font-mono text-xs text-subtle" dir="ltr">
            {data.symbol} · {data.bars} bars · last {fmtBarOpen(data.lastBar)}
          </span>
        ) : null}
      </div>
      {err ? <p className="text-short">{err}</p> : null}
      {data ? (
        <div className="overflow-x-auto rounded-sm border border-border">
          <table className="w-full min-w-[520px] text-left text-sm" dir="ltr">
            <thead className="bg-bg-elev text-xs uppercase tracking-wide text-subtle">
              <tr>
                <th className="px-3 py-2 font-medium">Engine</th>
                <th className="px-3 py-2 font-medium">Fills</th>
                <th className="px-3 py-2 font-medium">Bias</th>
                <th className="px-3 py-2 font-medium">Armed</th>
                <th className="px-3 py-2 font-medium">Last fill</th>
              </tr>
            </thead>
            <tbody>
              {data.engines.map((e) => {
                const last = e.last[e.last.length - 1];
                return (
                  <tr key={e.name} className="border-t border-border">
                    <td className="px-3 py-2 text-fg">{indicatorLabel(e.name)}</td>
                    <td className="px-3 py-2 font-mono tabular">{e.count}</td>
                    <td className="px-3 py-2">{e.lastBias}</td>
                    <td className="px-3 py-2">{e.armed ?? "—"}</td>
                    <td className="px-3 py-2 text-xs">
                      {last
                        ? `${last.side} @ ${fmtPx(last.entry)} · ${fmtBarOpen(last.barTime)}`
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          {fa
            ? "کندل‌های بسته‌شدهٔ بیت‌کوین از بایننس/استر می‌آید و هر ۶ موتور جدید روی همان سری (به‌همراه تایم‌فریم‌های بازنمونه‌گیری‌شده) اجرا می‌شود. اگر جدول پر شود، موتور عملیاتی است."
            : "Closed BTC perps candles from Binance/Aster (with resampled HTFs), then all six updated engines on the same series. A filled table means the engines are operational."}
        </p>
      )}
    </div>
  );
}

function Page() {
  const { locale } = useLocale();
  const fa = locale === "fa";

  return (
    <DeskShell>
      <h1 className="font-display text-3xl tracking-tight">{fa ? "ممیزی ربات" : "Bot audit"}</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {fa
          ? "مقایسهٔ خط‌به‌خط شش موتور جدید با قوانین PineScript هر موتور و نحوهٔ اجرای لیمیت ربات."
          : "Line-by-line summary of the six updated PineScript engines and the bot's strict limit-only execution."}
      </p>

      <div className="mt-6 grid gap-4">
        <Card
          n="01"
          title={fa ? "قوانین اجرایی ربات" : "Execution contract"}
          tone="ok"
          toneLabel={fa ? "لیمیت بومی بدون قانون اضافه" : "Native limit · zero overrides"}
        >
          <p>
            {fa
              ? "همهٔ ۶ موتور فقط با سفارش لیمیت بومی خودشان وارد می‌شوند. ربات هیچ کف استاپ/تارگت، محدودیت TTL مصنوعی یا پیش‌لیمیت مصنوعی اضافه نمی‌کند."
              : "All 6 engines enter exclusively via their own native limit prices. The bot never injects extra SL/TP floors, artificial TTL caps, or synthetic overrides."}
          </p>
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "هر تیک همهٔ کندل‌های ۵دقیقهٔ بسته‌شدهٔ بعد از ورود را به‌ترتیب زمانی می‌پیماید تا TP1، انتقال BE، SL و TP2 دقیقاً به ترتیب رخداد واقعی ثبت شوند."
                : "Each tick walks every closed 5m bar chronologically from entry so TP1 partial closes, BE moves, SL, and TP2 exits execute in exact historical order."}
            </li>
            <li>
              {fa
                ? "پر شدن لیمیت، ابطال روی TP/TP1 (فقط برای APEX 1.5R، APEX 2R و KETEX)، گارد Front-Run ۱.۲R (APEX2 5m)، ابطال پویای فرکتال/باکس (TREX Fractal و Range 2) و بازنمونه‌گیری تایم‌فریم‌های غیربومی (20m/30m/80m/2h/3d/4d) دقیقاً طبق فایل هر موتور انجام می‌شود."
                : "Limit fills, cancel-on-TP/TP1 (APEX 1.5R, APEX 2R, KETEX TP1), APEX2 5m 1.2R front-run invalidation, live invalidation (TREX Fractal / Range 2), and resampled MTFs (20m/30m/80m/2h/3d/4d) match each engine's spec."}
            </li>
            <li>
              {fa
                ? "اگر SL و TP در یک کندل هر دو بخورند، قرارداد استاندارد لاب استاپ برنده است."
                : "If SL and TP both trade inside the same 5m bar, the stop wins conservatively."}
            </li>
          </ul>
        </Card>

        <Card
          n="02"
          title={fa ? "مشخصات شش موتور جدید" : "Six updated engine specs"}
          tone="ok"
          toneLabel={fa ? "پورت وفادار ۱:۱" : "Strict 1:1 port"}
        >
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "APEX 1R / 1.5R / 2R: ورود لیمیت FTC از تست دوم پیوت. 1R دارای ۱.۱R روی 5m/15m/1h و ۱.۰R شورت روی 4h. 1.5R هر دو سمت با لغو روی TP. 2R دارای گارد Front-Run ۱.۲R در 5m شورت و فیلترهای بومی تایم‌فریم‌ها."
                : "APEX 1R / 1.5R / 2R: FTC limit entries from second-test pivots. 1R runs 1.1R on 5m/15m/1h and 1.0R short-only on 4h. 1.5R runs both sides with cancel-on-TP. 2R enforces 5m 1.2R front-run invalidation and native TF direction gates."}
            </li>
            <li>
              {fa
                ? "TREX Fractal (1.15R): تشخیص سوئیپ شکار استاپ در تایم الگوی MTF (30m/2h/4h برای ۵م، 1h/4h/1d برای ۱۵م، 4h/1d/3d برای ۱س، 1d/1w برای ۴س) با cATR تطبیقی، ورود 0.25 و استاپ 2.0 cATR، تارگت ۱.۱۵R و انتقال BE در ۰.۶۰R به +۰.۱۰R."
                : "TREX Fractal (1.15R): MTF stop-hunt sweep detection (30m/2h/4h on 5m, 1h/4h/1d on 15m, 4h/1d/3d on 1h, 1d/1w on 4h) with adaptive cATR, 0.25 entry / 2.0 SL cATR, 1.15R TP, and BE move @ +0.60R to +0.10R."}
            </li>
            <li>
              {fa
                ? "KETEX MTF (1R->BE->2R): فیلتر سه‌لایهٔ MTF (20m/80m/1d برای ۵م، 1h/4h/1d برای ۱۵م، 4h/1d برای ۱س، 1d/4d برای ۴س)، ورود پولبک ۷۲٪ FTC بعد از تأیید کلوز، اعتبار ۱۱ کندل، ابطال در صورت رسیدن به TP1 پیش از پر شدن، خروج ۵۰٪ در ۱.۰R + انتقال استاپ به +۰.۰۸٪ و TP2 روی ۲.۰R."
                : "KETEX MTF (1R->BE->2R): 3-layer MTF filter (20m/80m/1d on 5m, 1h/4h/1d on 15m, 4h/1d on 1h, 1d/4d on 4h), 72% FTC limit after rejection close, 11-bar TTL, cancel if TP1 hits before fill, 50% partial close @ 1.0R + BE (+0.08%) -> 2.0R."}
            </li>
            <li>
              {fa
                ? "Range 2 (1.75R): باکس فشرده ADX/CHOP/Squeeze با پیوت Strict (minAge=2، oppPivFrac=0.40)، لیمیت سوئیپ ۰.۳۶ cATR در تست دوم لبه باکس، استاپ ۰.۷۵ cATR، تارگت ۱.۷۵R و اعتبار ۱۴ کندل."
                : "Range 2 (1.75R): ADX/CHOP/Squeeze locked compression box with Strict pivots, Touch #2 0.36 cATR sweep limit, 0.75 cATR stop, 1.75R TP, and 14-bar TTL."}
            </li>
          </ul>
        </Card>

        <Card
          n="03"
          title={fa ? "عملیاتی هست؟" : "Is it operational?"}
          tone="ok"
          toneLabel={fa ? "کاغذی بله — زنده با کلید" : "Paper yes — live with keys"}
        >
          <p>
            {fa
              ? "بله. اسکنر روی کلوز بار، صف هوشمند لیمیت، ژورنال، آنالیز فیل‌ها، مسیر ۵دقیقه (TP1/BE/Time-Stop)، و کرون به /api/tick یک حلقه کامل است. کاغذی بدون کلید با داده زنده پرپ کار می‌کند. زنده روی Hyperliquid / Lighter / Aster / OURBIT سفارش لیمیت و محافظ می‌فرستد."
              : "Yes. Closed-bar scanner, smart limit queue, journal, fill analysis, 5m exit management (TP1/BE/Time-Stop), and cron hitting /api/tick are a complete loop. Paper needs no keys and uses live perp data. Live submits limit + protective orders on Hyperliquid / Lighter / Aster / OURBIT."}
          </p>
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "از دکمهٔ پایین برای پروب BTC 15m استفاده کن — اگر جدول پر شود، هر ۶ موتور جدید روی داده واقعی اجرا شده‌اند."
                : "Use the BTC 15m probe below — a filled table means all 6 updated engines ran on live candles."}
            </li>
            <li>
              {fa ? (
                <>
                  پین اپراتور را از{" "}
                  <Link to="/venues" className="text-long underline-offset-2 hover:underline">
                    صرافی‌ها
                  </Link>{" "}
                  بگذار، وگرنه لینک میز همه تنظیمات را باز می‌گذارد.
                </>
              ) : (
                <>
                  Set the operator PIN on{" "}
                  <Link to="/venues" className="text-long underline-offset-2 hover:underline">
                    Venues
                  </Link>{" "}
                  or the desk URL can change settings.
                </>
              )}
            </li>
          </ul>
          <ProbePanel fa={fa} />
        </Card>

        <Card
          n="04"
          title={fa ? "TP، BE و ابطال بومی" : "TP, BE & Native Rules"}
          tone="ok"
          toneLabel={fa ? "بومی هر موتور" : "Per-engine native"}
        >
          <pre className="overflow-x-auto rounded-sm bg-bg-elev p-3 font-mono text-xs text-fg" dir="ltr">
            {`APEX 1R / 1.5R / 2R    1.0–1.1R / 1.5R / 2.0R · no BE · APEX2 5m 1.2R front-run
TREX_FRACTAL            1.15R · BE @ +0.60R -> +0.10R · MTF adaptive cATR
KETEX                   TP1 +1.0R (50% -> BE +0.08%) · TP2 2.0R · cancel on TP1 · TTL 11b
RANGE2                  1.75R · no BE · Strict box Touch #2 0.36 cATR sweep · TTL 14b
same-bar SL+TP → SL`}
          </pre>
        </Card>
      </div>
    </DeskShell>
  );
}
