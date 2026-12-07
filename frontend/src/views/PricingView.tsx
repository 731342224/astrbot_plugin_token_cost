import { Check, Clock, Plus, Save, Search, Trash2 } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type {
  CurrencyCode,
  PriceRule,
  PricingResponse,
  TimePricingPeriod,
} from "../lib/types";

interface PricingViewProps {
  data: PricingResponse | null;
  onSave: (payload: {
    currency: CurrencyCode;
    usd_to_cny: number;
    custom_pricing: Record<string, PriceRule>;
  }) => Promise<void>;
}

interface DraftPeriod {
  id: string;
  name: string;
  start: string;
  end: string;
  weekdays: number[];
  mode: "multiplier" | "override";
  multiplier: string;
  input: string;
  input_cached: string;
  cache_creation: string;
  output: string;
}

interface DraftRule {
  input: string;
  input_cached: string;
  cache_creation: string;
  output: string;
  currency: CurrencyCode;
  periods: DraftPeriod[];
}

interface DisplayRow {
  model: string;
  configured: boolean;
  supplier: string;
  observed: boolean;
  priced: boolean;
  draft: DraftRule;
}

const DECIMAL_RE = /^\d*\.?\d*$/;
const WEEKDAY_PILLS = [
  { day: 1, label: "一" },
  { day: 2, label: "二" },
  { day: 3, label: "三" },
  { day: 4, label: "四" },
  { day: 5, label: "五" },
  { day: 6, label: "六" },
  { day: 7, label: "日" },
];

function toDraftPeriod(p: TimePricingPeriod): DraftPeriod {
  return {
    id: p.id || `p_${Date.now().toString(36)}`,
    name: p.name || "",
    start: p.start || "00:00",
    end: p.end || "08:00",
    weekdays: Array.isArray(p.weekdays) ? p.weekdays.filter((w) => w >= 1 && w <= 7) : [],
    mode: p.mode || "multiplier",
    multiplier:
      p.multiplier !== undefined && p.multiplier !== null ? String(p.multiplier) : "1",
    input: p.input !== undefined && p.input !== null ? String(p.input) : "",
    input_cached:
      p.input_cached !== undefined && p.input_cached !== null ? String(p.input_cached) : "",
    cache_creation:
      p.cache_creation !== undefined && p.cache_creation !== null
        ? String(p.cache_creation)
        : "",
    output: p.output !== undefined && p.output !== null ? String(p.output) : "",
  };
}

function toDraftRule(rule: PriceRule, fallbackCurrency: CurrencyCode): DraftRule {
  return {
    input: String(rule.input ?? ""),
    input_cached: String(rule.input_cached ?? ""),
    cache_creation:
      rule.cache_creation !== undefined && rule.cache_creation !== null
        ? String(rule.cache_creation)
        : "",
    output: String(rule.output ?? ""),
    currency: (rule.currency as CurrencyCode) || fallbackCurrency,
    periods: Array.isArray(rule.periods) ? rule.periods.map(toDraftPeriod) : [],
  };
}

