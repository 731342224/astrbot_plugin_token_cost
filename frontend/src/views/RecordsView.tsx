import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FilterX,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { formatCost, formatDateTime, formatPct, formatTokens } from "../lib/format";
import {
  BREAKDOWN_META,
  BREAKDOWN_META_MAP,
  type CurrencyCode,
  type RecordsResponse,
} from "../lib/types";

const RETENTION_OPTIONS = [
  { value: 30, label: "保留近 30 天" },
  { value: 60, label: "保留近 60 天（默认）" },
  { value: 90, label: "保留近 90 天" },
  { value: 180, label: "保留近 180 天" },
  { value: 0, label: "永久保留" },
];

interface RecordsViewProps {
  data: RecordsResponse | null;
  loading: boolean;
  currency: CurrencyCode;
  usdToCny: number;
  modelFilter: string;
  umoFilter: string;
  searchQuery: string;
  page: number;
  onModelFilterChange: (m: string) => void;
  onUmoFilterChange: (u: string) => void;
  onSearchChange: (q: string) => void;
  onClearFilters: () => void;
  onPageChange: (p: number) => void;
  onSelectRecord: (id: number) => void;
  onRetainDaysChange: (days: number) => Promise<void>;
  onExportCsv: () => Promise<void>;
  onClearRecords: () => Promise<number>;
}

