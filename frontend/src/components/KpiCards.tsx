import { Activity, Coins, Cpu, Sparkles } from "lucide-react";
import { calcDeltaPct, formatCost, formatPct, formatTokens } from "../lib/format";
import type { CurrencyCode, KpiStats } from "../lib/types";

interface KpiCardsProps {
  kpis: KpiStats;
  prevKpis: KpiStats;
  currency: CurrencyCode;
  usdToCny: number;
  hasComparison: boolean;
}

function DeltaPill({
  delta,
  invertGood = false,
}: {
  delta: number | null;
  invertGood?: boolean;
}) {
  if (delta === null) return null;
  const rounded = Math.abs(delta).toFixed(1);
  if (Math.abs(delta) < 0.05) {
    return (
      <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
        0.0%
      </span>
    );
  }
  const up = delta > 0;
  const good = invertGood ? !up : up;
  return (
    <span
      className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
        good
          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "bg-rose-500/10 text-rose-600 dark:text-rose-400"
      }`}
    >
      {up ? "↑" : "↓"} {rounded}%
    </span>
  );
}

export function KpiCards({
  kpis,
  prevKpis,
  currency,
  usdToCny,
  hasComparison,
}: KpiCardsProps) {
  const costDelta = hasComparison ? calcDeltaPct(kpis.cost_usd, prevKpis.cost_usd) : null;
  const tokDelta = hasComparison ? calcDeltaPct(kpis.total_tokens, prevKpis.total_tokens) : null;
  const callsDelta = hasComparison ? calcDeltaPct(kpis.calls, prevKpis.calls) : null;
  const hitRateDiff =
    hasComparison && prevKpis.input_other + prevKpis.input_cached > 0
      ? kpis.cache_hit_rate - prevKpis.cache_hit_rate
      : null;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {/* Total Cost */}
      <div className="card-surface p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text-muted)]">周期总花费</span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
            <Coins className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {formatCost(kpis.cost_usd, currency, usdToCny)}
          </span>
          <DeltaPill delta={costDelta} invertGood />
        </div>
        <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
          <span>单次均价 {formatCost(kpis.avg_cost_usd, currency, usdToCny)}</span>
          {kpis.unpriced_calls > 0 && (
            <span className="text-amber-600 dark:text-amber-400">
              {kpis.unpriced_calls} 次未定价
            </span>
          )}
        </div>
      </div>

      {/* Total Tokens */}
      <div className="card-surface p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text-muted)]">Token 总消耗</span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/10 text-violet-600 dark:text-violet-400">
            <Cpu className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {formatTokens(kpis.total_tokens)}
          </span>
          <DeltaPill delta={tokDelta} invertGood />
        </div>
        <div className="mt-2 flex items-center gap-3 text-[11px] text-[var(--text-muted)] tabular-nums">
          <span>输入 {formatTokens(kpis.input_other + kpis.input_cached)}</span>
          <span className="text-[var(--border-strong)]">·</span>
          <span>输出 {formatTokens(kpis.output_total)}</span>
        </div>
      </div>

      {/* Total Cache Hit Rate & Savings */}
      <div className="card-surface p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text-muted)]">总缓存命中率</span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {formatPct(kpis.cache_hit_rate)}
          </span>
          {hitRateDiff !== null && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
                hitRateDiff >= 0
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "bg-rose-500/10 text-rose-600 dark:text-rose-400"
              }`}
            >
              {hitRateDiff >= 0 ? "↑" : "↓"} {Math.abs(hitRateDiff).toFixed(1)}%
            </span>
          )}
        </div>
        <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums">
          <span className="font-medium text-emerald-600 dark:text-emerald-400">
            节省 {formatCost(kpis.cache_savings_usd, currency, usdToCny)}
          </span>
          <span className="text-[var(--text-muted)]">
            {formatTokens(kpis.input_cached)} / {formatTokens(kpis.input_other + kpis.input_cached)}
          </span>
        </div>
      </div>

      {/* Calls */}
      <div className="card-surface p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text-muted)]">
            {(kpis.background_calls ?? 0) > 0 ? "API 调用次数" : "对话调用次数"}
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <Activity className="h-4 w-4" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {kpis.calls.toLocaleString("en-US")}
          </span>
          <DeltaPill delta={callsDelta} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
          {(() => {
            const parts: string[] = [];
            if ((kpis.tool_calls ?? 0) > 0) parts.push(`含 ${kpis.tool_calls} 次工具轮次`);
            if ((kpis.background_calls ?? 0) > 0) parts.push(`${kpis.background_calls} 次后台`);
            if (parts.length > 0) {
              if (kpis.output_reasoning > 0) {
                parts.push(`思考 ${formatTokens(kpis.output_reasoning)}`);
              }
              return parts.map((p, idx) => (
                <span key={p} className="inline-flex items-center gap-1.5">
                  {idx > 0 && <span className="text-[var(--border-strong)]">·</span>}
                  <span>{p}</span>
                </span>
              ));
            }
            return (
              <span>
                {kpis.output_reasoning > 0
                  ? `含深度思考 ${formatTokens(kpis.output_reasoning)} tokens`
                  : "仅统计真实对话链路调用"}
              </span>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
