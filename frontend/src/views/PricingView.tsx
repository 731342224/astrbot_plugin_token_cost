import { AlertTriangle, Check, Clock, EyeOff, Plus, RotateCcw, Save, Search, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type {
  AllocationMode,
  CurrencyCode,
  ModelActionPayload,
  ModelActionResult,
  PriceRule,
  PricingResponse,
  TimePricingPeriod,
} from "../lib/types";

interface PricingViewProps {
  data: PricingResponse | null;
  onSave: (payload: {
    currency: CurrencyCode;
    usd_to_cny: number;
    retain_days: number;
    record_prompt_preview: boolean;
    allocation_mode: AllocationMode;
    include_background: boolean;
    hidden_models?: string[];
    custom_pricing: Record<string, PriceRule>;
  }) => Promise<void>;
  onModelAction: (payload: ModelActionPayload) => Promise<ModelActionResult>;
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
  persisted: boolean;
  recordCount: number;
  draft: DraftRule;
}

const DECIMAL_RE = /^\d*\.?\d*$/;
const INT_RE = /^\d*$/;
const RETENTION_PRESETS = [
  { days: 30, label: "30 天" },
  { days: 60, label: "60 天" },
  { days: 90, label: "90 天" },
  { days: 180, label: "180 天" },
  { days: 0, label: "永久" },
];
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

export function PricingView({ data, onSave, onModelAction }: PricingViewProps) {
  const [currency, setCurrency] = useState<CurrencyCode>("CNY");
  const [rateStr, setRateStr] = useState("7.2");
  const [retainStr, setRetainStr] = useState("60");
  const [recordPreview, setRecordPreview] = useState(true);
  const [allocationMode, setAllocationMode] = useState<AllocationMode>("prefix_cache");
  const [includeBg, setIncludeBg] = useState(false);
  const [draftMap, setDraftMap] = useState<Record<string, DraftRule>>({});
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newModel, setNewModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showHiddenPanel, setShowHiddenPanel] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DisplayRow | null>(null);
  const [deleteAction, setDeleteAction] = useState<"hide" | "delete">("hide");
  const [alsoDeleteRecords, setAlsoDeleteRecords] = useState(false);
  const [acting, setActing] = useState(false);

  useEffect(() => {
    if (!data) return;
    setCurrency(data.currency);
    setRateStr(String(data.usd_to_cny || 7.2));
    setRetainStr(String(data.retain_days ?? 60));
    setRecordPreview(data.record_prompt_preview ?? true);
    setAllocationMode(data.allocation_mode ?? "prefix_cache");
    setIncludeBg(data.include_background ?? false);
    const nextDrafts: Record<string, DraftRule> = {};
    for (const [k, rule] of Object.entries(data.custom_pricing || {})) {
      nextDrafts[k] = toDraftRule(rule, data.currency);
    }
    setDraftMap(nextDrafts);
    setIsDirty(false);
  }, [data]);

  const hiddenModels = useMemo(
    () => (data?.hidden_models || []).map((m) => String(m || "").trim().toLowerCase()).filter(Boolean),
    [data],
  );

  const rows: DisplayRow[] = useMemo(() => {
    if (!data) return [];
    const hiddenSet = new Set(hiddenModels);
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
    const persistedSet = new Set(
      Object.keys(data.custom_pricing || {}).map((k) => k.trim().toLowerCase()),
    );
    const recordCounts = data.model_record_counts || {};

    const keys = new Set<string>([
      ...Array.from(configuredMap.keys()),
      ...Array.from(observedSet),
      ...Object.keys(draftMap),
    ]);

    const q = search.trim().toLowerCase();
    const list: DisplayRow[] = [];
    for (const k of keys) {
      if (!k || hiddenSet.has(k)) continue;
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
        persisted: persistedSet.has(k),
        recordCount: Number(recordCounts[k] ?? 0),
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
  }, [data, draftMap, hiddenModels, search, currency]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !acting) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteTarget, acting]);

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
    setIsDirty(true);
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
    setIsDirty(true);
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
    setIsDirty(true);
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
    setIsDirty(true);
  };

  const removePeriod = (model: string, idx: number) => {
    const next = ensureDraftRule(model);
    const periods = [...next.periods];
    periods.splice(idx, 1);
    next.periods = periods;
    setDraftMap((prev) => ({ ...prev, [model]: next }));
    setIsDirty(true);
  };

  const clearModelRule = (model: string) => {
    setDraftMap((prev) => {
      const copy = { ...prev };
      delete copy[model];
      return copy;
    });
    if (expandedModel === model) setExpandedModel(null);
    setIsDirty(true);
  };

  const handleRequestRemove = (row: DisplayRow) => {
    if (!row.configured && !row.observed && !row.persisted) {
      clearModelRule(row.model);
      return;
    }
    setDeleteTarget(row);
    setDeleteAction("hide");
    setAlsoDeleteRecords(false);
  };

  const handleConfirmModelAction = async () => {
    if (!deleteTarget || acting) return;
    const targetModel = deleteTarget.model;
    const action = deleteAction;
    const delRec = action === "delete" && alsoDeleteRecords;
    setActing(true);
    try {
      const res = await onModelAction({
        model: targetModel,
        action,
        delete_records: delRec,
        confirm: true,
      });
      if (expandedModel === targetModel) setExpandedModel(null);
      if (action === "delete") {
        setDraftMap((prev) => {
          const copy = { ...prev };
          delete copy[targetModel];
          return copy;
        });
      }
      setDeleteTarget(null);
      if (action === "hide") {
        showToast(`已隐藏模型 ${targetModel}（单价与历史记录已保留）`);
      } else if (res.deleted_records > 0) {
        showToast(`已删除 ${targetModel} 单价并清理 ${res.deleted_records} 条消费记录`);
      } else {
        showToast(`已删除 ${targetModel} 的单价配置`);
      }
    } finally {
      setActing(false);
    }
  };

  const handleRestoreModel = async (model: string) => {
    if (acting) return;
    setActing(true);
    try {
      await onModelAction({ model, action: "restore" });
      showToast(`已恢复显示模型 ${model}`);
    } finally {
      setActing(false);
    }
  };

  const handleAddModel = async () => {
    const key = newModel.trim().toLowerCase();
    if (!key) return;
    if (hiddenModels.includes(key)) {
      setActing(true);
      try {
        await onModelAction({ model: key, action: "restore" });
        showToast(`已恢复显示模型 ${key}`);
      } finally {
        setActing(false);
      }
      setNewModel("");
      setSearch(key);
      return;
    }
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
      setIsDirty(true);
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
      const parsedRetain = retainStr.trim() === "" ? 60 : Math.max(0, Math.floor(Number(retainStr)));
      await onSave({
        currency,
        usd_to_cny: Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 7.2,
        retain_days: Number.isFinite(parsedRetain) ? parsedRetain : 60,
        record_prompt_preview: recordPreview,
        allocation_mode: allocationMode,
        include_background: includeBg,
        custom_pricing: customPricing,
      });
      setIsDirty(false);
      showToast("全部设置与模型单价已保存");
    } finally {
      setSaving(false);
    }
  };

  const renderPeriodEditor = (r: DisplayRow) => {
    const d = r.draft;
    return (
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)]">分时计价策略</span> — 支持按星期 + 时段匹配；支持跨午夜（如{" "}
            <span className="font-mono">23:00</span> 至 <span className="font-mono">07:00</span>）及全天（
            <span className="font-mono">00:00</span> 至 <span className="font-mono">00:00</span>）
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
                      onChange={(e) => updatePeriod(r.model, idx, { name: e.target.value })}
                      placeholder="时段名"
                      className="h-7 w-28 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                    />
                    <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                      <input
                        type="time"
                        value={p.start}
                        onChange={(e) => updatePeriod(r.model, idx, { start: e.target.value })}
                        className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 font-mono text-xs text-[var(--text-primary)]"
                      />
                      <span>至</span>
                      <input
                        type="time"
                        value={p.end}
                        onChange={(e) => updatePeriod(r.model, idx, { end: e.target.value })}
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
                            updatePeriod(r.model, idx, { multiplier: e.target.value })
                          }
                          className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs tabular-nums text-[var(--text-primary)]"
                        />
                        <span className="text-[11px] text-[var(--text-muted)]">
                          倍（0 = 免费，0.5 = 半价）
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        <span className="text-[11px] text-[var(--text-muted)]">入/缓读/缓写/出:</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={p.input}
                          placeholder="0"
                          onChange={(e) => updatePeriod(r.model, idx, { input: e.target.value })}
                          className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          inputMode="decimal"
                          value={p.input_cached}
                          placeholder="0"
                          onChange={(e) =>
                            updatePeriod(r.model, idx, { input_cached: e.target.value })
                          }
                          className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          inputMode="decimal"
                          value={p.cache_creation}
                          placeholder="同输入"
                          onChange={(e) =>
                            updatePeriod(r.model, idx, { cache_creation: e.target.value })
                          }
                          className="h-7 w-20 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                        />
                        <input
                          type="text"
                          inputMode="decimal"
                          value={p.output}
                          placeholder="0"
                          onChange={(e) => updatePeriod(r.model, idx, { output: e.target.value })}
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
                      onClick={() => updatePeriod(r.model, idx, { weekdays: [1, 2, 3, 4, 5] })}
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
                      onClick={() => updatePeriod(r.model, idx, { weekdays: [6, 7] })}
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
    );
  };

  return (
    <div className="space-y-4">
      {/* Unified Global Settings Card (Single Source of Truth) */}
      <div className="card-surface space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              全局面板设置（唯一设置中心）
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              所有配置集中保存在本地 pricing.json 中，与面板状态实时同步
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

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Currency */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              默认展示货币
            </label>
            <div className="mt-1.5 inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-0.5">
              {(["CNY", "USD"] as CurrencyCode[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setCurrency(c);
                    setIsDirty(true);
                  }}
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

          {/* Exchange rate */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              USD → CNY 折算汇率
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={rateStr}
              onChange={(e) => {
                if (DECIMAL_RE.test(e.target.value)) {
                  setRateStr(e.target.value);
                  setIsDirty(true);
                }
              }}
              className="mt-1.5 h-8 w-28 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Retention Days: Presets + Custom Input */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              对话记录保留天数（0 = 永久 · 已存 {data?.stored_records_count ?? 0} 条）
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                inputMode="numeric"
                value={retainStr}
                onChange={(e) => {
                  if (INT_RE.test(e.target.value)) {
                    setRetainStr(e.target.value);
                    setIsDirty(true);
                  }
                }}
                placeholder="60"
                className="h-8 w-16 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-center text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
              {RETENTION_PRESETS.map((p) => {
                const active = retainStr.trim() === String(p.days);
                return (
                  <button
                    key={p.days}
                    type="button"
                    onClick={() => {
                      setRetainStr(String(p.days));
                      setIsDirty(true);
                    }}
                    className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-400"
                        : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Prompt Preview Privacy Switch */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-muted)]">
              对话明细输入摘要（前 40 字）
            </label>
            <button
              type="button"
              onClick={() => {
                setRecordPreview((v) => !v);
                setIsDirty(true);
              }}
              className={`mt-1.5 inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors ${
                recordPreview
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  recordPreview ? "bg-emerald-500" : "bg-zinc-400"
                }`}
              />
              {recordPreview ? "已开启摘要记录" : "已关闭（仅记元数据）"}
            </button>
          </div>
        </div>

        {/* Allocation Mode One-Click Switch */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5">
          <div>
            <div className="text-xs font-medium text-[var(--text-primary)]">
              各维度输入费用分摊方式
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              两种方式下每轮总花费完全一致；「前缀缓存感知」把缓存折扣优先算在前面稳定前缀，末尾插件/知识库按真实未命中价估算
            </div>
          </div>
          <div className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => {
                setAllocationMode("prefix_cache");
                setIsDirty(true);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                allocationMode === "prefix_cache"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              前缀缓存感知（推荐）
            </button>
            <button
              type="button"
              onClick={() => {
                setAllocationMode("proportional");
                setIsDirty(true);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                allocationMode === "proportional"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              按 Token 比例均摊
            </button>
          </div>
        </div>

        {/* Default Include Background Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-3.5 py-2.5">
          <div>
            <div className="text-xs font-medium text-[var(--text-primary)]">
              默认是否统计「后台调用」（已存 {data?.background_records_count ?? 0} 条）
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              后台调用指主动唤醒、记忆整理等插件不经聊天流程直接调模型的消耗；也可随时通过顶部「含后台」开关临时切换对账
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setIncludeBg((v) => !v);
              setIsDirty(true);
            }}
            className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors ${
              includeBg
                ? "border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                includeBg ? "bg-violet-500" : "bg-zinc-400"
              }`}
            />
            {includeBg ? "默认包含后台调用" : "默认仅看聊天对话"}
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
            {hiddenModels.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHiddenPanel((v) => !v)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                  showHiddenPanel
                    ? "border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300"
                    : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
                title="查看或恢复已从列表中隐藏的模型"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>已隐藏 {hiddenModels.length} 个</span>
              </button>
            )}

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

        {/* Hidden Models Recovery Drawer/Bar */}
        {showHiddenPanel && hiddenModels.length > 0 && (
          <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-4 py-3">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-medium text-[var(--text-secondary)]">
                已隐藏的模型（保留历史单价与账单，点击可随时恢复显示）
              </span>
              <button
                type="button"
                onClick={() => setShowHiddenPanel(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                收起
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {hiddenModels.map((hm) => (
                <div
                  key={hm}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
                >
                  <span className="font-mono text-[var(--text-primary)]">{hm}</span>
                  <button
                    type="button"
                    disabled={acting}
                    onClick={() => handleRestoreModel(hm)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-blue-600 hover:bg-blue-500/10 disabled:opacity-50 dark:text-blue-400"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复显示
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Desktop Table */}
        <div className="hidden lg:block overflow-x-auto">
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

                            <button
                              type="button"
                              onClick={() => handleRequestRemove(r)}
                              title="隐藏或删除此模型"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Time-of-day periods inline editor */}
                      {isOpen && (
                        <tr className="bg-[var(--bg-subtle)]/55">
                          <td colSpan={7} className="px-5 py-3.5">
                            {renderPeriodEditor(r)}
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

        {/* Mobile Model Pricing Cards */}
        <div className="divide-y divide-[var(--border-hairline)] lg:hidden">
          {rows.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-[var(--text-muted)]">
              暂未检测到已配置的模型。请先在 AstrBot 中配置大模型 Provider，或点击右上角手动添加。
            </div>
          ) : (
            rows.map((r) => {
              const isOpen = expandedModel === r.model;
              const d = r.draft;
              return (
                <div key={r.model} className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="break-all font-mono text-xs font-semibold text-[var(--text-primary)]">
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
                          待配置
                        </span>
                      )}
                    </div>
                    <select
                      value={d.currency}
                      onChange={(e) => updateRowField(r.model, "currency", e.target.value)}
                      className="h-7 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--text-primary)]"
                    >
                      <option value="CNY">CNY (￥)</option>
                      <option value="USD">USD ($)</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div>
                      <label className="block text-[10px] text-[var(--text-muted)]">输入 (/1M)</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={d.input}
                        placeholder="0.00"
                        onChange={(e) => updateRowField(r.model, "input", e.target.value)}
                        className="mt-1 h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-muted)]">缓存命中 (/1M)</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={d.input_cached}
                        placeholder="0.00"
                        onChange={(e) => updateRowField(r.model, "input_cached", e.target.value)}
                        className="mt-1 h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-muted)]">缓存写入 (/1M)</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={d.cache_creation}
                        placeholder="同输入"
                        onChange={(e) => updateRowField(r.model, "cache_creation", e.target.value)}
                        className="mt-1 h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-muted)]">输出 (/1M)</label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={d.output}
                        placeholder="0.00"
                        onChange={(e) => updateRowField(r.model, "output", e.target.value)}
                        className="mt-1 h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setExpandedModel(isOpen ? null : r.model)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        d.periods.length > 0 || isOpen
                          ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400"
                          : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      分时价格{d.periods.length > 0 ? ` (${d.periods.length})` : ""}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRequestRemove(r)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-rose-500 hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      隐藏 / 删除
                    </button>
                  </div>

                  {isOpen && (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 p-3">
                      {renderPeriodEditor(r)}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Floating Unsaved Changes Bar */}
      {isDirty && (
        <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-blue-500/35 bg-[var(--bg-surface)] px-4 py-2 shadow-xl">
          <span className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
            有未保存的设置更改
          </span>
          <button
            type="button"
            onClick={handleSaveAll}
            disabled={saving}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Save className="h-3 w-3" />
            {saving ? "保存中…" : "立即保存"}
          </button>
        </div>
      )}

      {/* Delete / Hide Model Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
            onClick={() => !acting && setDeleteTarget(null)}
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                  移出 / 删除模型
                </h4>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="break-all font-mono text-xs font-medium text-[var(--text-primary)]">
                    {deleteTarget.model}
                  </span>
                  {deleteTarget.configured && (
                    <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                      AstrBot 已配置
                    </span>
                  )}
                  {deleteTarget.recordCount > 0 && (
                    <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] text-blue-600 dark:text-blue-400 tabular-nums">
                      已有 {deleteTarget.recordCount} 条记录
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={acting}
                onClick={() => setDeleteTarget(null)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-2 text-[11px] text-[var(--text-muted)]">
              本操作仅作用于本插件统计面板，不会修改 AstrBot 主程序中的 Provider 模型配置。
            </p>

            <div className="mt-3.5 space-y-2.5">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                  deleteAction === "hide"
                    ? "border-blue-500/50 bg-blue-500/[0.06]"
                    : "border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]/60"
                }`}
              >
                <input
                  type="radio"
                  name="modelDeleteAction"
                  checked={deleteAction === "hide"}
                  onChange={() => {
                    setDeleteAction("hide");
                    setAlsoDeleteRecords(false);
                  }}
                  className="mt-0.5 accent-blue-600"
                />
                <div className="text-xs">
                  <div className="font-medium text-[var(--text-primary)]">
                    仅从列表隐藏（推荐）
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    从单价列表移出，保留已有单价与历史消费记录，历史账单金额不受影响，随时可从「已隐藏」恢复。
                  </div>
                </div>
              </label>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                  deleteAction === "delete"
                    ? "border-rose-500/50 bg-rose-500/[0.05]"
                    : "border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]/60"
                }`}
              >
                <input
                  type="radio"
                  name="modelDeleteAction"
                  checked={deleteAction === "delete"}
                  onChange={() => setDeleteAction("delete")}
                  className="mt-0.5 accent-rose-600"
                />
                <div className="flex-1 text-xs">
                  <div className="font-medium text-[var(--text-primary)]">
                    删除单价配置
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    清除该模型的单价与分时规则（若仍在 AstrBot 配置中或保留了记录，将同步从列表隐藏）。
                  </div>
                </div>
              </label>

              {deleteAction === "delete" && deleteTarget.recordCount > 0 && (
                <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 p-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={alsoDeleteRecords}
                      onChange={(e) => setAlsoDeleteRecords(e.target.checked)}
                      className="rounded accent-rose-600"
                    />
                    <span className="font-medium text-rose-600 dark:text-rose-400">
                      同时删除该模型的 {deleteTarget.recordCount} 条历史消费记录（不可恢复）
                    </span>
                  </label>
                  {!alsoDeleteRecords && (
                    <div className="flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        保留消费记录但删除单价后，历史记录会变为「未定价 (￥0)」。如需保持历史账单准确，建议选择上方「仅从列表隐藏」。
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={acting}
                onClick={() => setDeleteTarget(null)}
                className="h-8 rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={acting}
                onClick={handleConfirmModelAction}
                className={`h-8 rounded-lg px-3.5 text-xs font-medium text-white disabled:opacity-50 transition-colors ${
                  deleteAction === "delete"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-blue-600 hover:bg-blue-700"
                }`}
              >
                {acting
                  ? "处理中…"
                  : deleteAction === "hide"
                    ? "确认隐藏"
                    : alsoDeleteRecords
                      ? "确认删除单价与记录"
                      : "确认删除单价"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
