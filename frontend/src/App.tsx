import { useCallback, useEffect, useState } from "react";
import { DetailDrawer } from "./components/DetailDrawer";
import { TopBar } from "./components/TopBar";
import {
  apiGet,
  apiPost,
  createDevMockBridge,
  waitForBridge,
  type PluginBridge,
} from "./lib/bridge";
import type {
  AllocationMode,
  CurrencyCode,
  ModelActionPayload,
  ModelActionResult,
  PluginFilterMode,
  PluginsResponse,
  PriceRule,
  PricingResponse,
  RecordsResponse,
  SourceTypeFilter,
  SummaryResponse,
  TabKey,
  TimeRangeKey,
  TurnRecordDetail,
} from "./lib/types";
import { OverviewView } from "./views/OverviewView";
import { PluginsView } from "./views/PluginsView";
import { PricingView } from "./views/PricingView";
import { RecordsView } from "./views/RecordsView";

export function App() {
  const [bridge, setBridge] = useState<PluginBridge | null>(null);
  const [isDevMock, setIsDevMock] = useState(false);
  const [isDark, setIsDark] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false
      : false,
  );
  const [activeTab, setActiveTab] = useState<TabKey>("overview");
  const [range, setRange] = useState<TimeRangeKey>("7d");
  const [currency, setCurrency] = useState<CurrencyCode>("CNY");
  const [usdToCny, setUsdToCny] = useState<number>(7.2);
  const [includeBackground, setIncludeBackground] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [pluginsData, setPluginsData] = useState<PluginsResponse | null>(null);
  const [records, setRecords] = useState<RecordsResponse | null>(null);
  const [pricing, setPricing] = useState<PricingResponse | null>(null);

  // Plugins tab filters
  const [pluginMode, setPluginMode] = useState<PluginFilterMode>("all");
  const [selectedPlugin, setSelectedPlugin] = useState("");
  const [pluginPage, setPluginPage] = useState(1);

  // Records filters
  const [modelFilter, setModelFilter] = useState("");
  const [umoFilter, setUmoFilter] = useState("");
  const [sourceTypeFilter, setSourceTypeFilter] = useState<SourceTypeFilter>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);

  // Drawer state
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TurnRecordDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Sync dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDark);
  }, [isDark]);

  // Connect AstrBot Plugin Bridge (or DEV mock)
  useEffect(() => {
    let mounted = true;
    (async () => {
      let b = await waitForBridge(import.meta.env.DEV ? 300 : 4000);
      if (!b && import.meta.env.DEV) {
        b = createDevMockBridge();
        if (mounted) setIsDevMock(true);
      }
      if (!b || !mounted) return;
      try {
        const ctx = await b.ready();
        const initialCtx = ctx || b.getContext?.();
        if (initialCtx && typeof initialCtx.isDark === "boolean") {
          setIsDark(initialCtx.isDark);
        }
        b.onContext?.((nextCtx) => {
          if (typeof nextCtx.isDark === "boolean") {
            setIsDark(nextCtx.isDark);
          }
        });
      } catch {
        // Proceed with bridge even if context hook throws
      }
      if (mounted) setBridge(b);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const loadSummary = useCallback(
    async (b: PluginBridge, r: TimeRangeKey, incBg: boolean) => {
      const res = await apiGet<SummaryResponse>(b, "summary", {
        range: r,
        include_bg: incBg ? "1" : "0",
      });
      setSummary(res);
      setCurrency((prev) => prev || res.currency);
      if (res.usd_to_cny > 0) setUsdToCny(res.usd_to_cny);
      return res;
    },
    [],
  );

  const loadPlugins = useCallback(
    async (b: PluginBridge, r: TimeRangeKey, m: PluginFilterMode, plug: string, p: number) => {
      const res = await apiGet<PluginsResponse>(b, "plugins", {
        range: r,
        mode: m,
        plugin: plug,
        page: p,
        page_size: 20,
      });
      setPluginsData(res);
      return res;
    },
    [],
  );

  const loadRecords = useCallback(
    async (
      b: PluginBridge,
      r: TimeRangeKey,
      m: string,
      u: string,
      src: SourceTypeFilter,
      q: string,
      p: number,
      incBg: boolean,
    ) => {
      const res = await apiGet<RecordsResponse>(b, "records", {
        range: r,
        model: m,
        umo: u,
        source_type: src,
        q,
        page: p,
        page_size: 25,
        include_bg: incBg ? "1" : "0",
      });
      setRecords(res);
      return res;
    },
    [],
  );

  const loadPricing = useCallback(async (b: PluginBridge) => {
    const res = await apiGet<PricingResponse>(b, "pricing");
    setPricing(res);
    setCurrency(res.currency);
    if (res.usd_to_cny > 0) setUsdToCny(res.usd_to_cny);
    if (typeof res.include_background === "boolean") {
      setIncludeBackground(res.include_background);
    }
    return res;
  }, []);

  // Initial currency sync from backend pricing config
  useEffect(() => {
    if (!bridge) return;
    loadPricing(bridge).catch(() => {});
  }, [bridge, loadPricing]);

  // Load active view data
  const refreshActive = useCallback(async () => {
    if (!bridge) return;
    setLoading(true);
    setError(null);
    try {
      if (activeTab === "overview") {
        await loadSummary(bridge, range, includeBackground);
      } else if (activeTab === "plugins") {
        await loadPlugins(bridge, range, pluginMode, selectedPlugin, pluginPage);
      } else if (activeTab === "records") {
        await loadRecords(
          bridge,
          range,
          modelFilter,
          umoFilter,
          sourceTypeFilter,
          searchQuery,
          page,
          includeBackground,
        );
      } else {
        await loadPricing(bridge);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [
    bridge,
    activeTab,
    range,
    includeBackground,
    pluginMode,
    selectedPlugin,
    pluginPage,
    modelFilter,
    umoFilter,
    sourceTypeFilter,
    searchQuery,
    page,
    loadSummary,
    loadPlugins,
    loadRecords,
    loadPricing,
  ]);

  useEffect(() => {
    refreshActive();
  }, [refreshActive]);

  // Open Detail Drawer
  const handleSelectRecord = async (id: number) => {
    if (!bridge) return;
    setSelectedId(id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const d = await apiGet<TurnRecordDetail>(bridge, `records/${id}`);
      setDetail(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSelectedId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleSavePricing = async (payload: {
    currency: CurrencyCode;
    usd_to_cny: number;
    retain_days: number;
    record_prompt_preview: boolean;
    allocation_mode: AllocationMode;
    include_background: boolean;
    hidden_models?: string[];
    custom_pricing: Record<string, PriceRule>;
  }) => {
    if (!bridge) return;
    await apiPost(bridge, "pricing", payload);
    setCurrency(payload.currency);
    setUsdToCny(payload.usd_to_cny);
    setIncludeBackground(payload.include_background);
    await loadPricing(bridge);
  };

  const handleModelAction = async (payload: ModelActionPayload): Promise<ModelActionResult> => {
    if (!bridge) {
      return { model: payload.model, action: payload.action, deleted_records: 0, hidden_models: [] };
    }
    const res = await apiPost<ModelActionResult>(bridge, "models/delete", payload);
    await loadPricing(bridge);
    return res;
  };

  const handleToggleBackground = async () => {
    const next = !includeBackground;
    setIncludeBackground(next);
    setPage(1);
    if (!bridge) return;
    try {
      await apiPost(bridge, "pricing", { include_background: next });
    } catch {
      // Keep UI responsive even if persistence call fails transiently
    }
  };

  const handleExportCsv = async () => {
    if (!bridge) return;
    try {
      const res = await apiGet<{ filename: string; csv: string; count: number }>(
        bridge,
        "records/export",
        {
          range,
          model: modelFilter,
          umo: umoFilter,
          source_type: sourceTypeFilter,
          q: searchQuery,
          currency,
          include_bg: includeBackground ? "1" : "0",
        },
      );
      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.filename || "astrbot_token_cost.csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const handleClearRecords = async (): Promise<number> => {
    if (!bridge) return 0;
    try {
      const res = await apiPost<{ deleted: number }>(bridge, "records/clear", {
        confirm: true,
      });
      setSelectedId(null);
      setDetail(null);
      setPage(1);
      await Promise.all([
        loadSummary(bridge, range, includeBackground),
        loadRecords(
          bridge,
          range,
          modelFilter,
          umoFilter,
          sourceTypeFilter,
          searchQuery,
          1,
          includeBackground,
        ),
      ]);
      return res.deleted ?? 0;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        range={range}
        onRangeChange={(r) => {
          setRange(r);
          setPage(1);
          setPluginPage(1);
        }}
        currency={currency}
        onCurrencyToggle={() => setCurrency((c) => (c === "CNY" ? "USD" : "CNY"))}
        isDark={isDark}
        onThemeToggle={() => setIsDark((d) => !d)}
        loading={loading}
        onRefresh={refreshActive}
        includeBackground={includeBackground}
        onToggleBackground={handleToggleBackground}
        isDevMock={isDevMock}
        version={summary?.plugin_version || "2.4.0"}
      />

      <main className="mx-auto max-w-[1380px] px-4 py-5 sm:px-6">
        {error && (
          <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </div>
        )}

        {activeTab === "overview" && (
          <OverviewView
            data={summary}
            currency={currency}
            usdToCny={usdToCny}
            onDrillModel={(m) => {
              setModelFilter(m);
              setUmoFilter("");
              setSourceTypeFilter("");
              setPage(1);
              setActiveTab("records");
            }}
            onDrillSession={(u) => {
              setUmoFilter(u);
              setModelFilter("");
              setSourceTypeFilter("");
              setPage(1);
              setActiveTab("records");
            }}
            onDrillPlugin={(pname) => {
              setSelectedPlugin(pname);
              setPluginPage(1);
              setActiveTab("plugins");
            }}
          />
        )}

        {activeTab === "plugins" && (
          <PluginsView
            data={pluginsData}
            loading={loading}
            currency={currency}
            usdToCny={usdToCny}
            mode={pluginMode}
            selectedPlugin={selectedPlugin}
            page={pluginPage}
            onModeChange={(m) => {
              setPluginMode(m);
              setPluginPage(1);
            }}
            onSelectPlugin={(pname) => {
              setSelectedPlugin(pname);
              setPluginPage(1);
            }}
            onPageChange={setPluginPage}
            onSelectRecord={handleSelectRecord}
          />
        )}

        {activeTab === "records" && (
          <RecordsView
            data={records}
            loading={loading}
            currency={currency}
            usdToCny={usdToCny}
            modelFilter={modelFilter}
            umoFilter={umoFilter}
            sourceTypeFilter={sourceTypeFilter}
            searchQuery={searchQuery}
            page={page}
            onModelFilterChange={(m) => {
              setModelFilter(m);
              setPage(1);
            }}
            onUmoFilterChange={(u) => {
              setUmoFilter(u);
              setPage(1);
            }}
            onSourceTypeFilterChange={(s) => {
              setSourceTypeFilter(s);
              setPage(1);
            }}
            onSearchChange={(q) => {
              setSearchQuery(q);
              setPage(1);
            }}
            onClearFilters={() => {
              setModelFilter("");
              setUmoFilter("");
              setSourceTypeFilter("");
              setSearchQuery("");
              setPage(1);
            }}
            onPageChange={setPage}
            onSelectRecord={handleSelectRecord}
            onGoToSettings={() => setActiveTab("pricing")}
            onExportCsv={handleExportCsv}
            onClearRecords={handleClearRecords}
          />
        )}

        {activeTab === "pricing" && (
          <PricingView data={pricing} onSave={handleSavePricing} onModelAction={handleModelAction} />
        )}
      </main>

      <DetailDrawer
        detail={selectedId !== null ? detail : null}
        loading={selectedId !== null && detailLoading}
        onClose={() => {
          setSelectedId(null);
          setDetail(null);
        }}
        currency={currency}
        usdToCny={usdToCny}
      />
    </div>
  );
}

export default App;