function parseNonNeg(raw: string, fallback = 0): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export function PricingView({ data, onSave }: PricingViewProps) {
  const [currency, setCurrency] = useState<CurrencyCode>("CNY");
  const [rateStr, setRateStr] = useState("7.2");
  const [draftMap, setDraftMap] = useState<Record<string, DraftRule>>({});
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newModel, setNewModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setCurrency(data.currency);
    setRateStr(String(data.usd_to_cny || 7.2));
    const nextDrafts: Record<string, DraftRule> = {};
    for (const [k, rule] of Object.entries(data.custom_pricing || {})) {
      nextDrafts[k] = toDraftRule(rule, data.currency);
    }
    setDraftMap(nextDrafts);
  }, [data]);

  const rows: DisplayRow[] = useMemo(() => {
    if (!data) return [];
    const configuredMap = new Map<string, string>();
    for (const c of data.configured_models || []) {
      const k = String(c.model || "").trim().toLowerCase();
      if (k && !configuredMap.has(k)) {
        configuredMap.set(k, c.supplier || c.provider_id || "");
      }
    }
    const observedSet = new Set(
      (data.observed_models || []).map((m) => String(m || "").trim().toLowerCase()),
    );

    const keys = new Set<string>([
      ...Array.from(configuredMap.keys()),
      ...Array.from(observedSet),
      ...Object.keys(draftMap),
    ]);

    const q = search.trim().toLowerCase();
    const list: DisplayRow[] = [];
    for (const k of keys) {
      if (!k) continue;
      if (q && !k.includes(q)) continue;
      const existing = draftMap[k];
      const hasValues = Boolean(
        existing &&
          (existing.input.trim() !== "" ||
            existing.input_cached.trim() !== "" ||
            existing.cache_creation.trim() !== "" ||
            existing.output.trim() !== "" ||
            existing.periods.length > 0),
      );
      list.push({
        model: k,
        configured: configuredMap.has(k),
        supplier: configuredMap.get(k) || "",
        observed: observedSet.has(k),
        priced: hasValues,
        draft: existing ?? {
          input: "",
          input_cached: "",
          cache_creation: "",
          output: "",
          currency,
          periods: [],
        },
      });
    }

    return list.sort((a, b) => {
      if (a.configured !== b.configured) return a.configured ? -1 : 1;
      if (a.observed !== b.observed) return a.observed ? -1 : 1;
      if (a.priced !== b.priced) return a.priced ? 1 : -1;
      return a.model.localeCompare(b.model);
    });
  }, [data, draftMap, search, currency]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  const ensureDraftRule = (model: string): DraftRule => {
    const existing = draftMap[model];
    if (existing) {
      return {
        ...existing,
        periods: existing.periods.map((p) => ({ ...p })),
      };
    }
    return {
      input: "",
      input_cached: "",
      cache_creation: "",
      output: "",
      currency,
      periods: [],
    };
  };

  const updateRowField = (
    model: string,
    field: "input" | "input_cached" | "cache_creation" | "output" | "currency",
    val: string,
  ) => {
    if (field !== "currency" && !DECIMAL_RE.test(val)) return;
    const next = ensureDraftRule(model);
    if (field === "currency") {
      next.currency = val as CurrencyCode;
    } else {
      next[field] = val;
    }
    setDraftMap((prev) => ({ ...prev, [model]: next }));
  };

  const addPeriod = (model: string) => {
    const next = ensureDraftRule(model);
    const periods = [...next.periods];
    periods.push({
      id: `p_${Date.now().toString(36)}`,
      name: `优惠时段 ${periods.length + 1}`,
      start: "00:30",
      end: "08:30",
      weekdays: [],
      mode: "multiplier",
      multiplier: "0.5",
      input: next.input,
      input_cached: next.input_cached,
      cache_creation: next.cache_creation,
      output: next.output,
    });
    next.periods = periods;
    setDraftMap((prev) => ({ ...prev, [model]: next }));
    setExpandedModel(model);
  };

  const updatePeriod = (
    model: string,
    idx: number,
    patch: Partial<DraftPeriod>,
  ) => {
    for (const numKey of ["multiplier", "input", "input_cached", "cache_creation", "output"] as const) {
      const val = patch[numKey];
      if (val !== undefined && !DECIMAL_RE.test(val)) return;
    }
    const next = ensureDraftRule(model);
    const periods = [...next.periods];
    if (!periods[idx]) return;
    periods[idx] = { ...periods[idx], ...patch };
    next.periods = periods;
    setDraftMap((prev) => ({ ...prev, [model]: next }));
  };

  const togglePeriodWeekday = (model: string, idx: number, day: number) => {
    const next = ensureDraftRule(model);
    const p = next.periods[idx];
    if (!p) return;
    const set = new Set(p.weekdays || []);
    if (set.has(day)) {
      set.delete(day);
    } else {
      set.add(day);
    }
    const sorted = Array.from(set).sort((a, b) => a - b);
    p.weekdays = sorted.length >= 7 ? [] : sorted;
    setDraftMap((prev) => ({ ...prev, [model]: next }));
  };

  const removePeriod = (model: string, idx: number) => {
    const next = ensureDraftRule(model);
    const periods = [...next.periods];
    periods.splice(idx, 1);
    next.periods = periods;
    setDraftMap((prev) => ({ ...prev, [model]: next }));
  };

  const clearModelRule = (model: string) => {
    setDraftMap((prev) => {
      const copy = { ...prev };
      delete copy[model];
      return copy;
    });
    if (expandedModel === model) setExpandedModel(null);
  };

  const handleAddModel = () => {
    const key = newModel.trim().toLowerCase();
    if (!key) return;
    if (!draftMap[key]) {
      setDraftMap((prev) => ({
        ...prev,
        [key]: {
          input: "",
          input_cached: "",
          cache_creation: "",
          output: "",
          currency,
          periods: [],
        },
      }));
    }
    setNewModel("");
    setSearch(key);
  };

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      const customPricing: Record<string, PriceRule> = {};
      for (const [model, d] of Object.entries(draftMap)) {
        const hasAnyInput =
          d.input.trim() !== "" ||
          d.input_cached.trim() !== "" ||
          d.cache_creation.trim() !== "" ||
          d.output.trim() !== "" ||
          d.periods.length > 0;
        if (!hasAnyInput) continue;

        const rule: PriceRule = {
          input: parseNonNeg(d.input, 0),
          input_cached: parseNonNeg(d.input_cached, 0),
          output: parseNonNeg(d.output, 0),
          currency: d.currency,
        };
        if (d.cache_creation.trim() !== "") {
          rule.cache_creation = parseNonNeg(d.cache_creation, rule.input);
        }
        if (d.periods.length > 0) {
          rule.periods = d.periods.map((p) => ({
            id: p.id,
            name: p.name,
            start: p.start,
            end: p.end,
            ...(p.weekdays.length > 0 && p.weekdays.length < 7
              ? { weekdays: p.weekdays }
              : {}),
            mode: p.mode,
            multiplier: parseNonNeg(p.multiplier, 1),
            input: parseNonNeg(p.input, 0),
            input_cached: parseNonNeg(p.input_cached, 0),
            ...(p.cache_creation.trim() !== ""
              ? { cache_creation: parseNonNeg(p.cache_creation, 0) }
              : {}),
            output: parseNonNeg(p.output, 0),
          }));
        }
        customPricing[model] = rule;
      }

      const parsedRate = Number(rateStr);
      await onSave({
        currency,
        usd_to_cny: Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 7.2,
        custom_pricing: customPricing,
      });
      showToast("模型单价与分时策略已保存");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Global Currency, Rate & Retention Card */}
      <div className="card-surface flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="flex flex-wrap items-end gap-5">
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              默认展示货币
            </label>
            <div className="mt-1 flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
              {(["CNY", "USD"] as CurrencyCode[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCurrency(c)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                    currency === c
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {c === "CNY" ? "人民币 (￥)" : "美元 ($)"}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              USD → CNY 折算汇率
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={rateStr}
              onChange={(e) => {
                if (DECIMAL_RE.test(e.target.value)) setRateStr(e.target.value);
              }}
              className="mt-1 h-8 w-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-3">
          {toast && (
            <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <Check className="h-3.5 w-3.5" />
              {toast}
            </span>
          )}
          <button
            type="button"
            onClick={handleSaveAll}
            disabled={saving}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "保存中…" : "保存全部设置"}
          </button>
        </div>
      </div>

      {/* Configured & Observed Model Pricing Table */}
      <div className="card-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              已配置与已调用模型单价
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              自动读取 AstrBot 中启用的大模型及历史调用记录，支持按不同时段设置折扣倍率或独立单价
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-44">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选模型…"
                className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] pl-8 pr-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <input
              type="text"
              value={newModel}
              onChange={(e) => setNewModel(e.target.value)}
              placeholder="手动添加模型名"
              className="h-8 w-40 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAddModel}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              添加
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 text-[11px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2.5">模型标识</th>
                <th className="px-3 py-2.5">计价币种</th>
                <th className="px-3 py-2.5">输入单价 (/1M)</th>
                <th className="px-3 py-2.5">缓存命中 (/1M)</th>
                <th className="px-3 py-2.5">缓存写入 (/1M)</th>
                <th className="px-3 py-2.5">输出单价 (/1M)</th>
                <th className="px-4 py-2.5 text-right">分时与操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-xs text-[var(--text-muted)]">
                    暂未检测到已配置的模型。请先在 AstrBot 中配置大模型 Provider，或点击右上角手动添加。
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const isOpen = expandedModel === r.model;
                  const d = r.draft;
                  return (
                    <Fragment key={r.model}>
                      <tr className="hover:bg-[var(--bg-hover)]/60">
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-medium text-[var(--text-primary)]">
                              {r.model}
                            </span>
                            {r.configured && (
                              <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                {r.supplier ? `已配置 · ${r.supplier}` : "已配置"}
                              </span>
                            )}
                            {r.observed && (
                              <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
                                已使用
                              </span>
                            )}
                            {!r.priced && (
                              <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                待配置单价
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-2.5">
                          <select
                            value={d.currency}
                            onChange={(e) => updateRowField(r.model, "currency", e.target.value)}
                            className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                          >
                            <option value="CNY">CNY (￥)</option>
                            <option value="USD">USD ($)</option>
                          </select>
                        </td>

                        <td className="px-3 py-2.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={d.input}
                            placeholder="0.00"
                            onChange={(e) => updateRowField(r.model, "input", e.target.value)}
                            className="h-7 w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </td>

                        <td className="px-3 py-2.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={d.input_cached}
                            placeholder="0.00"
                            onChange={(e) =>
                              updateRowField(r.model, "input_cached", e.target.value)
                            }
                            className="h-7 w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </td>

                        <td className="px-3 py-2.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={d.cache_creation}
                            placeholder="同输入"
                            title="留空默认等于输入单价（Claude 5分钟缓存写通常为 1.25× 输入价）"
                            onChange={(e) =>
                              updateRowField(r.model, "cache_creation", e.target.value)
                            }
                            className="h-7 w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </td>

                        <td className="px-3 py-2.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={d.output}
                            placeholder="0.00"
                            onChange={(e) => updateRowField(r.model, "output", e.target.value)}
                            className="h-7 w-24 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </td>

                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setExpandedModel(isOpen ? null : r.model)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                                d.periods.length > 0 || isOpen
                                  ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
                                  : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <Clock className="h-3 w-3" />
                              分时价格{d.periods.length > 0 ? ` (${d.periods.length})` : ""}
                            </button>

                            {r.priced && (
                              <button
                                type="button"
                                onClick={() => clearModelRule(r.model)}
                                title="清除单价配置"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Time-of-day periods inline editor */}
                      {isOpen && (
                        <tr className="bg-[var(--bg-subtle)]/55">
                          <td colSpan={7} className="px-5 py-3.5">
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-[11px] text-[var(--text-secondary)]">
                                  <span className="font-semibold text-[var(--text-primary)]">
                                    分时计价策略
                                  </span>{" "}
                                  — 支持按星期（如周末 / 工作日）+ 时段匹配；支持跨午夜（如{" "}
                                  <span className="font-mono">23:00</span> 至{" "}
                                  <span className="font-mono">07:00</span>）及全天（
                                  <span className="font-mono">00:00</span> 至{" "}
                                  <span className="font-mono">00:00</span>）
                                </div>
                                <button
                                  type="button"
                                  onClick={() => addPeriod(r.model)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                >
                                  <Plus className="h-3 w-3" />
                                  新增时段
                                </button>
                              </div>

                              {d.periods.length === 0 ? (
                                <div className="rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-3 text-center text-[11px] text-[var(--text-muted)]">
                                  暂无分时策略，全天使用上方基础单价。点击「新增时段」即可设置峰谷折扣或独立价格。
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  {d.periods.map((p, idx) => {
                                    const wdKey = [...p.weekdays].sort((a, b) => a - b).join(",");
                                    const isEveryDay = p.weekdays.length === 0;
                                    const isWorkdays = wdKey === "1,2,3,4,5";
                                    const isWeekend = wdKey === "6,7";
                                    return (
                                    <div
                                      key={p.id || idx}
                                      className="flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs"
                                    >
                                      <div className="flex flex-wrap items-center gap-2">
                                      <input
                                        type="text"
                                        value={p.name}
                                        onChange={(e) =>
                                          updatePeriod(r.model, idx, { name: e.target.value })
                                        }
                                        placeholder="时段名"
                                        className="h-7 w-28 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                                      />
                                      <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                        <input
                                          type="time"
                                          value={p.start}
                                          onChange={(e) =>
                                            updatePeriod(r.model, idx, { start: e.target.value })
                                          }
                                          className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 font-mono text-xs text-[var(--text-primary)]"
                                        />
                                        <span>至</span>
                                        <input
                                          type="time"
                                          value={p.end}
                                          onChange={(e) =>
                                            updatePeriod(r.model, idx, { end: e.target.value })
                                          }
                                          className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 font-mono text-xs text-[var(--text-primary)]"
                                        />
                                      </div>

                                      <select
                                        value={p.mode}
                                        onChange={(e) =>
                                          updatePeriod(r.model, idx, {
                                            mode: e.target.value as "multiplier" | "override",
                                          })
                                        }
                                        className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                                      >
                                        <option value="multiplier">按基础价倍率</option>
                                        <option value="override">独立时段单价</option>
                                      </select>

                                      {p.mode === "multiplier" ? (
                                        <div className="flex items-center gap-1.5">
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={p.multiplier}
                                            placeholder="1.0"
                                            onChange={(e) =>
                                              updatePeriod(r.model, idx, {
                                                multiplier: e.target.value,
                                              })
                                            }
                                            className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)]"
                                          />
                                          <span className="text-[11px] text-[var(--text-muted)]">
                                            倍（0 = 免费，0.5 = 半价）
                                          </span>
                                        </div>
                                      ) : (
                                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                                          <span className="text-[11px] text-[var(--text-muted)]">
                                            入/缓读/缓写/出:
                                          </span>
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={p.input}
                                            placeholder="0"
                                            onChange={(e) =>
                                              updatePeriod(r.model, idx, {
                                                input: e.target.value,
                                              })
                                            }
                                            className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                                          />
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={p.input_cached}
                                            placeholder="0"
                                            onChange={(e) =>
                                              updatePeriod(r.model, idx, {
                                                input_cached: e.target.value,
                                              })
                                            }
                                            className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                                          />
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={p.cache_creation}
                                            placeholder="同输入"
                                            onChange={(e) =>
                                              updatePeriod(r.model, idx, {
                                                cache_creation: e.target.value,
                                              })
                                            }
                                            className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                                          />
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={p.output}
                                            placeholder="0"
                                            onChange={(e) =>
                                              updatePeriod(r.model, idx, {
                                                output: e.target.value,
                                              })
                                            }
                                            className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                                          />
                                        </div>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => removePeriod(r.model, idx)}
                                        className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                                        title="删除此时段"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                      </div>

                                      {/* Weekday selector row */}
                                      <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-hairline)]/70 pt-2 text-[11px]">
                                        <span className="text-[var(--text-muted)] mr-1">生效星期:</span>
                                        <button
                                          type="button"
                                          onClick={() => updatePeriod(r.model, idx, { weekdays: [] })}
                                          className={`rounded px-2 py-0.5 font-medium transition-colors ${
                                            isEveryDay
                                              ? "bg-blue-600 text-white"
                                              : "border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                          }`}
                                        >
                                          每天
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updatePeriod(r.model, idx, { weekdays: [1, 2, 3, 4, 5] })
                                          }
                                          className={`rounded px-2 py-0.5 font-medium transition-colors ${
                                            isWorkdays
                                              ? "bg-blue-600 text-white"
                                              : "border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                          }`}
                                        >
                                          工作日
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updatePeriod(r.model, idx, { weekdays: [6, 7] })
                                          }
                                          className={`rounded px-2 py-0.5 font-medium transition-colors ${
                                            isWeekend
                                              ? "bg-blue-600 text-white"
                                              : "border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                          }`}
                                        >
                                          周末
                                        </button>
                                        <span className="mx-1 text-[var(--border-strong)]">|</span>
                                        {WEEKDAY_PILLS.map((w) => {
                                          const active = p.weekdays.includes(w.day);
                                          return (
                                            <button
                                              key={w.day}
                                              type="button"
                                              onClick={() => togglePeriodWeekday(r.model, idx, w.day)}
                                              className={`h-6 w-6 rounded font-medium transition-colors ${
                                                active
                                                  ? "bg-indigo-600 text-white"
                                                  : "border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                              }`}
                                            >
                                              {w.label}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
