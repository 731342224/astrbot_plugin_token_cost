import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Coins,
  Cpu,
  Layers,
  Puzzle,
} from "lucide-react";
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { convertUsd, currencySymbol, formatCost, formatDateTime, formatPct, formatTokens } from "../lib/format";
import type { CurrencyCode, PluginChannels, PluginFilterMode, PluginsResponse } from "../lib/types";

interface PluginsViewProps {
  data: PluginsResponse | null;
  loading: boolean;
  currency: CurrencyCode;
  usdToCny: number;
  mode: PluginFilterMode;
  selectedPlugin: string;
  page: number;
  onModeChange: (m: PluginFilterMode) => void;
  onSelectPlugin: (name: string) => void;
  onPageChange: (p: number) => void;
  onSelectRecord: (id: number) => void;
}

const CHANNEL_TAGS: Array<{
  key: keyof PluginChannels;
  label: string;
  badgeClass: string;
}> = [
  {
    key: "extra",
    label: "Extra",
    badgeClass: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20",
  },
  {
    key: "system",
    label: "System",
    badgeClass: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20",
  },
  {
    key: "prompt",
    label: "Prompt",
    badgeClass: "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20",
  },
  {
    key: "history",
    label: "历史",
    badgeClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  },
  {
    key: "tools",
    label: "工具",
    badgeClass: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  },
];

