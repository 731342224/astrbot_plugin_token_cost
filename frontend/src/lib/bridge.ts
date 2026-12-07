import type {
  BreakdownDimensionKey,
  CurrencyCode,
  PluginSubDimensionKey,
  PriceRule,
  PricingResponse,
  RecordsResponse,
  SummaryResponse,
  TimeRangeKey,
  TurnRecordDetail,
} from "./types";

export interface BridgeContext {
  isDark?: boolean;
  locale?: string;
  pluginName?: string;
  displayName?: string;
}

export interface PluginBridge {
  ready(): Promise<BridgeContext | void>;
  getContext?(): BridgeContext | null;
  onContext?(cb: (ctx: BridgeContext) => void): void;
  apiGet(endpoint: string, params?: Record<string, string | number>): Promise<unknown>;
  apiPost(endpoint: string, body?: unknown): Promise<unknown>;
}

declare global {
  interface Window {
    AstrBotPluginView?: PluginBridge;
    AstrBotPluginPage?: PluginBridge;
  }
}

export function getNativeBridge(): PluginBridge | null {
  if (typeof window === "undefined") return null;
  return window.AstrBotPluginView ?? window.AstrBotPluginPage ?? null;
}

export async function waitForBridge(timeoutMs = 4000): Promise<PluginBridge | null> {
  const existing = getNativeBridge();
  if (existing) return existing;
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = window.setInterval(() => {
      const b = getNativeBridge();
      if (b) {
        window.clearInterval(timer);
        resolve(b);
      } else if (Date.now() - start >= timeoutMs) {
        window.clearInterval(timer);
        resolve(null);
      }
    }, 50);
  });
}

function unwrapEnvelope<T>(raw: unknown): T {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("success" in obj) {
      if (obj.success === false) {
        throw new Error(String(obj.error || "接口返回错误"));
      }
      return obj.data as T;
    }
    if ("status" in obj && "data" in obj) {
      return obj.data as T;
    }
  }
  return raw as T;
}

export async function apiGet<T>(
  bridge: PluginBridge,
  endpoint: string,
  params?: Record<string, string | number>,
): Promise<T> {
  const cleanParams: Record<string, string | number> = {};
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        cleanParams[k] = v;
      }
    }
  }
  const raw = await bridge.apiGet(endpoint, cleanParams);
  return unwrapEnvelope<T>(raw);
}

export async function apiPost<T>(
  bridge: PluginBridge,
  endpoint: string,
  body?: unknown,
): Promise<T> {
  const raw = await bridge.apiPost(endpoint, body);
  return unwrapEnvelope<T>(raw);
}

// ---------- Rich realistic DEV mock for local `npm run dev` preview ----------

const mockState: {
  currency: CurrencyCode;
  usd_to_cny: number;
  retain_days: number;
  custom_pricing: Record<string, PriceRule>;
} = {
  currency: "CNY",
  usd_to_cny: 7.2,
  retain_days: 60,
  custom_pricing: {
    "deepseek-chat": {
      input: 2.0,
      input_cached: 0.2,
      output: 3.0,
      currency: "CNY",
      periods: [
        {
          id: "ds_night",
          name: "周末全天折扣",
          start: "00:00",
          end: "00:00",
          weekdays: [6, 7],
          mode: "multiplier",
          multiplier: 0.5,
        },
      ],
    },
    "claude-sonnet-4.6": {
      input: 3.0,
      input_cached: 0.3,
      cache_creation: 3.75,
      output: 15.0,
      currency: "USD",
    },
  },
};

