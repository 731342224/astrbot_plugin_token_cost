export type CurrencyCode = "CNY" | "USD";
export type TimeRangeKey = "today" | "7d" | "30d" | "month" | "all";
export type TabKey = "overview" | "plugins" | "records" | "pricing";
export type AllocationMode = "prefix_cache" | "proportional";
export type PluginFilterMode = "all" | "injected" | "background";
export type SourceTypeFilter = "" | "chat" | "chat_tool" | "background";

export type BreakdownDimensionKey =
  | "user_text"
  | "user_media"
  | "knowledge_base"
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
  | "injected_prompt"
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
    description: "本轮用户原始发送的文字 Prompt",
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
    key: "knowledge_base",
    label: "知识库检索 (RAG)",
    shortLabel: "知识库",
    group: "input",
    color: "#0EA5E9",
    description: "内置知识库检索片段与 KB 工具召回上下文",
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
    description: "插件注入前原有的 Persona 与框架系统上下文",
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
  { key: "injected_extra", label: "附加块 Extra", desc: "记忆、时间、搜索结果等附加内容块" },
  { key: "injected_system", label: "System 注入", desc: "插件向系统提示词追加的指令或规则" },
  { key: "injected_prompt", label: "Prompt 改写注入", desc: "插件直接向用户输入文本前后拼接的上下文" },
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

export interface PluginChannels {
  system: number;
  extra: number;
  prompt?: number;
  tools: number;
  history: number;
}

export interface PluginInjectionEntry {
  name: string;
  display_name: string;
  tokens: number;
  cost_usd: number | null;
  pct: number;
  channels: PluginChannels;
  background_calls?: number;
  background_tokens?: number;
}

export interface PluginSummaryStat {
  name: string;
  display_name: string;
  calls: number;
  tokens: number;
  avg_tokens: number;
  cost_usd: number | null;
  avg_cost_usd: number | null;
  pct: number;
  share_of_plugins_pct: number;
  channels: PluginChannels;
  injected_calls?: number;
  injected_tokens?: number;
  injected_cost_usd?: number | null;
  background_calls?: number;
  background_tokens?: number;
  background_cost_usd?: number | null;
}

export interface PluginTurnItem {
  id: number;
  created_at: string;
  umo: string;
  session_label: string;
  model: string;
  prompt_preview: string;
  turn_total_tokens: number;
  turn_cost_usd: number | null;
  plugin_tokens: number;
  plugin_cost_usd: number | null;
  plugin_pct_of_turn: number;
  channels: PluginChannels;
  call_kind?: "injected" | "background";
  source_type?: "chat" | "chat_tool" | "background";
  matched_period?: MatchedPeriodInfo | null;
}

export interface PluginTrendPoint {
  bucket: string;
  label: string;
  total_dialogue_cost_usd: number;
  total_plugin_cost_usd: number;
  total_plugin_tokens: number;
  selected_plugin_cost_usd: number;
  selected_plugin_tokens: number;
  calls: number;
}

export interface PluginsResponse {
  range: TimeRangeKey;
  mode?: PluginFilterMode;
  currency: CurrencyCode;
  usd_to_cny: number;
  allocation_mode: AllocationMode;
  summary: {
    total_dialogue_cost_usd: number;
    total_dialogue_tokens: number;
    total_calls: number;
    plugin_total_cost_usd: number;
    plugin_total_tokens: number;
    plugin_share_pct: number;
    active_plugins_count: number;
    injected_cost_usd?: number;
    injected_tokens?: number;
    injected_calls?: number;
    background_cost_usd?: number;
    background_tokens?: number;
    background_calls?: number;
  };
  trend: PluginTrendPoint[];
  plugins: PluginSummaryStat[];
  selected_plugin: string;
  records: {
    items: PluginTurnItem[];
    total: number;
    page: number;
    page_size: number;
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
  chat_calls?: number;
  tool_calls?: number;
  background_calls?: number;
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
  record_prompt_preview?: boolean;
  allocation_mode?: AllocationMode;
  include_background?: boolean;
  stored_records_count?: number;
  background_records_count?: number;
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
  source_type?: "chat" | "chat_tool" | "background";
  caller_plugin?: string;
  caller_display_name?: string;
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
  include_background?: boolean;
  stored_records_count?: number;
  background_records_count?: number;
}

export interface TurnRecordDetail extends TurnRecordItem {
  provider_id: string;
  price_source: "custom" | "unpriced";
  matched_key: string | null;
  price_used: PriceRule | null;
  allocation_mode?: AllocationMode;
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
  record_prompt_preview: boolean;
  allocation_mode: AllocationMode;
  include_background: boolean;
  hidden_models?: string[];
  stored_records_count: number;
  background_records_count?: number;
  model_record_counts?: Record<string, number>;
  custom_pricing: Record<string, PriceRule>;
  configured_models: ConfiguredModelInfo[];
  observed_models: string[];
}

export interface ModelActionPayload {
  model: string;
  action: "hide" | "delete" | "restore";
  delete_records?: boolean;
  confirm?: boolean;
}

export interface ModelActionResult {
  model: string;
  action: "hide" | "delete" | "restore";
  deleted_records: number;
  hidden_models: string[];
}
