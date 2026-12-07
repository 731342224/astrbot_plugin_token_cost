export type CurrencyCode = "CNY" | "USD";
export type TimeRangeKey = "today" | "7d" | "30d" | "month" | "all";
export type TabKey = "overview" | "records" | "pricing";

export type BreakdownDimensionKey =
  | "user_text"
  | "user_media"
  | "plugin_injected"
  | "history_chat"
  | "history_tool"
  | "system_base"
  | "tools_base"
  | "output_reasoning"
  | "output_reply";

export type PluginSubDimensionKey =
  | "injected_system"
  | "injected_extra"
  | "injected_tools"
  | "injected_history";

export interface DimensionMeta {
  key: BreakdownDimensionKey;
  label: string;
  shortLabel: string;
  group: "input" | "output";
  color: string;
  description: string;
}

export const BREAKDOWN_META: DimensionMeta[] = [
  {
    key: "user_text",
    label: "用户文本输入",
    shortLabel: "用户输入",
    group: "input",
    color: "#3B82F6",
    description: "本轮发送的文字 Prompt",
  },
  {
    key: "user_media",
    label: "用户多模态媒体",
    shortLabel: "图片/音频",
    group: "input",
    color: "#06B6D4",
    description: "本轮附带的图片与音频输入开销",
  },
  {
    key: "plugin_injected",
    label: "插件额外注入",
    shortLabel: "插件注入",
    group: "input",
    color: "#8B5CF6",
    description: "请求发出前所有插件动态追加的增量上下文",
  },
  {
    key: "history_chat",
    label: "历史对话消息",
    shortLabel: "历史对话",
    group: "input",
    color: "#10B981",
    description: "多轮上下文中累积的聊天消息记录",
  },
  {
    key: "history_tool",
    label: "历史工具调用/结果",
    shortLabel: "历史工具",
    group: "input",
    color: "#14B8A6",
    description: "上下文中保留的历史 Function Call 与返回结果",
  },
  {
    key: "system_base",
    label: "基础人设/系统提示",
    shortLabel: "基础人设",
    group: "input",
    color: "#64748B",
    description: "插件注入前原有的 Persona 与 System Prompt",
  },
  {
    key: "tools_base",
    label: "基础工具/MCP 定义",
    shortLabel: "工具定义",
    group: "input",
    color: "#F59E0B",
    description: "注册的函数工具与 MCP Schema 占用",
  },
  {
    key: "output_reasoning",
    label: "模型深度思考",
    shortLabel: "深度思考",
    group: "output",
    color: "#EC4899",
    description: "推理模型产生的 Thinking / Reasoning Token",
  },
  {
    key: "output_reply",
    label: "模型正式回复",
    shortLabel: "模型回复",
    group: "output",
    color: "#F97316",
    description: "最终向用户输出的正文回复",
  },
];

export const BREAKDOWN_META_MAP: Record<BreakdownDimensionKey, DimensionMeta> = Object.fromEntries(
  BREAKDOWN_META.map((m) => [m.key, m]),
) as Record<BreakdownDimensionKey, DimensionMeta>;

export const PLUGIN_SUB_META: Array<{
  key: PluginSubDimensionKey;
  label: string;
  desc: string;
}> = [
  { key: "injected_extra", label: "附加块 Extra", desc: "记忆、RAG 检索、时间、搜索结果等" },
  { key: "injected_system", label: "System 注入", desc: "插件向系统提示词追加的指令或规则" },
  { key: "injected_history", label: "历史上下文注入", desc: "插件额外改写或插入的历史消息" },
  { key: "injected_tools", label: "动态工具注入", desc: "插件临时挂载的工具/MCP Schema" },
];

export interface BreakdownItem {
  tokens: number;
  cost_usd: number | null;
  pct: number;
}

export interface TimePricingPeriod {
  id: string;
  name: string;
  start: string;
  end: string;
  weekdays?: number[];
  mode: "multiplier" | "override";
  multiplier?: number;
  input?: number;
  input_cached?: number;
  cache_creation?: number;
  output?: number;
}

export interface MatchedPeriodInfo {
  id?: string;
  name: string;
  start: string;
  end: string;
  weekdays?: number[];
  mode: "multiplier" | "override";
  multiplier?: number | null;
}

export interface ConfiguredModelInfo {
  model: string;
  provider_id: string;
  supplier: string;
}

