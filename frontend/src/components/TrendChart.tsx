import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { convertUsd, currencySymbol, formatCost, formatTokens } from "../lib/format";
import type { CurrencyCode, TrendPoint } from "../lib/types";

interface TrendChartProps {
  trend: TrendPoint[];
  currency: CurrencyCode;
  usdToCny: number;
}

export function TrendChart({ trend, currency, usdToCny }: TrendChartProps) {
  const [mode, setMode] = useState<"cost" | "tokens">("cost");
  const sym = currencySymbol(currency);

  const chartData = trend.map((pt) => ({
    ...pt,
    cost_display: Number((convertUsd(pt.cost_usd, currency, usdToCny) ?? 0).toFixed(5)),
  }));

  return (
    <div className="card-surface flex h-full flex-col p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">消耗趋势</h3>
          <p className="text-xs text-[var(--text-muted)]">
            {mode === "cost" ? "按时段统计实际模型花费" : "非缓存输入 / 缓存命中 / 输出堆叠"}
          </p>
        </div>

        <div className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
          <button
            type="button"
            onClick={() => setMode("cost")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              mode === "cost"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            花费趋势
          </button>
          <button
            type="button"
            onClick={() => setMode("tokens")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              mode === "tokens"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            Token 构成
          </button>
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="flex flex-1 min-h-[240px] items-center justify-center text-xs text-[var(--text-muted)]">
          当前时间范围内暂无调用数据
        </div>
      ) : (
        <div className="h-[250px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            {mode === "cost" ? (
              <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="costAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3B82F6" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#3B82F6" stopOpacity={0.01} />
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
                  tickFormatter={(v) => `${sym}${Number(v).toFixed(2)}`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as TrendPoint & { cost_display: number };
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs shadow-lg">
                        <div className="font-medium text-[var(--text-primary)]">{item.bucket}</div>
                        <div className="mt-1 flex items-center justify-between gap-4 tabular-nums">
                          <span className="text-[var(--text-muted)]">花费</span>
                          <span className="font-semibold text-[var(--text-primary)]">
                            {formatCost(item.cost_usd, currency, usdToCny)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-4 tabular-nums">
                          <span className="text-[var(--text-muted)]">调用次数</span>
                          <span className="text-[var(--text-secondary)]">{item.calls} 次</span>
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cost_display"
                  stroke="#3B82F6"
                  strokeWidth={2}
                  fill="url(#costAreaGrad)"
                  activeDot={{ r: 4 }}
                />
              </AreaChart>
            ) : (
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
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
                  tickFormatter={(v) => formatTokens(Number(v))}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const item = payload[0].payload as TrendPoint;
                    return (
                      <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs shadow-lg tabular-nums">
                        <div className="font-medium text-[var(--text-primary)]">{item.bucket}</div>
                        <div className="mt-1.5 space-y-0.5">
                          <div className="flex justify-between gap-4">
                            <span className="text-blue-500">非缓存输入</span>
                            <span>{formatTokens(item.input_other)}</span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-emerald-500">缓存命中</span>
                            <span>{formatTokens(item.input_cached)}</span>
                          </div>
                          {(item.cache_creation ?? 0) > 0 && (
                            <div className="flex justify-between gap-4">
                              <span className="text-cyan-500">缓存写入</span>
                              <span>{formatTokens(item.cache_creation)}</span>
                            </div>
                          )}
                          <div className="flex justify-between gap-4">
                            <span className="text-orange-500">模型输出</span>
                            <span>{formatTokens(item.output_total)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="input_other" stackId="tok" fill="#3B82F6" radius={[0, 0, 0, 0]} />
                <Bar dataKey="input_cached" stackId="tok" fill="#10B981" radius={[0, 0, 0, 0]} />
                <Bar dataKey="output_total" stackId="tok" fill="#F97316" radius={[3, 3, 0, 0]} />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