export function PluginsView({
  data,
  loading,
  currency,
  usdToCny,
  mode,
  selectedPlugin,
  page,
  onModeChange,
  onSelectPlugin,
  onPageChange,
  onSelectRecord,
}: PluginsViewProps) {
  const [trendMode, setTrendMode] = useState<"cost" | "tokens">("cost");

  if (!data && loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="card-surface h-28 animate-pulse p-4" />
          ))}
        </div>
        <div className="card-surface h-64 animate-pulse p-4" />
      </div>
    );
  }

  const summary = data?.summary;
  const plugins = data?.plugins ?? [];
  const activeName = selectedPlugin || data?.selected_plugin || "";
  const activeMeta = plugins.find((p) => p.name === activeName) ?? plugins[0] ?? null;
  const records = data?.records;
  const items = records?.items ?? [];
  const total = records?.total ?? 0;
  const pageSize = records?.page_size ?? 20;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const maxPlugCostOrTok = Math.max(
    1e-9,
    ...plugins.map((p) => (p.cost_usd !== null && p.cost_usd > 0 ? p.cost_usd : p.tokens)),
  );

  const sym = currencySymbol(currency);
  const trendData = (data?.trend ?? []).map((pt) => ({
    ...pt,
    total_plugin_cost_display: Number(
      (convertUsd(pt.total_plugin_cost_usd, currency, usdToCny) ?? 0).toFixed(5),
    ),
    selected_plugin_cost_display: Number(
      (convertUsd(pt.selected_plugin_cost_usd, currency, usdToCny) ?? 0).toFixed(5),
    ),
  }));

  const bgCallsTotal = summary?.background_calls ?? 0;
  const injCallsTotal = summary?.injected_calls ?? 0;

  return (
    <div className="space-y-5">
      {/* Independent Source Mode Switcher */}
      <div className="card-surface flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <div className="text-xs font-semibold text-[var(--text-primary)]">统计口径</div>
          <div className="text-[11px] text-[var(--text-muted)]">
            独立切换查看各插件在「对话中注入」与「后台主动直调 LLM」的花费构成
          </div>
        </div>
        <div className="flex items-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1">
          {(
            [
              { key: "all", label: "全部开销" },
              { key: "injected", label: "仅对话注入" },
              { key: "background", label: "仅后台直调", count: bgCallsTotal },
            ] as Array<{ key: PluginFilterMode; label: string; count?: number }>
          ).map((opt) => {
            const active = mode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onModeChange(opt.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{opt.label}</span>
                {typeof opt.count === "number" && opt.count > 0 && (
                  <span className="rounded bg-purple-500/12 px-1.5 py-0.5 text-[10px] tabular-nums text-purple-600 dark:text-purple-300">
                    {opt.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="card-surface p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {mode === "background"
                ? "插件后台直调花费"
                : mode === "injected"
                  ? "插件注入总花费"
                  : "插件总花费"}
            </span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-500/10 text-violet-600 dark:text-violet-400">
              <Coins className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {formatCost(summary?.plugin_total_cost_usd ?? 0, currency, usdToCny)}
          </div>
          <div className="mt-2 text-[11px] text-[var(--text-muted)] tabular-nums truncate">
            {mode === "all" && bgCallsTotal > 0
              ? `注入 ${formatCost(summary?.injected_cost_usd ?? 0, currency, usdToCny)} · 后台 ${formatCost(summary?.background_cost_usd ?? 0, currency, usdToCny)}`
              : mode === "background"
                ? `共 ${bgCallsTotal} 次后台 LLM 调用`
                : `占全部对话花费 ${formatPct(summary?.plugin_share_pct ?? 0)}`}
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {mode === "background"
                ? "后台直调 Token"
                : mode === "injected"
                  ? "插件注入 Token"
                  : "插件消耗 Token"}
            </span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
              <Cpu className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {formatTokens(summary?.plugin_total_tokens ?? 0)}
          </div>
          <div className="mt-2 text-[11px] text-[var(--text-muted)] tabular-nums truncate">
            {mode === "all" && bgCallsTotal > 0
              ? `注入 ${formatTokens(summary?.injected_tokens ?? 0)} · 后台 ${formatTokens(summary?.background_tokens ?? 0)}`
              : `口径内总 Token ${formatTokens(summary?.total_dialogue_tokens ?? 0)}`}
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-muted)]">活跃插件数</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Puzzle className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
            {summary?.active_plugins_count ?? 0}
          </div>
          <div className="mt-2 text-[11px] text-[var(--text-muted)] tabular-nums truncate">
            {mode === "all" && bgCallsTotal > 0
              ? `注入 ${injCallsTotal} 轮 · 后台 ${bgCallsTotal} 次`
              : `累计扫描 ${summary?.total_calls ?? 0} 次调用`}
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-muted)]">当前计费分摊方式</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Layers className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-2 text-base font-semibold tracking-tight text-[var(--text-primary)]">
            {data?.allocation_mode === "proportional" ? "按 Token 比例均摊" : "前缀缓存感知分摊"}
          </div>
          <div className="mt-2 text-[11px] text-[var(--text-muted)]">
            {data?.allocation_mode === "proportional"
              ? "输入成本按各部分 Token 比例均分"
              : "缓存折扣优先算在前面稳定前缀，末尾注入按实价估算"}
          </div>
        </div>
      </div>

      {/* Plugin Injection Trend Chart */}
      <div className="card-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">插件消耗趋势对比</h3>
            <p className="text-xs text-[var(--text-muted)]">
              全部插件合计{activeMeta ? ` vs ${activeMeta.display_name}` : ""} · 便于发现装新插件、改配置或后台任务异常的开销波动
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-violet-500" />
                全部插件合计
              </span>
              {activeMeta && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-sky-500" />
                  {activeMeta.display_name}
                </span>
              )}
            </div>
            <div className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
              <button
                type="button"
                onClick={() => setTrendMode("cost")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  trendMode === "cost"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                花费趋势
              </button>
              <button
                type="button"
                onClick={() => setTrendMode("tokens")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  trendMode === "tokens"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                Token 趋势
              </button>
            </div>
          </div>
        </div>

        {trendData.length === 0 ? (
          <div className="flex h-[180px] items-center justify-center text-xs text-[var(--text-muted)]">
            当前时间范围内暂无插件注入趋势数据
          </div>
        ) : (
          <div className="h-[200px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="pluginTotalGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#8B5CF6" stopOpacity={0.26} />
                    <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0.01} />
                  </linearGradient>
                  <linearGradient id="pluginSelGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0EA5E9" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#0EA5E9" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: "var(--text-muted)" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) =>
                    trendMode === "cost"
                      ? `${sym}${Number(v).toFixed(2)}`
                      : formatTokens(Number(v))
                  }
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as (typeof trendData)[number];
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs shadow-lg tabular-nums">
                        <div className="font-medium text-[var(--text-primary)]">
                          {item.bucket}（{item.calls} 轮）
                        </div>
                        <div className="mt-1.5 space-y-1">
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-violet-500">全部插件</span>
                            <span className="font-semibold text-[var(--text-primary)]">
                              {trendMode === "cost"
                                ? formatCost(item.total_plugin_cost_usd, currency, usdToCny)
                                : `${formatTokens(item.total_plugin_tokens)} tok`}
                            </span>
                          </div>
                          {activeMeta && (
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-sky-500">{activeMeta.display_name}</span>
                              <span className="font-semibold text-[var(--text-primary)]">
                                {trendMode === "cost"
                                  ? formatCost(item.selected_plugin_cost_usd, currency, usdToCny)
                                  : `${formatTokens(item.selected_plugin_tokens)} tok`}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey={trendMode === "cost" ? "total_plugin_cost_display" : "total_plugin_tokens"}
                  stroke="#8B5CF6"
                  strokeWidth={2}
                  fill="url(#pluginTotalGrad)"
                  activeDot={{ r: 4 }}
                />
                {activeMeta && (
                  <Area
                    type="monotone"
                    dataKey={
                      trendMode === "cost"
                        ? "selected_plugin_cost_display"
                        : "selected_plugin_tokens"
                    }
                    stroke="#0EA5E9"
                    strokeWidth={2}
                    fill="url(#pluginSelGrad)"
                    activeDot={{ r: 4 }}
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Main Split: Plugin Leaderboard + Per-Turn Details */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Plugins List */}
        <div className="card-surface p-4 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                全部插件花费汇总
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                点击左侧插件即可查看每次对话的注入细分与趋势曲线
              </p>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {plugins.length} 个
            </span>
          </div>

          {plugins.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">
              当前筛选口径下暂无插件消耗记录
            </div>
          ) : (
            <div className="space-y-2.5">
              {plugins.map((p, idx) => {
                const isSelected = activeMeta?.name === p.name;
                const val = p.cost_usd !== null && p.cost_usd > 0 ? p.cost_usd : p.tokens;
                const barPct = Math.min(100, Math.max((val / maxPlugCostOrTok) * 100, 3));
                const activeTags = CHANNEL_TAGS.filter((t) => (p.channels?.[t.key] ?? 0) > 0);
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => onSelectPlugin(p.name)}
                    className={`w-full rounded-xl border p-3 text-left transition-all ${
                      isSelected
                        ? "border-violet-500/50 bg-violet-500/[0.06] shadow-sm"
                        : "border-[var(--border-hairline)] bg-[var(--bg-subtle)]/35 hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-violet-500/15 font-mono text-[10px] font-semibold text-violet-600 dark:text-violet-400">
                            {idx + 1}
                          </span>
                          <span className="truncate font-semibold text-[var(--text-primary)]">
                            {p.display_name || p.name}
                          </span>
                        </div>
                        {p.name &&
                          p.name !== p.display_name &&
                          p.name !== "__other__" &&
                          p.name !== "__unknown_bg__" &&
                          p.name !== "__astrbot_core__" && (
                          <div className="mt-0.5 truncate pl-5 font-mono text-[10px] text-[var(--text-muted)]">
                            {p.name}
                          </div>
                        )}
                      </div>

                      <div className="shrink-0 text-right tabular-nums">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {formatCost(p.cost_usd, currency, usdToCny)}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          占总花费 {formatPct(p.pct)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 flex items-center gap-2.5">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                        <div
                          className="h-full rounded-full bg-violet-500"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                        {p.calls} 轮 · 均 {formatTokens(p.avg_tokens)} · 共 {formatTokens(p.tokens)}
                      </span>
                    </div>

                    {(activeTags.length > 0 || (p.background_calls ?? 0) > 0) && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {activeTags.map((t) => (
                          <span
                            key={t.key}
                            className={`rounded border px-1.5 py-0.5 text-[10px] tabular-nums ${t.badgeClass}`}
                          >
                            {t.label} {formatTokens(p.channels?.[t.key] ?? 0)}
                          </span>
                        ))}
                        {(p.background_calls ?? 0) > 0 && (
                          <span className="rounded border border-purple-500/20 bg-purple-500/10 px-1.5 py-0.5 text-[10px] tabular-nums text-purple-700 dark:text-purple-300">
                            后台直调 {p.background_calls}次 · {formatTokens(p.background_tokens ?? 0)}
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

        {/* Right: Selected Plugin Per-Turn Breakdown */}
        <div className="card-surface flex flex-col overflow-hidden lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {activeMeta ? `${activeMeta.display_name} · 每次对话细分` : "每次对话注入细分"}
                </h3>
                {activeMeta && (
                  <span className="shrink-0 rounded-md bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:text-violet-400 tabular-nums">
                    单轮均花 {formatCost(activeMeta.avg_cost_usd, currency, usdToCny)}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                点击任意一轮可打开 10 维全链路详情抽屉对比整轮花费
              </p>
            </div>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              共 {total} 轮
            </span>
          </div>

          {!activeMeta || items.length === 0 ? (
            <div className="flex flex-1 min-h-[240px] items-center justify-center p-6 text-center text-xs text-[var(--text-muted)]">
              选择左侧插件后将展示该插件在各轮对话中的具体注入明细
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block flex-1 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 text-[11px] font-medium text-[var(--text-muted)]">
                      <th className="px-4 py-2.5">时间 / 会话</th>
                      <th className="px-3 py-2.5">对话与模型</th>
                      <th className="px-3 py-2.5">注入通道明细</th>
                      <th className="px-4 py-2.5 text-right">该插件消耗</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {items.map((item) => {
                      const tags = CHANNEL_TAGS.filter((t) => (item.channels?.[t.key] ?? 0) > 0);
                      return (
                        <tr
                          key={item.id}
                          onClick={() => onSelectRecord(item.id)}
                          className="group cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          <td className="px-4 py-3 align-middle whitespace-nowrap">
                            <div className="font-medium tabular-nums text-[var(--text-primary)]">
                              {formatDateTime(item.created_at)}
                            </div>
                            <div className="mt-0.5 max-w-[150px] truncate text-[11px] text-[var(--text-muted)]">
                              {item.session_label}
                            </div>
                          </td>

                          <td className="px-3 py-3 align-middle max-w-[200px]">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                                {item.model}
                              </span>
                              {item.source_type === "chat_tool" && (
                                <span className="shrink-0 rounded bg-teal-500/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-600 dark:text-teal-400">
                                  工具轮次
                                </span>
                              )}
                              <ArrowUpRight className="h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                              {item.prompt_preview || "（无文本摘要）"}
                            </div>
                          </td>

                          <td className="px-3 py-3 align-middle">
                            <div className="flex flex-wrap gap-1">
                              {item.call_kind === "background" ? (
                                <span className="rounded border border-purple-500/20 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:text-purple-300">
                                  后台直调
                                </span>
                              ) : (
                                tags.map((t) => (
                                  <span
                                    key={t.key}
                                    className={`rounded border px-1.5 py-0.5 text-[10px] tabular-nums ${t.badgeClass}`}
                                  >
                                    {t.label} +{formatTokens(item.channels?.[t.key] ?? 0)}
                                  </span>
                                ))
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3 align-middle text-right whitespace-nowrap tabular-nums">
                            <div className="font-semibold text-[var(--text-primary)]">
                              {formatCost(item.plugin_cost_usd, currency, usdToCny)}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {item.call_kind === "background"
                                ? `${formatTokens(item.plugin_tokens)} tok · 整次后台调用`
                                : `${formatTokens(item.plugin_tokens)} tok · 占本轮 ${formatPct(item.plugin_pct_of_turn)}`}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="divide-y divide-[var(--border-hairline)] md:hidden">
                {items.map((item) => {
                  const tags = CHANNEL_TAGS.filter((t) => (item.channels?.[t.key] ?? 0) > 0);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectRecord(item.id)}
                      className="w-full px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium tabular-nums text-[var(--text-primary)]">
                            {formatDateTime(item.created_at)}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                            {item.session_label} · <span className="font-mono">{item.model}</span>
                          </div>
                        </div>
                        <div className="shrink-0 text-right tabular-nums">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {formatCost(item.plugin_cost_usd, currency, usdToCny)}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {formatTokens(item.plugin_tokens)} ({formatPct(item.plugin_pct_of_turn)})
                          </div>
                        </div>
                      </div>
                      {item.prompt_preview && (
                        <div className="mt-1.5 truncate text-[11px] text-[var(--text-secondary)]">
                          “{item.prompt_preview}”
                        </div>
                      )}
                      {(tags.length > 0 || item.call_kind === "background") && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {item.call_kind === "background" ? (
                            <span className="rounded border border-purple-500/20 bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-700 dark:text-purple-300">
                              后台直调
                            </span>
                          ) : (
                            tags.map((t) => (
                              <span
                                key={t.key}
                                className={`rounded border px-1.5 py-0.5 text-[10px] tabular-nums ${t.badgeClass}`}
                              >
                                {t.label} +{formatTokens(item.channels?.[t.key] ?? 0)}
                              </span>
                            ))
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Pagination */}
              <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-4 py-2.5 text-xs text-[var(--text-muted)] tabular-nums">
                <span>
                  第 {page} / {totalPages} 页 · 共 {total} 轮
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => onPageChange(page - 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => onPageChange(page + 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