export interface PluginInjectionEntry {
  name: string;
  display_name: string;
  tokens: number;
  cost_usd: number | null;
  pct: number;
  channels: {
    system: number;
    extra: number;
    tools: number;
    history: number;
  };
}

export interface KpiStats {
  cost_usd: number;
  cache_savings_usd: number;
  total_tokens: number;
  input_other: number;
  input_cached: number;
  cache_creation?: number;
  output_total: number;
  output_reasoning: number;
  calls: number;
  cache_hit_rate: number;
  avg_cost_usd: number;
  unpriced_calls: number;
}

export interface TrendPoint {
  bucket: string;
  label: string;
  cost_usd: number;
  input_other: number;
  input_cached: number;
  cache_creation?: number;
  output_total: number;
  calls: number;
}

export interface ModelStat {
  model: string;
  calls: number;
  input_other: number;
  input_cached: number;
  cache_creation?: number;
  output_total: number;
  total_tokens: number;
  cache_hit_rate: number;
  cost_usd: number;
  cache_savings_usd: number;
  share_pct: number;
  priced: boolean;
  price_source: "custom" | "unpriced";
  matched_key: string | null;
}

export interface SessionStat {
  umo: string;
  label: string;
  calls: number;
  total_tokens: number;
  cost_usd: number;
  share_pct: number;
  plugin_injected_tokens: number;
}

export interface SummaryResponse {
  range: TimeRangeKey;
  currency: CurrencyCode;
  usd_to_cny: number;
  retain_days?: number;
  stored_records_count?: number;
  plugin_version?: string;
  timezone: string;
  last_updated: string;
  kpis: KpiStats;
  prev_kpis: KpiStats;
  trend: TrendPoint[];
  global_breakdown: {
    attributed_calls: number;
    total_calls: number;
    dimensions: Record<BreakdownDimensionKey, BreakdownItem>;
    plugin_injected_sub: Record<PluginSubDimensionKey, BreakdownItem>;
    plugin_injected_by_plugin?: PluginInjectionEntry[];
  };
  models: ModelStat[];
  sessions: SessionStat[];
}

export interface RecordSegment {
  key: BreakdownDimensionKey;
  tokens: number;
  pct: number;
  cost_usd: number | null;
}

export interface TurnRecordItem {
  id: number;
  created_at: string;
  umo: string;
  session_label: string;
  model: string;
  prompt_preview: string;
  input_other: number;
  input_cached: number;
  cache_creation: number;
  input_total: number;
  output_total: number;
  output_reasoning: number;
  total_tokens: number;
  cache_hit_rate: number;
  cost_usd: number | null;
  cache_savings_usd: number;
  priced: boolean;
  matched_period?: MatchedPeriodInfo | null;
  has_attribution: boolean;
  is_native_legacy: boolean;
  source_type?: "chat" | "plugin_bg" | "legacy";
  agent_type?: string;
  plugin_injected_tokens: number;
  plugin_injected_cost_usd: number | null;
  segments: RecordSegment[];
}

export interface RecordsResponse {
  items: TurnRecordItem[];
  total: number;
  page: number;
  page_size: number;
  available_models: string[];
  available_sessions: Array<{ umo: string; label: string }>;
  currency: CurrencyCode;
  usd_to_cny: number;
  retain_days?: number;
  stored_records_count?: number;
}

export interface TurnRecordDetail extends TurnRecordItem {
  provider_id: string;
  price_source: "custom" | "unpriced";
  matched_key: string | null;
  price_used: PriceRule | null;
  breakdown: Record<BreakdownDimensionKey, BreakdownItem>;
  plugin_injected_sub: Record<PluginSubDimensionKey, BreakdownItem>;
  plugin_injected_by_plugin?: PluginInjectionEntry[];
  currency: CurrencyCode;
  usd_to_cny: number;
}

export interface PriceRule {
  input: number;
  input_cached: number;
  output: number;
  cache_creation?: number;
  currency?: CurrencyCode;
  periods?: TimePricingPeriod[];
}

export interface PricingResponse {
  currency: CurrencyCode;
  usd_to_cny: number;
  retain_days: number;
  stored_records_count: number;
  custom_pricing: Record<string, PriceRule>;
  configured_models: ConfiguredModelInfo[];
  observed_models: string[];
}