export function RecordsView({
  data,
  loading,
  currency,
  usdToCny,
  modelFilter,
  umoFilter,
  searchQuery,
  page,
  onModelFilterChange,
  onUmoFilterChange,
  onSearchChange,
  onClearFilters,
  onPageChange,
  onSelectRecord,
  onRetainDaysChange,
  onExportCsv,
  onClearRecords,
}: RecordsViewProps) {
  const [savingRetain, setSavingRetain] = useState(false);
  const [retainSaved, setRetainSaved] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportSaved, setExportSaved] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearedMsg, setClearedMsg] = useState<string | null>(null);
  const total = data?.total ?? 0;
  const pageSize = data?.page_size ?? 25;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const hasFilters = Boolean(modelFilter || umoFilter || searchQuery);

  const handleRetainChange = async (days: number) => {
    setSavingRetain(true);
    try {
      await onRetainDaysChange(days);
      setRetainSaved(true);
      window.setTimeout(() => setRetainSaved(false), 2200);
    } finally {
      setSavingRetain(false);
    }
  };

  const handleExportClick = async () => {
    setExporting(true);
    try {
      await onExportCsv();
      setExportSaved(true);
      window.setTimeout(() => setExportSaved(false), 2200);
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmClear = async () => {
    setClearing(true);
    try {
      const deleted = await onClearRecords();
      setConfirmClear(false);
      setClearedMsg(`已清空 ${deleted} 条`);
      window.setTimeout(() => setClearedMsg(null), 3000);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter Bar */}
      <div className="card-surface flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索输入内容、模型或会话…"
              className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <select
            value={modelFilter}
            onChange={(e) => onModelFilterChange(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="">全部模型</option>
            {(data?.available_models ?? []).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            value={umoFilter}
            onChange={(e) => onUmoFilterChange(e.target.value)}
            className="h-8 max-w-[220px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="">全部会话</option>
            {(data?.available_sessions ?? []).map((s) => (
              <option key={s.umo} value={s.umo}>
                {s.label}
              </option>
            ))}
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <FilterX className="h-3.5 w-3.5" />
              清空筛选
            </button>
          )}
        </div>

        {/* Right: Retention setting + Export + Clear + Legend */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs">
            <span className="text-[11px] text-[var(--text-muted)]">
              记录保留（已存 {data?.stored_records_count ?? total} 条）:
            </span>
            <select
              disabled={savingRetain}
              value={data?.retain_days ?? 60}
              onChange={(e) => handleRetainChange(Number(e.target.value))}
              className="bg-transparent text-xs font-medium text-[var(--text-primary)] focus:outline-none disabled:opacity-50"
            >
              {RETENTION_OPTIONS.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  className="bg-[var(--bg-surface)] text-[var(--text-primary)]"
                >
                  {opt.label}
                </option>
              ))}
            </select>
            {retainSaved && (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <Check className="h-3 w-3" />
                已保存
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={exporting || total === 0}
            onClick={handleExportClick}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            title="导出当前时间范围与筛选条件下的记录为 CSV 文件"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? "导出中…" : exportSaved ? "已导出" : "导出 CSV"}
          </button>

          {!confirmClear ? (
            <button
              type="button"
              disabled={clearing || (data?.stored_records_count ?? total) === 0}
              onClick={() => setConfirmClear(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 px-2.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-500/10 disabled:opacity-45 dark:text-rose-400"
              title="清空插件本地存储的对话明细记录"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearedMsg || "清空记录"}
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs">
              <span className="font-medium text-rose-700 dark:text-rose-300">
                确认清空本地记录？
              </span>
              <button
                type="button"
                disabled={clearing}
                onClick={handleConfirmClear}
                className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {clearing ? "清空中…" : "确认清空"}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClear(false)}
                className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
            </div>
          )}

          <div className="hidden 2xl:flex items-center gap-2.5 text-[11px] text-[var(--text-muted)]">
            {BREAKDOWN_META.slice(0, 6).map((m) => (
              <span key={m.key} className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: m.color }} />
                {m.shortLabel}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="card-surface overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">时间 / 会话</th>
                <th className="px-3 py-2.5">模型</th>
                <th className="px-3 py-2.5">输入摘要</th>
                <th className="px-3 py-2.5 min-w-[210px]">全链路构成（悬浮看占比 / 点击看详情）</th>
                <th className="px-3 py-2.5 text-right">Token（含缓存）</th>
                <th className="px-4 py-2.5 text-right">本轮花费</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {loading && !data ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-[var(--text-muted)]">
                    正在加载对话明细…
                  </td>
                </tr>
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-[var(--text-muted)]">
                    当前筛选条件下暂无对话记录
                  </td>
                </tr>
              ) : (
                data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onSelectRecord(row.id)}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <td className="px-4 py-3 align-middle whitespace-nowrap">
                      <div className="font-medium tabular-nums text-[var(--text-primary)]">
                        {formatDateTime(row.created_at)}
                      </div>
                      <div className="mt-0.5 max-w-[170px] truncate text-[11px] text-[var(--text-muted)]">
                        {row.session_label}
                      </div>
                    </td>

                    <td className="px-3 py-3 align-middle whitespace-nowrap">
                      <span className="inline-block rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                        {row.model}
                      </span>
                      {row.source_type === "plugin_bg" && (
                        <div className="mt-1">
                          <span className="inline-block rounded bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-600 dark:text-purple-400">
                            后台/插件调用
                          </span>
                        </div>
                      )}
                      {row.matched_period && (
                        <div className="mt-1">
                          <span className="inline-block rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
                            时段：{row.matched_period.name}
                          </span>
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-3 align-middle max-w-[240px]">
                      <div className="truncate text-[var(--text-secondary)]">
                        {row.prompt_preview || (
                          <span className="text-[var(--text-muted)] italic">
                            {row.source_type === "plugin_bg"
                              ? `后台/插件调用${row.agent_type ? ` (${row.agent_type})` : ""}`
                              : row.is_native_legacy
                                ? "历史统计（无输入摘要）"
                                : "（无文本摘要）"}
                          </span>
                        )}
                      </div>
                      {row.has_attribution && row.plugin_injected_tokens > 0 && (
                        <div className="mt-0.5 text-[11px] text-violet-600 dark:text-violet-400 tabular-nums">
                          插件注入 {formatTokens(row.plugin_injected_tokens)} tok (
                          {formatCost(row.plugin_injected_cost_usd, currency, usdToCny)})
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-3 align-middle">
                      {row.has_attribution && row.segments.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                            {row.segments.map((seg) => {
                              const meta = BREAKDOWN_META_MAP[seg.key];
                              return (
                                <div
                                  key={seg.key}
                                  style={{
                                    width: `${Math.max(seg.pct, 1)}%`,
                                    backgroundColor: meta?.color ?? "#64748B",
                                  }}
                                  title={`${meta?.label ?? seg.key}: ${formatTokens(seg.tokens)} (${formatPct(seg.pct)})`}
                                />
                              );
                            })}
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                            <span>查看 9 维拆解 →</span>
                            {row.output_reasoning > 0 && (
                              <span className="text-pink-500">
                                思考 {formatTokens(row.output_reasoning)}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">无构成快照</span>
                      )}
                    </td>

                    <td className="px-3 py-3 align-middle text-right tabular-nums whitespace-nowrap">
                      <div className="font-medium text-[var(--text-primary)]">
                        {formatTokens(row.total_tokens)}
                      </div>
                      <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-[var(--text-muted)]">
                        {row.cache_creation > 0 && (
                          <span className="rounded bg-amber-500/10 px-1 py-0.2 text-[10px] text-amber-600 dark:text-amber-400">
                            写+{formatTokens(row.cache_creation)}
                          </span>
                        )}
                        {row.input_cached > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 px-1 py-0.2 text-[10px] text-emerald-600 dark:text-emerald-400">
                            <Sparkles className="h-2.5 w-2.5" />
                            {formatPct(row.cache_hit_rate)}
                          </span>
                        )}
                        <span>
                          入{formatTokens(row.input_total)} / 出{formatTokens(row.output_total)}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3 align-middle text-right tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-[var(--text-primary)]">
                        {formatCost(row.cost_usd, currency, usdToCny)}
                      </div>
                      {row.cache_savings_usd > 0 && (
                        <div className="mt-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                          省 {formatCost(row.cache_savings_usd, currency, usdToCny)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] px-4 py-2.5 text-xs text-[var(--text-muted)] tabular-nums">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              共 {total} 条记录 · 第 {page} / {totalPages} 页
            </span>
            {data?.retain_days !== undefined && (
              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px]">
                {data.retain_days === 0
                  ? `永久保存（已存 ${data.stored_records_count ?? total} 条）`
                  : `保留近 ${data.retain_days} 天（已存 ${data.stored_records_count ?? total} 条）`}
              </span>
            )}
          </div>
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
      </div>
    </div>
  );
}
