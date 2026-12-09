import { AlertTriangle, ArrowUpRight, Puzzle } from "lucide-react";
import { BreakdownChart } from "../components/BreakdownChart";
import { KpiCards } from "../components/KpiCards";
import { TrendChart } from "../components/TrendChart";
import { formatCost, formatPct, formatTokens } from "../lib/format";
import type { CurrencyCode, SummaryResponse } from "../lib/types";

interface OverviewViewProps {
  data: SummaryResponse | null;
  currency: CurrencyCode;
  usdToCny: number;
  onDrillModel: (model: string) => void;
  onDrillSession: (umo: string) => void;
  onDrillPlugin: (pluginName: string) => void;
}

export function OverviewView({
  data,
  currency,
  usdToCny,
  onDrillModel,
  onDrillSession,
  onDrillPlugin,
}: OverviewViewProps) {
  if (!data) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="card-surface h-28 animate-pulse p-4" />
        ))}
      </div>
    );
  }

  const hasComparison = data.range !== "all";
  const pluginInjectedList = data.global_breakdown.plugin_injected_by_plugin ?? [];
  const hasBgInLeaderboard = pluginInjectedList.some((p) => (p.background_calls ?? 0) > 0);
  const maxPluginMetric = Math.max(
    1e-9,
    ...pluginInjectedList.map((item) =>
      item.cost_usd !== null && item.cost_usd > 0 ? item.cost_usd : item.tokens || 0,
    ),
  );

  return (
    <div className="space-y-5">
      <KpiCards
        kpis={data.kpis}
        prevKpis={data.prev_kpis}
        currency={currency}
        usdToCny={usdToCny}
        hasComparison={hasComparison}
      />

      {/* Charts row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <TrendChart trend={data.trend} currency={currency} usdToCny={usdToCny} />
        </div>
        <div className="lg:col-span-4">
          <BreakdownChart
            attributedCalls={data.global_breakdown.attributed_calls}
            totalCalls={data.global_breakdown.total_calls}
            dimensions={data.global_breakdown.dimensions}
            currency={currency}
            usdToCny={usdToCny}
          />
        </div>
      </div>

      {/* Leaderboards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Models leaderboard */}
        <div className="card-surface p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">模型花费排行</h3>
              <p className="text-xs text-[var(--text-muted)]">点击模型行可直接下钻至对话明细</p>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {data.models.length} 个模型
            </span>
          </div>

          {data.models.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">暂无模型调用</div>
          ) : (
            <div className="space-y-2">
              {data.models.map((m) => (
                <button
                  key={m.model}
                  type="button"
                  onClick={() => onDrillModel(m.model)}
                  className="group w-full rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate font-mono font-medium text-[var(--text-primary)]">
                        {m.model}
                      </span>
                      {!m.priced && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="h-3 w-3" />
                          未定价
                        </span>
                      )}
                      <ArrowUpRight className="h-3.5 w-3.5 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    <div className="shrink-0 tabular-nums text-right">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatCost(m.cost_usd, currency, usdToCny)}
                      </span>
                      <span className="ml-2 text-[var(--text-muted)]">
                        {formatPct(m.share_pct)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-blue-500"
                        style={{ width: `${Math.min(100, Math.max(m.share_pct, 2))}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {m.calls} 次 · {formatTokens(m.total_tokens)} · 命中{" "}
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {formatPct(m.cache_hit_rate)}
                      </span>
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Sessions leaderboard */}
        <div className="card-surface p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">会话消费排行</h3>
              <p className="text-xs text-[var(--text-muted)]">点击会话可筛选查看具体每轮注入与花费</p>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              Top {data.sessions.length}
            </span>
          </div>

          {data.sessions.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">暂无会话记录</div>
          ) : (
            <div className="space-y-2">
              {data.sessions.map((s) => (
                <button
                  key={s.umo}
                  type="button"
                  onClick={() => onDrillSession(s.umo)}
                  className="group w-full rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {s.label}
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    <div className="shrink-0 tabular-nums text-right">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatCost(s.cost_usd, currency, usdToCny)}
                      </span>
                      <span className="ml-2 text-[var(--text-muted)]">
                        {formatPct(s.share_pct)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-violet-500"
                        style={{ width: `${Math.min(100, Math.max(s.share_pct, 2))}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {s.calls} 次 · 插件注入 {formatTokens(s.plugin_injected_tokens)}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Plugin Injection Leaderboard */}
      <div className="card-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/10 text-violet-600 dark:text-violet-400">
              <Puzzle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {hasBgInLeaderboard ? "插件花费 Top 榜" : "插件注入花费 Top 榜"}
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                {hasBgInLeaderboard
                  ? "点击任意插件查看它在对话注入与后台调用中的细分"
                  : "点击任意插件查看它在全部对话中的每次注入细分"}
              </p>
            </div>
          </div>
          <span className="text-xs text-[var(--text-muted)] tabular-nums">
            {pluginInjectedList.length} 个插件
          </span>
        </div>

        {pluginInjectedList.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            暂无插件注入归因记录（当其他插件向模型上下文注入系统提示、记忆或动态工具时将自动展示）
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {pluginInjectedList.map((plug, idx) => {
              const metric =
                plug.cost_usd !== null && plug.cost_usd > 0 ? plug.cost_usd : plug.tokens || 0;
              const barPct = Math.min(100, Math.max((metric / maxPluginMetric) * 100, 3));
              const channels = [
                { label: "Extra", val: plug.channels?.extra ?? 0 },
                { label: "System", val: plug.channels?.system ?? 0 },
                { label: "Prompt", val: plug.channels?.prompt ?? 0 },
                { label: "工具", val: plug.channels?.tools ?? 0 },
                { label: "历史", val: plug.channels?.history ?? 0 },
              ].filter((c) => c.val > 0);
              const bgCalls = plug.background_calls ?? 0;
              const bgTokens = plug.background_tokens ?? 0;
              return (
                <button
                  key={`${plug.name}-${idx}`}
                  type="button"
                  onClick={() => onDrillPlugin(plug.name)}
                  className="group w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2.5 text-left transition-colors hover:border-violet-500/40 hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-violet-500/15 font-mono text-[10px] font-semibold text-violet-600 dark:text-violet-400">
                          {idx + 1}
                        </span>
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {plug.display_name || plug.name}
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
                      </div>
                    </div>
                    <div className="shrink-0 tabular-nums text-right">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {formatCost(plug.cost_usd, currency, usdToCny)}
                      </span>
                      <span className="ml-1.5 text-[var(--text-muted)]">
                        {formatPct(plug.pct)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-violet-500"
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {formatTokens(plug.tokens)} tok
                    </span>
                  </div>
                  {(channels.length > 0 || bgCalls > 0) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {channels.map((c) => (
                        <span
                          key={c.label}
                          className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] tabular-nums border border-[var(--border-hairline)]"
                        >
                          {c.label} {formatTokens(c.val)}
                        </span>
                      ))}
                      {bgCalls > 0 && (
                        <span className="rounded border border-purple-500/20 bg-purple-500/10 px-1.5 py-0.5 text-[10px] text-purple-700 dark:text-purple-300 tabular-nums">
                          后台直调 {bgCalls}次 · {formatTokens(bgTokens)}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
