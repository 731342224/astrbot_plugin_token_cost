import { ChevronDown, ChevronRight, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  formatCost,
  formatDateTime,
  formatExactTokens,
  formatPct,
} from "../lib/format";
import {
  BREAKDOWN_META,
  PLUGIN_SUB_META,
  type CurrencyCode,
  type TurnRecordDetail,
} from "../lib/types";

interface DetailDrawerProps {
  detail: TurnRecordDetail | null;
  loading: boolean;
  onClose: () => void;
  currency: CurrencyCode;
  usdToCny: number;
}

const WEEKDAY_NAMES: Record<number, string> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

function formatWeekdays(weekdays?: number[]): string {
  if (!weekdays || weekdays.length === 0 || weekdays.length === 7) return "";
  const sorted = [...weekdays].sort((a, b) => a - b);
  if (sorted.join(",") === "1,2,3,4,5") return "工作日 · ";
  if (sorted.join(",") === "6,7") return "周末 · ";
  return `${sorted.map((d) => WEEKDAY_NAMES[d] ?? String(d)).join("、")} · `;
}

export function DetailDrawer({
  detail,
  loading,
  onClose,
  currency,
  usdToCny,
}: DetailDrawerProps) {
  const [pluginExpanded, setPluginExpanded] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!detail && !loading) return null;

  const inputDims = BREAKDOWN_META.filter((m) => m.group === "input");
  const outputDims = BREAKDOWN_META.filter((m) => m.group === "output");

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <aside className="relative z-10 flex h-full w-full max-w-[540px] flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                对话花费拆解详情
              </span>
              {detail && (
                <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                  {detail.model}
                </span>
              )}
              {detail?.source_type === "chat_tool" && (
                <span className="rounded bg-teal-500/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-600 dark:text-teal-400">
                  工具轮次
                </span>
              )}
              {detail?.source_type === "background" && (
                <span className="rounded bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-600 dark:text-purple-400">
                  {detail.caller_display_name ? `${detail.caller_display_name} · 后台调用` : "后台调用"}
                </span>
              )}
            </div>
            {detail && (
              <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                {detail.session_label} · {formatDateTime(detail.created_at)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {loading || !detail ? (
            <div className="flex h-48 items-center justify-center text-xs text-[var(--text-muted)]">
              正在加载详情…
            </div>
          ) : (
            <>
              {/* Hero summary */}
              <div className="subtle-surface rounded-xl p-4">
                <div className="flex items-baseline justify-between">
                  <div>
                    <div className="text-xs text-[var(--text-muted)]">本轮真实总花费</div>
                    <div className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
                      {formatCost(detail.cost_usd, currency, usdToCny)}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-xs text-[var(--text-muted)]">总计 Token</div>
                    <div className="mt-1 text-base font-semibold text-[var(--text-primary)]">
                      {formatExactTokens(detail.total_tokens)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      入 {formatExactTokens(detail.input_total)} / 出{" "}
                      {formatExactTokens(detail.output_total)}
                    </div>
                  </div>
                </div>

                {detail.cache_savings_usd > 0 && (
                  <div className="mt-3 flex items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300 tabular-nums">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Sparkles className="h-3.5 w-3.5" />
                      命中缓存 {formatExactTokens(detail.input_cached)} tokens（命中率{" "}
                      {formatPct(detail.cache_hit_rate)}）
                    </span>
                    <span className="font-semibold">
                      本轮节省 {formatCost(detail.cache_savings_usd, currency, usdToCny)}
                    </span>
                  </div>
                )}
              </div>

              {/* Prompt preview */}
              {detail.prompt_preview && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-[var(--text-muted)]">
                    用户输入摘要
                  </div>
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    “{detail.prompt_preview}”
                  </div>
                </div>
              )}

                {!detail.has_attribution ? (
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-xs text-amber-700 dark:text-amber-300">
                  {detail.source_type === "background"
                    ? `该记录由「${detail.caller_display_name || "其他插件或后台任务"}」直接发起（不经过对话钩子），已通过底层 Provider 观测直接捕获，仅保留真实总 Token 与花费用于官网对账（不计入对话 10 维拆解）。`
                    : "本轮未采集到上下文快照，仅保留真实总 Token 与费用。"}
                </div>
              ) : (
                <>
                  {/* Visual stacked bar */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-primary)]">
                        全链路 Token 与花费分布
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {detail.allocation_mode === "proportional"
                          ? "按 Token 比例均摊输入账单"
                          : "前缀缓存感知分摊（贴近真实账单）"}
                      </span>
                    </div>
                    <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      {BREAKDOWN_META.map((meta) => {
                        const item = detail.breakdown[meta.key];
                        if (!item || item.pct <= 0) return null;
                        return (
                          <div
                            key={meta.key}
                            style={{
                              width: `${Math.max(item.pct, 0.8)}%`,
                              backgroundColor: meta.color,
                            }}
                            title={`${meta.label}: ${formatExactTokens(item.tokens)} (${formatPct(item.pct)})`}
                          />
                        );
                      })}
                    </div>
                  </div>

                  {/* Input Breakdown Table */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      输入构成（共 {formatExactTokens(detail.input_total)} tokens）
                    </div>
                    <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                      {inputDims.map((meta) => {
                        const item = detail.breakdown[meta.key];
                        const isPlugin = meta.key === "plugin_injected";
                        return (
                          <div
                            key={meta.key}
                            className="border-b border-[var(--border-hairline)] last:border-b-0"
                          >
                            <div
                              className={`flex items-center justify-between px-3.5 py-2.5 text-xs ${
                                isPlugin
                                  ? "cursor-pointer bg-violet-500/[0.04] hover:bg-violet-500/[0.08]"
                                  : ""
                              }`}
                              onClick={isPlugin ? () => setPluginExpanded((v) => !v) : undefined}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-sm"
                                  style={{ backgroundColor: meta.color }}
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1 font-medium text-[var(--text-primary)]">
                                    <span>{meta.label}</span>
                                    {isPlugin &&
                                      (pluginExpanded ? (
                                        <ChevronDown className="h-3.5 w-3.5 text-violet-500" />
                                      ) : (
                                        <ChevronRight className="h-3.5 w-3.5 text-violet-500" />
                                      ))}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-muted)]">
                                    {meta.description}
                                  </div>
                                </div>
                              </div>
                              <div className="shrink-0 text-right tabular-nums">
                                <div className="font-semibold text-[var(--text-primary)]">
                                  {formatCost(item?.cost_usd, currency, usdToCny)}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  {formatExactTokens(item?.tokens)} · {formatPct(item?.pct)}
                                </div>
                              </div>
                            </div>

                            {/* Expandable per-plugin + 4-channel plugin injection details */}
                            {isPlugin && pluginExpanded && (
                              <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 px-4 py-2.5 space-y-2.5">
                                {detail.plugin_injected_by_plugin &&
                                  detail.plugin_injected_by_plugin.length > 0 && (
                                    <div className="space-y-1.5">
                                      <div className="text-[10px] font-semibold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                                        按具体插件拆解
                                      </div>
                                      {detail.plugin_injected_by_plugin.map((plug) => {
                                        const chTags: string[] = [];
                                        if (plug.channels.system > 0)
                                          chTags.push(`System +${formatExactTokens(plug.channels.system)}`);
                                        if (plug.channels.extra > 0)
                                          chTags.push(`附加块 +${formatExactTokens(plug.channels.extra)}`);
                                        if ((plug.channels.prompt ?? 0) > 0)
                                          chTags.push(`Prompt +${formatExactTokens(plug.channels.prompt)}`);
                                        if (plug.channels.history > 0)
                                          chTags.push(`历史 +${formatExactTokens(plug.channels.history)}`);
                                        if (plug.channels.tools > 0)
                                          chTags.push(`工具 +${formatExactTokens(plug.channels.tools)}`);
                                        return (
                                          <div
                                            key={plug.name}
                                            className="flex items-start justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2.5 py-1.5 text-[11px]"
                                          >
                                            <div className="min-w-0">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="font-medium text-[var(--text-primary)]">
                                                  {plug.display_name}
                                                </span>
                                                {plug.display_name !== plug.name &&
                                                  plug.name !== "__other__" && (
                                                    <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                                      {plug.name}
                                                    </span>
                                                  )}
                                              </div>
                                              {chTags.length > 0 && (
                                                <div className="mt-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                                                  {chTags.join(" · ")}
                                                </div>
                                              )}
                                            </div>
                                            <div className="shrink-0 text-right tabular-nums">
                                              <div className="font-semibold text-[var(--text-primary)]">
                                                {formatCost(plug.cost_usd, currency, usdToCny)}
                                              </div>
                                              <div className="text-[10px] text-[var(--text-muted)]">
                                                {formatExactTokens(plug.tokens)} tok · {formatPct(plug.pct)}
                                              </div>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}

                                <div
                                  className={`space-y-1.5 ${
                                    detail.plugin_injected_by_plugin &&
                                    detail.plugin_injected_by_plugin.length > 0
                                      ? "border-t border-[var(--border-hairline)] pt-2"
                                      : ""
                                  }`}
                                >
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    按注入位置拆解
                                  </div>
                                  {PLUGIN_SUB_META.map((sub) => {
                                    const sItem = detail.plugin_injected_sub[sub.key];
                                    return (
                                      <div
                                        key={sub.key}
                                        className="flex items-center justify-between text-[11px]"
                                      >
                                        <div className="min-w-0 pr-2">
                                          <span className="font-medium text-[var(--text-secondary)]">
                                            ↳ {sub.label}
                                          </span>
                                          <span className="ml-1.5 text-[var(--text-muted)]">
                                            ({sub.desc})
                                          </span>
                                        </div>
                                        <div className="shrink-0 tabular-nums text-[var(--text-secondary)]">
                                          {formatExactTokens(sItem?.tokens)} tok ·{" "}
                                          <span className="font-medium text-[var(--text-primary)]">
                                            {formatCost(sItem?.cost_usd, currency, usdToCny)}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Output Breakdown Table */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      输出构成（共 {formatExactTokens(detail.output_total)} tokens）
                    </div>
                    <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)]">
                      {outputDims.map((meta) => {
                        const item = detail.breakdown[meta.key];
                        return (
                          <div
                            key={meta.key}
                            className="flex items-center justify-between border-b border-[var(--border-hairline)] px-3.5 py-2.5 text-xs last:border-b-0"
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-sm"
                                style={{ backgroundColor: meta.color }}
                              />
                              <div>
                                <div className="font-medium text-[var(--text-primary)]">
                                  {meta.label}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  {meta.description}
                                </div>
                              </div>
                            </div>
                            <div className="text-right tabular-nums">
                              <div className="font-semibold text-[var(--text-primary)]">
                                {formatCost(item?.cost_usd, currency, usdToCny)}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {formatExactTokens(item?.tokens)} · {formatPct(item?.pct)}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {/* Footer metadata */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[11px] text-[var(--text-muted)] space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span>计价来源</span>
                  <span className="text-[var(--text-secondary)]">
                    {detail.price_source === "custom"
                      ? `已配置单价 (${detail.matched_key})`
                      : "未配置单价（请在「单价与设置」中配置）"}
                  </span>
                </div>
                {detail.matched_period && (
                  <div className="flex justify-between">
                    <span>命中分时策略</span>
                    <span className="font-medium text-indigo-600 dark:text-indigo-400">
                      {detail.matched_period.name} (
                      {formatWeekdays(detail.matched_period.weekdays)}
                      {detail.matched_period.start}–{detail.matched_period.end}
                      {detail.matched_period.mode === "multiplier" &&
                      detail.matched_period.multiplier !== null &&
                      detail.matched_period.multiplier !== undefined
                        ? ` · ${detail.matched_period.multiplier}x`
                        : " · 独立单价"}
                      )
                    </span>
                  </div>
                )}
                {detail.price_used && (
                  <div className="flex justify-between">
                    <span>生效费率（入 / 缓读 / 缓写 / 出 · 每百万）</span>
                    <span className="font-mono text-[var(--text-secondary)]">
                      {detail.price_used.currency === "CNY" ? "￥" : "$"}
                      {detail.price_used.input} / {detail.price_used.input_cached} /{" "}
                      {detail.price_used.cache_creation ?? detail.price_used.input} /{" "}
                      {detail.price_used.output}
                    </span>
                  </div>
                )}
                {detail.cache_creation > 0 && (
                  <div className="flex justify-between">
                    <span>缓存写入 Token</span>
                    <span className="font-mono text-[var(--text-secondary)]">
                      {formatExactTokens(detail.cache_creation)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>输入费用分摊算法</span>
                  <span className="text-[var(--text-secondary)]">
                    {detail.allocation_mode === "proportional"
                      ? "按 Token 比例均摊"
                      : "前缀缓存感知分摊"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>原始 UMO 标识</span>
                  <span className="max-w-[280px] truncate font-mono text-[var(--text-secondary)]">
                    {detail.umo || "-"}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