const MOCK_RECORDS: TurnRecordDetail[] = [
  {
    id: 108,
    created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
    umo: "aiocqhttp:GroupMessage:884210394",
    session_label: "aiocqhttp · 群聊 (8842…0394)",
    provider_id: "anthropic_main",
    model: "claude-sonnet-4.6",
    prompt_preview: "帮我总结一下今天群里关于新版本插件兼容性的讨论重点",
    input_other: 4120,
    input_cached: 12400,
    cache_creation: 640,
    input_total: 17160,
    output_total: 1480,
    output_reasoning: 420,
    total_tokens: 18640,
    cache_hit_rate: 72.26,
    cost_usd: 0.04068,
    cache_savings_usd: 0.03348,
    priced: true,
    price_source: "custom",
    matched_key: "claude-sonnet-4.6",
    price_used: {
      input: 3.0,
      input_cached: 0.3,
      cache_creation: 3.75,
      output: 15.0,
      currency: "USD",
    },
    has_attribution: true,
    is_native_legacy: false,
    source_type: "chat",
    plugin_injected_tokens: 3940,
    plugin_injected_cost_usd: 0.003835,
    currency: "CNY",
    usd_to_cny: 7.2,
    breakdown: {
      user_text: { tokens: 120, cost_usd: 0.000117, pct: 0.67 },
      user_media: { tokens: 0, cost_usd: 0, pct: 0 },
      plugin_injected: { tokens: 3940, cost_usd: 0.003835, pct: 21.89 },
      history_chat: { tokens: 7420, cost_usd: 0.007223, pct: 41.22 },
      history_tool: { tokens: 1480, cost_usd: 0.001441, pct: 8.22 },
      system_base: { tokens: 1620, cost_usd: 0.001577, pct: 9.0 },
      tools_base: { tokens: 1940, cost_usd: 0.001888, pct: 10.78 },
      output_reasoning: { tokens: 420, cost_usd: 0.0063, pct: 2.33 },
      output_reply: { tokens: 1060, cost_usd: 0.0159, pct: 5.89 },
    },
    plugin_injected_sub: {
      injected_extra: { tokens: 2450, cost_usd: 0.002385, pct: 13.61 },
      injected_system: { tokens: 780, cost_usd: 0.000759, pct: 4.33 },
      injected_history: { tokens: 430, cost_usd: 0.000419, pct: 2.39 },
      injected_tools: { tokens: 280, cost_usd: 0.000272, pct: 1.56 },
    },
    plugin_injected_by_plugin: [
      {
        name: "astrbot_plugin_memory",
        display_name: "长期记忆助手",
        tokens: 2210,
        cost_usd: 0.002151,
        pct: 11.86,
        channels: { system: 420, extra: 1520, tools: 0, history: 270 },
      },
      {
        name: "astrbot_plugin_knowledge_base",
        display_name: "知识库 RAG 检索",
        tokens: 1250,
        cost_usd: 0.001217,
        pct: 6.71,
        channels: { system: 0, extra: 930, tools: 160, history: 160 },
      },
      {
        name: "astrbot_plugin_context_time",
        display_name: "群聊时间与环境增强",
        tokens: 480,
        cost_usd: 0.000467,
        pct: 2.58,
        channels: { system: 360, extra: 0, tools: 120, history: 0 },
      },
    ],
    segments: [],
  },
  {
    id: 107,
    created_at: new Date(Date.now() - 34 * 60 * 1000).toISOString(),
    umo: "aiocqhttp:FriendMessage:209418372",
    session_label: "aiocqhttp · 私聊 (2094…8372)",
    provider_id: "deepseek_api",
    model: "deepseek-reasoner",
    prompt_preview: "对比一下 AstrBot 4.30 的 Plugin View 和旧版 pages 区别",
    input_other: 1850,
    input_cached: 5120,
    cache_creation: 0,
    input_total: 6970,
    output_total: 2640,
    output_reasoning: 1680,
    total_tokens: 9610,
    cache_hit_rate: 73.46,
    cost_usd: 0.00177,
    cache_savings_usd: 0.00129,
    priced: true,
    price_source: "custom",
    matched_key: "deepseek-reasoner",
    matched_period: {
      id: "ds_night",
      name: "周末全天折扣",
      start: "00:00",
      end: "00:00",
      weekdays: [6, 7],
      mode: "multiplier",
      multiplier: 0.5,
    },
    price_used: { input: 0.28, input_cached: 0.028, output: 0.42, currency: "USD" },
    has_attribution: true,
    is_native_legacy: false,
    plugin_injected_tokens: 1620,
    plugin_injected_cost_usd: 0.000154,
    currency: "CNY",
    usd_to_cny: 7.2,
    breakdown: {
      user_text: { tokens: 95, cost_usd: 0.000009, pct: 0.99 },
      user_media: { tokens: 0, cost_usd: 0, pct: 0 },
      plugin_injected: { tokens: 1620, cost_usd: 0.000154, pct: 16.86 },
      history_chat: { tokens: 2840, cost_usd: 0.000269, pct: 29.55 },
      history_tool: { tokens: 560, cost_usd: 0.000053, pct: 5.83 },
      system_base: { tokens: 1105, cost_usd: 0.000105, pct: 11.5 },
      tools_base: { tokens: 750, cost_usd: 0.000071, pct: 7.8 },
      output_reasoning: { tokens: 1680, cost_usd: 0.000706, pct: 17.48 },
      output_reply: { tokens: 960, cost_usd: 0.000403, pct: 9.99 },
    },
    plugin_injected_sub: {
      injected_extra: { tokens: 1120, cost_usd: 0.000106, pct: 11.65 },
      injected_system: { tokens: 340, cost_usd: 0.000032, pct: 3.54 },
      injected_history: { tokens: 160, cost_usd: 0.000016, pct: 1.66 },
      injected_tools: { tokens: 0, cost_usd: 0, pct: 0 },
    },
    segments: [],
  },
  {
    id: 106,
    created_at: new Date(Date.now() - 95 * 60 * 1000).toISOString(),
    umo: "telegram:GroupMessage:-1002394812",
    session_label: "telegram · 群聊 (-100…4812)",
    provider_id: "openai_main",
    model: "gpt-5-mini",
    prompt_preview: "[图片] 看下这张报错截图是什么原因导致的？",
    input_other: 2340,
    input_cached: 6400,
    cache_creation: 0,
    input_total: 8740,
    output_total: 740,
    output_reasoning: 180,
    total_tokens: 9480,
    cache_hit_rate: 73.23,
    cost_usd: 0.002225,
    cache_savings_usd: 0.00144,
    priced: true,
    price_source: "custom",
    matched_key: "gpt-5-mini",
    price_used: { input: 0.25, input_cached: 0.025, output: 2.0, currency: "USD" },
    has_attribution: true,
    is_native_legacy: false,
    plugin_injected_tokens: 1890,
    plugin_injected_cost_usd: 0.000161,
    currency: "CNY",
    usd_to_cny: 7.2,
    breakdown: {
      user_text: { tokens: 65, cost_usd: 0.000006, pct: 0.69 },
      user_media: { tokens: 850, cost_usd: 0.000072, pct: 8.97 },
      plugin_injected: { tokens: 1890, cost_usd: 0.000161, pct: 19.94 },
      history_chat: { tokens: 3420, cost_usd: 0.000292, pct: 36.08 },
      history_tool: { tokens: 415, cost_usd: 0.000035, pct: 4.38 },
      system_base: { tokens: 1200, cost_usd: 0.000102, pct: 12.66 },
      tools_base: { tokens: 900, cost_usd: 0.000077, pct: 9.49 },
      output_reasoning: { tokens: 180, cost_usd: 0.00036, pct: 1.9 },
      output_reply: { tokens: 560, cost_usd: 0.00112, pct: 5.91 },
    },
    plugin_injected_sub: {
      injected_extra: { tokens: 1240, cost_usd: 0.000106, pct: 13.08 },
      injected_system: { tokens: 450, cost_usd: 0.000038, pct: 4.75 },
      injected_history: { tokens: 0, cost_usd: 0, pct: 0 },
      injected_tools: { tokens: 200, cost_usd: 0.000017, pct: 2.11 },
    },
    segments: [],
  },
  {
    id: 105,
    created_at: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
    umo: "aiocqhttp:GroupMessage:884210394",
    session_label: "aiocqhttp · 群聊 (8842…0394)",
    provider_id: "google_gemini",
    model: "gemini-2.5-flash",
    prompt_preview: "帮我查一下今晚上海天气以及明早出门需要带伞吗",
    input_other: 1920,
    input_cached: 3200,
    cache_creation: 0,
    input_total: 5120,
    output_total: 510,
    output_reasoning: 110,
    total_tokens: 5630,
    cache_hit_rate: 62.5,
    cost_usd: 0.001947,
    cache_savings_usd: 0.000864,
    priced: true,
    price_source: "custom",
    matched_key: "gemini-2.5-flash",
    price_used: { input: 0.3, input_cached: 0.03, output: 2.5, currency: "USD" },
    has_attribution: true,
    is_native_legacy: false,
    source_type: "chat",
    plugin_injected_tokens: 1340,
    plugin_injected_cost_usd: 0.000176,
    currency: "CNY",
    usd_to_cny: 7.2,
    breakdown: {
      user_text: { tokens: 70, cost_usd: 0.000009, pct: 1.24 },
      user_media: { tokens: 0, cost_usd: 0, pct: 0 },
      plugin_injected: { tokens: 1340, cost_usd: 0.000176, pct: 23.8 },
      history_chat: { tokens: 1760, cost_usd: 0.000231, pct: 31.26 },
      history_tool: { tokens: 620, cost_usd: 0.000081, pct: 11.01 },
      system_base: { tokens: 830, cost_usd: 0.000109, pct: 14.74 },
      tools_base: { tokens: 500, cost_usd: 0.000066, pct: 8.88 },
      output_reasoning: { tokens: 110, cost_usd: 0.000275, pct: 1.95 },
      output_reply: { tokens: 400, cost_usd: 0.001, pct: 7.1 },
    },
    plugin_injected_sub: {
      injected_extra: { tokens: 820, cost_usd: 0.000108, pct: 14.56 },
      injected_system: { tokens: 260, cost_usd: 0.000034, pct: 4.62 },
      injected_history: { tokens: 120, cost_usd: 0.000016, pct: 2.13 },
      injected_tools: { tokens: 140, cost_usd: 0.000018, pct: 2.49 },
    },
    segments: [],
  },
  {
    id: -19,
    created_at: new Date(Date.now() - 5 * 3600 * 1000).toISOString(),
    umo: "aiocqhttp:GroupMessage:884210394",
    session_label: "aiocqhttp · 群聊 (8842…0394)",
    provider_id: "deepseek_main",
    model: "deepseek-chat",
    prompt_preview: "",
    input_other: 2200,
    input_cached: 800,
    cache_creation: 0,
    input_total: 3000,
    output_total: 420,
    output_reasoning: 0,
    total_tokens: 3420,
    cache_hit_rate: 26.67,
    cost_usd: 0.000808,
    cache_savings_usd: 0.0002,
    priced: true,
    price_source: "custom",
    matched_key: "deepseek-chat",
    price_used: { input: 2.0, input_cached: 0.2, output: 3.0, currency: "CNY" },
    has_attribution: false,
    is_native_legacy: false,
    source_type: "plugin_bg",
    agent_type: "memory_summarizer",
    plugin_injected_tokens: 0,
    plugin_injected_cost_usd: null,
    currency: "CNY",
    usd_to_cny: 7.2,
    breakdown: {
      user_text: { tokens: 0, cost_usd: 0, pct: 0 },
      user_media: { tokens: 0, cost_usd: 0, pct: 0 },
      plugin_injected: { tokens: 0, cost_usd: 0, pct: 0 },
      history_chat: { tokens: 0, cost_usd: 0, pct: 0 },
      history_tool: { tokens: 0, cost_usd: 0, pct: 0 },
      system_base: { tokens: 0, cost_usd: 0, pct: 0 },
      tools_base: { tokens: 0, cost_usd: 0, pct: 0 },
      output_reasoning: { tokens: 0, cost_usd: 0, pct: 0 },
      output_reply: { tokens: 420, cost_usd: 0.000175, pct: 12.28 },
    },
    plugin_injected_sub: {
      injected_extra: { tokens: 0, cost_usd: 0, pct: 0 },
      injected_system: { tokens: 0, cost_usd: 0, pct: 0 },
      injected_history: { tokens: 0, cost_usd: 0, pct: 0 },
      injected_tools: { tokens: 0, cost_usd: 0, pct: 0 },
    },
    segments: [],
  },
];

