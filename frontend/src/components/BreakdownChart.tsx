import { useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Sector, Tooltip } from "recharts";
import { formatCost, formatPct, formatTokens } from "../lib/format";
import {
  BREAKDOWN_META,
  type BreakdownDimensionKey,
  type BreakdownItem,
  type CurrencyCode,
} from "../lib/types";

interface BreakdownChartProps {
  attributedCalls: number;
  totalCalls: number;
  dimensions: Record<BreakdownDimensionKey, BreakdownItem>;
  currency: CurrencyCode;
  usdToCny: number;
}

interface ActiveSliceProps {
  cx: number;
  cy: number;
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
  fill: string;
}

function renderActiveSlice(props: ActiveSliceProps) {
  return (
    <Sector
      cx={props.cx}
      cy={props.cy}
      innerRadius={props.innerRadius - 1}
      outerRadius={props.outerRadius + 5}
      startAngle={props.startAngle}
      endAngle={props.endAngle}
      fill={props.fill}
      cornerRadius={3}
    />
  );
}

export function BreakdownChart({
  attributedCalls,
  totalCalls,
  dimensions,
  currency,
  usdToCny,
}: BreakdownChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const rows = BREAKDOWN_META.map((meta) => {
    const d = dimensions[meta.key] ?? { tokens: 0, cost_usd: 0, pct: 0 };
    return {
      ...meta,
      tokens: d.tokens,
      cost_usd: d.cost_usd ?? 0,
      pct: d.pct,
    };
  })
    .filter((r) => r.tokens > 0 || r.cost_usd > 0)
    .sort((a, b) => b.pct - a.pct);

  const totalCost = rows.reduce((acc, r) => acc + r.cost_usd, 0);
  const totalTok = rows.reduce((acc, r) => acc + r.tokens, 0);
  const safeIdx =
    activeIndex !== null && activeIndex >= 0 && activeIndex < rows.length ? activeIndex : null;
  const focusedRow = safeIdx !== null ? rows[safeIdx] : null;

  return (
    <div className="card-surface flex h-full flex-col p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">全链路成本构成</h3>
          <p className="text-xs text-[var(--text-muted)]">
            已拆解 {attributedCalls}/{totalCalls} 轮对话 · 点击图例或扇区查看
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="flex flex-1 min-h-[240px] items-center justify-center px-4 text-center text-xs text-[var(--text-muted)]">
          暂无构成拆解样本。每次对话将自动记录 10 维全链路构成。
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-3">
          <div className="relative h-[168px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={rows}
                  dataKey="pct"
                  nameKey="shortLabel"
                  cx="50%"
                  cy="50%"
                  innerRadius={48}
                  outerRadius={70}
                  paddingAngle={2}
                  stroke="none"
                  activeIndex={safeIdx ?? undefined}
                  activeShape={(props: unknown) => renderActiveSlice(props as ActiveSliceProps)}
                  onMouseEnter={(_, idx) => setActiveIndex(idx)}
                  onMouseLeave={() => setActiveIndex(null)}
                  onClick={(_, idx) => setActiveIndex((prev) => (prev === idx ? null : idx))}
                >
                  {rows.map((entry) => (
                    <Cell key={entry.key} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  wrapperStyle={{ zIndex: 20, pointerEvents: "none" }}
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as (typeof rows)[number];
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs shadow-lg tabular-nums">
                        <div className="font-medium text-[var(--text-primary)]">{item.label}</div>
                        <div className="mt-0.5 text-[var(--text-secondary)]">
                          {formatCost(item.cost_usd, currency, usdToCny)} · {formatTokens(item.tokens)} (
                          {formatPct(item.pct)})
                        </div>
                      </div>
                    );
                  }}
                />
              </PieChart>
            </ResponsiveContainer>

            {/* Center Stat Overlay */}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center tabular-nums">
              {focusedRow ? (
                <>
                  <span className="max-w-[82px] truncate text-[10px] font-medium text-[var(--text-muted)]">
                    {focusedRow.shortLabel}
                  </span>
                  <span className="mt-0.5 text-xs font-bold text-[var(--text-primary)]">
                    {formatPct(focusedRow.pct)}
                  </span>
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    {formatCost(focusedRow.cost_usd, currency, usdToCny)}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[10px] text-[var(--text-muted)]">总计构成</span>
                  <span className="mt-0.5 text-xs font-bold text-[var(--text-primary)]">
                    {formatCost(totalCost, currency, usdToCny)}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {formatTokens(totalTok)}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="space-y-1">
            {rows.map((r, idx) => {
              const isSelected = safeIdx === idx;
              return (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setActiveIndex((prev) => (prev === idx ? null : idx))}
                  className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-xs transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-subtle)] font-medium"
                      : "hover:bg-[var(--bg-subtle)]/60"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-sm"
                      style={{ backgroundColor: r.color }}
                    />
                    <span className="truncate text-[var(--text-secondary)]">{r.shortLabel}</span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {formatTokens(r.tokens)}
                    </span>
                    <span className="w-11 text-right font-medium text-[var(--text-primary)]">
                      {formatPct(r.pct)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
