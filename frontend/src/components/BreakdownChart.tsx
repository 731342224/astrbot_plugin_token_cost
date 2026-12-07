import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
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

export function BreakdownChart({
  attributedCalls,
  totalCalls,
  dimensions,
  currency,
  usdToCny,
}: BreakdownChartProps) {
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

  return (
    <div className="card-surface flex h-full flex-col p-4">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">全链路成本构成</h3>
          <p className="text-xs text-[var(--text-muted)]">
            已拆解 {attributedCalls}/{totalCalls} 次调用的 Token 去向
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="flex flex-1 min-h-[240px] items-center justify-center px-4 text-center text-xs text-[var(--text-muted)]">
          暂无构成拆解样本。安装插件后的每一次新对话将自动记录全链路构成。
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-3">
          <div className="h-[155px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={rows}
                  dataKey="pct"
                  nameKey="shortLabel"
                  cx="50%"
                  cy="50%"
                  innerRadius={44}
                  outerRadius={68}
                  paddingAngle={2}
                  stroke="none"
                >
                  {rows.map((entry) => (
                    <Cell key={entry.key} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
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
          </div>

          <div className="space-y-1.5">
            {rows.slice(0, 6).map((r) => (
              <div key={r.key} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: r.color }}
                  />
                  <span className="truncate text-[var(--text-secondary)]">{r.shortLabel}</span>
                </div>
                <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                  <span className="text-[var(--text-muted)]">{formatTokens(r.tokens)}</span>
                  <span className="w-12 text-right font-medium text-[var(--text-primary)]">
                    {formatPct(r.pct)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