for (const rec of MOCK_RECORDS) {
  rec.segments = (Object.keys(rec.breakdown) as BreakdownDimensionKey[])
    .filter((k) => rec.breakdown[k].tokens > 0)
    .map((k) => ({
      key: k,
      tokens: rec.breakdown[k].tokens,
      pct: rec.breakdown[k].pct,
      cost_usd: rec.breakdown[k].cost_usd,
    }));
}

export function createDevMockBridge(): PluginBridge {
  return {
    async ready() {
      return { isDark: false, locale: "zh-CN", displayName: "Token 花费面板 (DEV Preview)" };
    },
    getContext: () => ({ isDark: false, locale: "zh-CN" }),
    onContext: () => {},
    async apiGet(endpoint: string, params?: Record<string, string | number>) {
      if (endpoint === "summary") {
        const range = (String(params?.range || "7d") as TimeRangeKey) || "7d";
        const trend =
          range === "today"
            ? [
                { bucket: "09:00", label: "09:00", cost_usd: 0.014, input_other: 4200, input_cached: 8100, output_total: 1200, calls: 4 },
                { bucket: "10:00", label: "10:00", cost_usd: 0.042, input_other: 9100, input_cached: 24500, output_total: 4100, calls: 7 },
                { bucket: "11:00", label: "11:00", cost_usd: 0.029, input_other: 6300, input_cached: 14900, output_total: 2300, calls: 5 },
                { bucket: "14:00", label: "14:00", cost_usd: 0.068, input_other: 12400, input_cached: 38200, output_total: 5900, calls: 11 },
                { bucket: "16:00", label: "16:00", cost_usd: 0.051, input_other: 8400, input_cached: 27100, output_total: 3900, calls: 8 },
              ]
            : [
                { bucket: "12-01", label: "12-01", cost_usd: 0.19, input_other: 32000, input_cached: 74000, output_total: 14200, calls: 24 },
                { bucket: "12-02", label: "12-02", cost_usd: 0.27, input_other: 41000, input_cached: 98000, output_total: 18600, calls: 31 },
                { bucket: "12-03", label: "12-03", cost_usd: 0.22, input_other: 36500, input_cached: 82000, output_total: 15100, calls: 26 },
                { bucket: "12-04", label: "12-04", cost_usd: 0.34, input_other: 51200, input_cached: 126000, output_total: 22900, calls: 39 },
                { bucket: "12-05", label: "12-05", cost_usd: 0.29, input_other: 44000, input_cached: 109000, output_total: 19400, calls: 34 },
                { bucket: "12-06", label: "12-06", cost_usd: 0.38, input_other: 58900, input_cached: 141000, output_total: 25100, calls: 42 },
                { bucket: "12-07", label: "12-07", cost_usd: 0.21, input_other: 31800, input_cached: 89000, output_total: 15700, calls: 27 },
              ];
        const dims: Record<BreakdownDimensionKey, { tokens: number; cost_usd: number; pct: number }> = {
          user_text: { tokens: 12400, cost_usd: 0.042, pct: 2.2 },
          user_media: { tokens: 29800, cost_usd: 0.114, pct: 6.0 },
          plugin_injected: { tokens: 228000, cost_usd: 0.418, pct: 22.0 },
          history_chat: { tokens: 382000, cost_usd: 0.684, pct: 36.0 },
          history_tool: { tokens: 71000, cost_usd: 0.133, pct: 7.0 },
          system_base: { tokens: 96000, cost_usd: 0.171, pct: 9.0 },
          tools_base: { tokens: 85000, cost_usd: 0.152, pct: 8.0 },
          output_reasoning: { tokens: 49200, cost_usd: 0.076, pct: 4.0 },
          output_reply: { tokens: 81800, cost_usd: 0.11, pct: 5.8 },
        };
        const sub: Record<PluginSubDimensionKey, { tokens: number; cost_usd: number; pct: number }> = {
          injected_extra: { tokens: 141000, cost_usd: 0.258, pct: 13.6 },
          injected_system: { tokens: 49000, cost_usd: 0.09, pct: 4.7 },
          injected_history: { tokens: 24000, cost_usd: 0.044, pct: 2.3 },
          injected_tools: { tokens: 14000, cost_usd: 0.026, pct: 1.4 },
        };
        const summary: SummaryResponse = {
          range,
          currency: mockState.currency,
          usd_to_cny: mockState.usd_to_cny,
          retain_days: mockState.retain_days,
          stored_records_count: 223,
          plugin_version: "1.5.0",
          timezone: "Asia/Shanghai",
          last_updated: new Date().toISOString(),
          kpis: {
            cost_usd: 1.9,
            cache_savings_usd: 1.42,
            total_tokens: 1145400,
            input_other: 295400,
            input_cached: 719000,
            output_total: 131000,
            output_reasoning: 49200,
            calls: 223,
            cache_hit_rate: 70.88,
            avg_cost_usd: 0.00852,
            unpriced_calls: 0,
          },
          prev_kpis: {
            cost_usd: 2.18,
            cache_savings_usd: 1.15,
            total_tokens: 1210000,
            input_other: 360000,
            input_cached: 690000,
            output_total: 160000,
            output_reasoning: 52000,
            calls: 241,
            cache_hit_rate: 65.71,
            avg_cost_usd: 0.00904,
            unpriced_calls: 0,
          },
          trend,
          global_breakdown: {
            attributed_calls: 223,
            total_calls: 223,
            dimensions: dims,
            plugin_injected_sub: sub,
            plugin_injected_by_plugin: [
              {
                name: "astrbot_plugin_mem",
                display_name: "长期记忆助手",
                tokens: 118000,
                cost_usd: 0.216,
                pct: 11.4,
                channels: { system: 0, extra: 118000, tools: 0, history: 0 },
              },
              {
                name: "astrbot_plugin_knowledge_base",
                display_name: "知识库 RAG",
                tokens: 64000,
                cost_usd: 0.118,
                pct: 6.2,
                channels: { system: 41000, extra: 23000, tools: 0, history: 0 },
              },
              {
                name: "astrbot_plugin_persona_plus",
                display_name: "人设强化插件",
                tokens: 32000,
                cost_usd: 0.058,
                pct: 3.1,
                channels: { system: 8000, extra: 0, tools: 0, history: 24000 },
              },
              {
                name: "astrbot_plugin_websearch",
                display_name: "MCP 网络搜索",
                tokens: 14000,
                cost_usd: 0.026,
                pct: 1.3,
                channels: { system: 0, extra: 0, tools: 14000, history: 0 },
              },
            ],
          },
          models: [
            { model: "claude-sonnet-4.6", calls: 64, input_other: 92000, input_cached: 310000, output_total: 42000, total_tokens: 444000, cache_hit_rate: 77.11, cost_usd: 1.24, cache_savings_usd: 0.98, share_pct: 65.26, priced: true, price_source: "custom", matched_key: "claude-sonnet-4.6" },
            { model: "gpt-5-mini", calls: 78, input_other: 84000, input_cached: 195000, output_total: 34000, total_tokens: 313000, cache_hit_rate: 69.89, cost_usd: 0.34, cache_savings_usd: 0.24, share_pct: 17.89, priced: true, price_source: "custom", matched_key: "gpt-5-mini" },
            { model: "gemini-2.5-flash", calls: 42, input_other: 61000, input_cached: 102000, output_total: 24000, total_tokens: 187000, cache_hit_rate: 62.58, cost_usd: 0.21, cache_savings_usd: 0.11, share_pct: 11.05, priced: true, price_source: "custom", matched_key: "gemini-2.5-flash" },
            { model: "deepseek-reasoner", calls: 39, input_other: 58400, input_cached: 112000, output_total: 31000, total_tokens: 201400, cache_hit_rate: 65.73, cost_usd: 0.11, cache_savings_usd: 0.09, share_pct: 5.79, priced: true, price_source: "custom", matched_key: "deepseek-reasoner" },
          ],
          sessions: [
            { umo: "aiocqhttp:GroupMessage:884210394", label: "aiocqhttp · 群聊 (8842…0394)", calls: 112, total_tokens: 612000, cost_usd: 1.12, share_pct: 58.95, plugin_injected_tokens: 138000 },
            { umo: "aiocqhttp:FriendMessage:209418372", label: "aiocqhttp · 私聊 (2094…8372)", calls: 68, total_tokens: 318000, cost_usd: 0.49, share_pct: 25.79, plugin_injected_tokens: 58000 },
            { umo: "telegram:GroupMessage:-1002394812", label: "telegram · 群聊 (-100…4812)", calls: 43, total_tokens: 215400, cost_usd: 0.29, share_pct: 15.26, plugin_injected_tokens: 32000 },
          ],
        };
        return { success: true, data: summary };
      }
      if (endpoint === "records") {
        const modelFilter = String(params?.model || "");
        const umoFilter = String(params?.umo || "");
        const q = String(params?.q || "").toLowerCase();
        const filtered = MOCK_RECORDS.filter((r) => {
          if (modelFilter && r.model !== modelFilter) return false;
          if (umoFilter && r.umo !== umoFilter) return false;
          if (q && !`${r.model} ${r.prompt_preview} ${r.session_label}`.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        });
        const resp: RecordsResponse = {
          items: filtered,
          total: filtered.length,
          page: 1,
          page_size: 25,
          available_models: Array.from(new Set(MOCK_RECORDS.map((r) => r.model))),
          available_sessions: Array.from(
            new Map(MOCK_RECORDS.map((r) => [r.umo, { umo: r.umo, label: r.session_label }])).values(),
          ),
          currency: mockState.currency,
          usd_to_cny: mockState.usd_to_cny,
          retain_days: mockState.retain_days,
          stored_records_count: 223,
        };
        return { success: true, data: resp };
      }
      if (endpoint === "records/export") {
        const modelFilter = String(params?.model || "");
        const umoFilter = String(params?.umo || "");
        const q = String(params?.q || "").toLowerCase();
        const curr = String(params?.currency || mockState.currency).toUpperCase() === "USD" ? "USD" : "CNY";
        const mul = curr === "CNY" ? mockState.usd_to_cny : 1;
        const filtered = MOCK_RECORDS.filter((r) => {
          if (modelFilter && r.model !== modelFilter) return false;
          if (umoFilter && r.umo !== umoFilter) return false;
          if (q && !`${r.model} ${r.prompt_preview} ${r.session_label}`.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        });
        const header = `ID,时间,会话,模型,总Token,总花费(${curr}),消息摘要`;
        const lines = filtered.map((r) =>
          [
            r.id,
            r.created_at,
            `"${r.session_label}"`,
            r.model,
            r.total_tokens,
            ((r.cost_usd ?? 0) * mul).toFixed(6),
            `"${r.prompt_preview.replace(/"/g, '""')}"`,
          ].join(","),
        );
        return {
          success: true,
          data: {
            filename: `astrbot_token_cost_mock.csv`,
            csv: `\ufeff${[header, ...lines].join("\n")}`,
            count: filtered.length,
          },
        };
      }
      if (endpoint.startsWith("records/")) {
        const id = Number(endpoint.split("/")[1]);
        const found = MOCK_RECORDS.find((r) => r.id === id) ?? MOCK_RECORDS[0];
        return { success: true, data: { ...found, currency: mockState.currency, usd_to_cny: mockState.usd_to_cny } };
      }
      if (endpoint === "pricing") {
        const resp: PricingResponse = {
          currency: mockState.currency,
          usd_to_cny: mockState.usd_to_cny,
          retain_days: mockState.retain_days,
          stored_records_count: 223,
          custom_pricing: mockState.custom_pricing,
          configured_models: [
            { model: "deepseek-chat", provider_id: "deepseek_main", supplier: "DeepSeek" },
            { model: "mimo-v2.6-pro", provider_id: "xiaomi_mimo", supplier: "Xiaomi" },
            { model: "claude-sonnet-4.6", provider_id: "anthropic_main", supplier: "Anthropic" },
          ],
          observed_models: ["claude-sonnet-4.6", "gpt-5-mini", "deepseek-reasoner", "gemini-2.5-flash"],
        };
        return { success: true, data: resp };
      }
      return { success: false, error: `Unknown endpoint ${endpoint}` };
    },
    async apiPost(endpoint: string, body?: unknown) {
      if (endpoint === "records/clear") {
        const b = body as { confirm?: boolean } | undefined;
        if (!b || b.confirm !== true) {
          return { success: false, error: "清空操作需要 confirm=true 二次确认" };
        }
        const count = MOCK_RECORDS.length;
        MOCK_RECORDS.splice(0, MOCK_RECORDS.length);
        return { success: true, data: { deleted: count } };
      }
      if (endpoint === "pricing" && body && typeof body === "object") {
        const b = body as Partial<PricingResponse>;
        if (b.currency === "CNY" || b.currency === "USD") mockState.currency = b.currency;
        if (typeof b.usd_to_cny === "number" && b.usd_to_cny > 0) mockState.usd_to_cny = b.usd_to_cny;
        if (typeof b.retain_days === "number" && b.retain_days >= 0) mockState.retain_days = b.retain_days;
        if (b.custom_pricing) mockState.custom_pricing = b.custom_pricing;
        return { success: true, data: { ...mockState } };
      }
      return { success: true, data: null };
    },
  };
}
