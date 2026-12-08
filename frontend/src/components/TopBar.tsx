import { Moon, RefreshCw, Sun } from "lucide-react";
import logoThumb from "../assets/logo-thumb.png";
import type { CurrencyCode, TabKey, TimeRangeKey } from "../lib/types";

interface TopBarProps {
  activeTab: TabKey;
  onTabChange: (tab: TabKey) => void;
  range: TimeRangeKey;
  onRangeChange: (r: TimeRangeKey) => void;
  currency: CurrencyCode;
  onCurrencyToggle: () => void;
  isDark: boolean;
  onThemeToggle: () => void;
  loading: boolean;
  onRefresh: () => void;
  includeBackground: boolean;
  backgroundCount: number;
  onToggleBackground: () => void;
  isDevMock: boolean;
  version?: string;
}

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "overview", label: "花费总览" },
  { key: "plugins", label: "插件花费" },
  { key: "records", label: "对话明细" },
  { key: "pricing", label: "单价与设置" },
];

const RANGES: Array<{ key: TimeRangeKey; label: string }> = [
  { key: "today", label: "今天" },
  { key: "7d", label: "7 天" },
  { key: "30d", label: "30 天" },
  { key: "month", label: "本月" },
  { key: "all", label: "全部" },
];

export function TopBar({
  activeTab,
  onTabChange,
  range,
  onRangeChange,
  currency,
  onCurrencyToggle,
  isDark,
  onThemeToggle,
  loading,
  onRefresh,
  includeBackground,
  backgroundCount,
  onToggleBackground,
  isDevMock,
  version = "2.2.0",
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]">
      <div className="mx-auto flex max-w-[1380px] flex-col gap-2.5 px-4 py-2.5 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
        {/* Row 1 (Mobile): Brand + Quick Icon Actions */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={logoThumb}
              alt="Logo"
              className="h-8 w-8 shrink-0 rounded-full border border-[var(--border-hairline)] object-cover"
            />
            <div className="flex items-center gap-2 min-w-0">
              <span className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                Token 花费面板
              </span>
              <span className="shrink-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-muted)]">
                v{version}
              </span>
              {isDevMock && (
                <span className="shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  DEV 预览
                </span>
              )}
            </div>
          </div>

          {/* Mobile quick buttons */}
          <div className="flex items-center gap-1.5 lg:hidden">
            {activeTab !== "pricing" && activeTab !== "plugins" && (
              <button
                type="button"
                onClick={onToggleBackground}
                title="开启后将后台插件单独调用（如记忆整理、主动唤醒等）一并计入总览与明细，便于与官方后台账单对账"
                className={`flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium tabular-nums transition-colors ${
                  includeBackground
                    ? "border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300"
                    : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    includeBackground ? "bg-violet-500" : "bg-zinc-400"
                  }`}
                />
                <span>含后台</span>
                {backgroundCount > 0 && (
                  <span className="rounded bg-black/5 px-1 text-[10px] dark:bg-white/10">
                    {backgroundCount}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onCurrencyToggle}
              title="切换显示货币"
              className="flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs font-medium tabular-nums text-[var(--text-secondary)]"
            >
              <span className="font-mono font-semibold text-[var(--text-primary)]">
                {currency === "CNY" ? "￥" : "$"}
              </span>
              <span>{currency}</span>
            </button>
            <button
              type="button"
              onClick={onThemeToggle}
              title="切换浅色/深色主题"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              title="刷新数据"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Navigation + Time Range + Desktop Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 lg:flex-1 lg:justify-between lg:pl-4">
          <nav className="no-scrollbar flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-1">
            {TABS.map((t) => {
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => onTabChange(t.key)}
                  className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    active
                      ? "border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                      : "border border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            {activeTab !== "pricing" && (
              <div className="no-scrollbar flex items-center overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
                {RANGES.map((r) => {
                  const active = range === r.key;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      onClick={() => onRangeChange(r.key)}
                      className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="hidden lg:flex items-center gap-1.5">
              {activeTab !== "pricing" && activeTab !== "plugins" && (
                <button
                  type="button"
                  onClick={onToggleBackground}
                  title="开启后将后台插件单独调用（如记忆整理、主动唤醒等）一并计入总览与明细，便于与官方后台账单对账"
                  className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium tabular-nums transition-colors ${
                    includeBackground
                      ? "border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300"
                      : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      includeBackground ? "bg-violet-500" : "bg-zinc-400"
                    }`}
                  />
                  <span>含后台</span>
                  {backgroundCount > 0 && (
                    <span className="rounded bg-[var(--bg-subtle)] px-1 text-[10px]">
                      {backgroundCount}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onCurrencyToggle}
                title="切换显示货币"
                className="flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                  {currency === "CNY" ? "￥" : "$"}
                </span>
                <span>{currency}</span>
              </button>

              <button
                type="button"
                onClick={onThemeToggle}
                title="切换浅色/深色主题"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>

              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                title="刷新数据"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
