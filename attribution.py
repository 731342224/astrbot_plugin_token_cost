"""Full-chain LLM request context snapshot, plugin/KB attribution, and real-cost allocation."""

from __future__ import annotations

import json
from typing import Any

from .pricing import to_usd_price

IMAGE_TOKEN_EST = 300
AUDIO_TOKEN_EST = 250
MESSAGE_FRAMING_TOKENS = 4

# Ordered strictly from stable prefix to dynamic suffix for prompt-cache-aware cost allocation.
INPUT_DIMENSIONS = (
    "system_base",
    "tools_base",
    "history_chat",
    "history_tool",
    "knowledge_base",
    "plugin_injected",
    "user_text",
    "user_media",
)

PLUGIN_SUB_DIMENSIONS = (
    "injected_system",
    "injected_extra",
    "injected_prompt",
    "injected_tools",
    "injected_history",
)

PLUGIN_CHANNELS = ("system", "extra", "prompt", "tools", "history")

OUTPUT_DIMENSIONS = (
    "output_reasoning",
    "output_reply",
)

ALL_DIMENSIONS = INPUT_DIMENSIONS + OUTPUT_DIMENSIONS

_KB_TOOL_MARKERS = (
    "knowledge",
    "kb_",
    "_kb",
    "retrieve_knowledge",
    "rag_",
)
_KB_TEXT_MARKERS = (
    "知识库",
    "knowledge base",
    "<knowledge",
    "retrieve_knowledge",
    "[rag]",
    "知识库参考资料",
)


def _field(obj: Any, key: str, default: Any = None) -> Any:
    """Safely read an attribute or dict key."""
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _to_int(val: Any) -> int | None:
    try:
        n = int(val)
        return n if n >= 0 else None
    except (TypeError, ValueError, OverflowError):
        return None


def _is_kb_tool_name(name: str) -> bool:
    low = str(name or "").strip().lower()
    if not low:
        return False
    return any(marker in low for marker in _KB_TOOL_MARKERS)


def _is_kb_text(text: Any) -> bool:
    s = str(text or "").strip().lower()
    if not s:
        return False
    return any(marker in s for marker in _KB_TEXT_MARKERS)


def _part_text(part: Any) -> str:
    if part is None:
        return ""
    if isinstance(part, dict):
        return str(part.get("text") or part.get("think") or part.get("thinking") or "")
    return str(getattr(part, "text", None) or getattr(part, "think", None) or "")


def estimate_str_tokens(text: Any, *, structured: bool = False) -> int:
    """Estimate token count for text (CJK ~0.6/char, prose ASCII ~0.25/char, JSON ~0.34/char)."""
    if not text:
        return 0
    s = text if isinstance(text, str) else str(text)
    if not s:
        return 0
    cjk = 0
    for ch in s:
        if "\u4e00" <= ch <= "\u9fff" or "\u3000" <= ch <= "\u303f":
            cjk += 1
    other = len(s) - cjk
    ascii_coef = 0.34 if structured else 0.25
    return max(1, int(cjk * 0.6 + other * ascii_coef))


def estimate_content_tokens(content: Any) -> int:
    """Estimate tokens for message content (string or OpenAI multimodal list)."""
    if content is None:
        return 0
    if isinstance(content, str):
        return estimate_str_tokens(content)
    if isinstance(content, list):
        total = 0
        for part in content:
            total += estimate_part_tokens(part)
        return total
    return estimate_str_tokens(str(content))


def estimate_part_tokens(part: Any) -> int:
    """Estimate tokens for a ContentPart object or dict block."""
    if part is None:
        return 0
    if isinstance(part, dict):
        ptype = part.get("type")
        if ptype == "text":
            return estimate_str_tokens(part.get("text", ""))
        if ptype in ("think", "thinking"):
            return estimate_str_tokens(part.get("think", "") or part.get("thinking", ""))
        if ptype in ("image", "image_url"):
            return IMAGE_TOKEN_EST
        if ptype in ("audio", "audio_url", "input_audio"):
            return AUDIO_TOKEN_EST
        if "text" in part and isinstance(part.get("text"), str):
            return estimate_str_tokens(part["text"])
        return estimate_str_tokens(str(part)[:2000], structured=True)

    ptype = getattr(part, "type", None)
    if ptype == "text":
        return estimate_str_tokens(getattr(part, "text", "") or "")
    if ptype in ("think", "thinking"):
        return estimate_str_tokens(
            getattr(part, "think", None) or getattr(part, "thinking", "") or ""
        )
    if ptype in ("image", "image_url"):
        return IMAGE_TOKEN_EST
    if ptype in ("audio", "audio_url", "input_audio"):
        return AUDIO_TOKEN_EST
    text_attr = getattr(part, "text", None)
    if isinstance(text_attr, str):
        return estimate_str_tokens(text_attr)
    return estimate_str_tokens(str(part)[:2000], structured=True)


def estimate_tool_tokens(func_tool: Any) -> int:
    """Estimate tokens consumed by registered function/MCP tool definitions."""
    if func_tool is None:
        return 0
    tools = None
    for attr in ("func_list", "tools"):
        candidate = _field(func_tool, attr)
        if candidate is not None:
            tools = candidate
            break
    if tools is None and isinstance(func_tool, (list, tuple)):
        tools = func_tool
    if not tools:
        return 0

    total = 0
    iterable = tools.values() if isinstance(tools, dict) else tools
    for tool in iterable:
        try:
            if isinstance(tool, dict):
                total += estimate_str_tokens(json.dumps(tool, ensure_ascii=False), structured=True)
            else:
                name = str(getattr(tool, "name", "") or "")
                desc = str(getattr(tool, "description", "") or "")
                params = getattr(tool, "parameters", None)
                param_str = (
                    json.dumps(params, ensure_ascii=False)
                    if isinstance(params, (dict, list))
                    else str(params or "")
                )
                total += estimate_str_tokens(f"{name} {desc} {param_str}", structured=True)
        except Exception:
            total += estimate_str_tokens(str(tool)[:1000], structured=True)
    return total


def estimate_history_split(contexts: Any) -> tuple[int, int, int, int]:
    """Estimate tokens in history split into (history_chat, history_tool, history_system, history_kb)."""
    if not contexts:
        return 0, 0, 0, 0
    chat_tok = 0
    tool_tok = 0
    system_tok = 0
    kb_tok = 0
    kb_call_ids: set[str] = set()

    for msg in contexts:
        role = str(_field(msg, "role", "") or "").lower()
        content = _field(msg, "content")
        tool_calls = _field(msg, "tool_calls") or _field(msg, "function_call")
        tool_call_id = str(_field(msg, "tool_call_id") or "")
        tool_name = str(_field(msg, "name") or "")

        msg_tokens = estimate_content_tokens(content) + MESSAGE_FRAMING_TOKENS
        if role == "system":
            if _is_kb_text(content):
                kb_tok += msg_tokens
            else:
                system_tok += msg_tokens
            continue

        if tool_calls:
            calls_list = tool_calls if isinstance(tool_calls, list) else [tool_calls]
            has_kb_call = False
            for tc in calls_list:
                fn = _field(tc, "function")
                tc_name = str(_field(tc, "name") or _field(fn, "name") or "")
                tc_id = str(_field(tc, "id") or "")
                if _is_kb_tool_name(tc_name):
                    has_kb_call = True
                    if tc_id:
                        kb_call_ids.add(tc_id)
            try:
                calls_str = (
                    json.dumps(tool_calls, ensure_ascii=False)
                    if isinstance(tool_calls, (dict, list))
                    else str(tool_calls)
                )
            except Exception:
                calls_str = str(tool_calls)[:2000]
            call_tokens = estimate_str_tokens(calls_str, structured=True)
            chat_tok += msg_tokens
            if has_kb_call:
                kb_tok += call_tokens
            else:
                tool_tok += call_tokens
        elif role == "tool" or tool_call_id:
            if (tool_call_id and tool_call_id in kb_call_ids) or _is_kb_tool_name(tool_name):
                kb_tok += msg_tokens
            else:
                tool_tok += msg_tokens
        else:
            chat_tok += msg_tokens

    return chat_tok, tool_tok, system_tok, kb_tok


def snapshot_request(req: Any) -> dict[str, int]:
    """Capture a read-only token estimate snapshot of a ProviderRequest."""
    try:
        user_text = estimate_str_tokens(_field(req, "prompt", "") or "")
        image_urls = _field(req, "image_urls") or []
        audio_urls = _field(req, "audio_urls") or []
        user_media = len(image_urls) * IMAGE_TOKEN_EST + len(audio_urls) * AUDIO_TOKEN_EST
        raw_sys = estimate_str_tokens(_field(req, "system_prompt", "") or "")
        history_chat, history_tool, history_system, history_kb = estimate_history_split(
            _field(req, "contexts") or []
        )
        tools = estimate_tool_tokens(_field(req, "func_tool"))
        extra = 0
        kb_extra = 0
        for part in _field(req, "extra_user_content_parts") or []:
            pt = estimate_part_tokens(part)
            if _is_kb_text(_part_text(part)):
                kb_extra += pt
            else:
                extra += pt
        return {
            "user_text": user_text,
            "user_media": user_media,
            "system": raw_sys + history_system,
            "history_chat": history_chat,
            "history_tool": history_tool,
            "kb_tool": history_kb,
            "kb_extra": kb_extra,
            "tools": tools,
            "extra": extra,
        }
    except Exception:
        return {
            "user_text": 0,
            "user_media": 0,
            "system": 0,
            "history_chat": 0,
            "history_tool": 0,
            "kb_tool": 0,
            "kb_extra": 0,
            "tools": 0,
            "extra": 0,
        }


def compute_attribution_delta(
    initial: dict[str, int],
    final: dict[str, int],
    *,
    plugin_kb_extra: int = 0,
) -> dict[str, int]:
    """Compute pre-plugin base estimates, KB RAG, and 5-channel plugin injection deltas."""
    init_ut = max(0, int(initial.get("user_text", 0) or 0))
    fin_ut = max(0, int(final.get("user_text", 0) or 0))
    user_text = min(init_ut, fin_ut) if initial else fin_ut
    injected_prompt = max(0, fin_ut - init_ut) if initial else 0

    user_media = max(0, int(final.get("user_media", 0) or initial.get("user_media", 0) or 0))

    init_sys = max(0, int(initial.get("system", 0) or 0))
    fin_sys = max(0, int(final.get("system", 0) or 0))
    init_extra = max(0, int(initial.get("extra", 0) or 0))
    fin_extra = max(0, int(final.get("extra", 0) or 0))
    init_kb_ex = max(0, int(initial.get("kb_extra", 0) or 0))
    fin_kb_ex = max(0, int(final.get("kb_extra", 0) or 0))
    clamped_pkb = min(max(0, int(plugin_kb_extra or 0)), max(0, fin_kb_ex - init_kb_ex))

    # Pre-hook extra parts (if any) belong to framework system context rather than plugin hooks.
    system_base = min(init_sys, fin_sys) + min(init_extra, fin_extra)
    injected_system = max(0, fin_sys - init_sys)
    injected_extra = max(0, fin_extra - init_extra) + clamped_pkb

    init_hc = max(0, int(initial.get("history_chat", 0) or 0))
    fin_hc = max(0, int(final.get("history_chat", 0) or 0))
    history_chat = min(init_hc, fin_hc)

    init_ht = max(0, int(initial.get("history_tool", 0) or 0))
    fin_ht = max(0, int(final.get("history_tool", 0) or 0))
    history_tool = min(init_ht, fin_ht)

    injected_history = max(0, fin_hc - init_hc) + max(0, fin_ht - init_ht)

    init_tools = max(0, int(initial.get("tools", 0) or 0))
    fin_tools = max(0, int(final.get("tools", 0) or 0))
    tools_base = min(init_tools, fin_tools)
    injected_tools = max(0, fin_tools - init_tools)

    knowledge_base = max(0, int(final.get("kb_tool", 0) or 0)) + max(
        0, fin_kb_ex - clamped_pkb
    )
    plugin_injected = (
        injected_system + injected_extra + injected_prompt + injected_tools + injected_history
    )

    return {
        "user_text": user_text,
        "user_media": user_media,
        "system_base": system_base,
        "history_chat": history_chat,
        "history_tool": history_tool,
        "tools_base": tools_base,
        "knowledge_base": knowledge_base,
        "plugin_injected": plugin_injected,
        "injected_system": injected_system,
        "injected_extra": injected_extra,
        "injected_prompt": injected_prompt,
        "injected_tools": injected_tools,
        "injected_history": injected_history,
    }


def _allocate_integer_tokens(weights: dict[str, int], total_tokens: int) -> dict[str, int]:
    """Proportionally distribute an integer token total using largest-remainder rounding."""
    keys = list(weights.keys())
    if total_tokens <= 0:
        return {k: 0 for k in keys}
    weight_sum = sum(max(0, int(weights[k])) for k in keys)
    if weight_sum <= 0:
        return {k: 0 for k in keys}

    raw_shares = {k: (max(0, int(weights[k])) / weight_sum) * total_tokens for k in keys}
    floors = {k: int(raw_shares[k]) for k in keys}
    remainder = total_tokens - sum(floors.values())
    if remainder > 0:
        by_frac = sorted(keys, key=lambda k: (raw_shares[k] - floors[k], weights[k]), reverse=True)
        for k in by_frac[:remainder]:
            floors[k] += 1
    return floors


def allocate_turn_breakdown(
    est: dict[str, Any] | None,
    real_input_other: int,
    real_input_cached: int,
    real_output_total: int,
    real_output_reasoning: int,
    price: dict[str, Any] | None,
    usd_to_cny: float = 7.2,
    cache_creation: int = 0,
    allocation_mode: str = "prefix_cache",
) -> dict[str, Any]:
    """Allocate real input/output tokens and real USD costs across all 10 dimensions."""
    in_other = max(0, int(real_input_other or 0))
    in_cached = max(0, int(real_input_cached or 0))
    cc_tok = max(0, int(cache_creation or 0))
    real_input_total = in_other + in_cached + cc_tok
    out_total = max(0, int(real_output_total or 0))
    out_reason = min(out_total, max(0, int(real_output_reasoning or 0)))
    out_reply = max(0, out_total - out_reason)
    total_tokens = real_input_total + out_total

    usd_p = to_usd_price(price, usd_to_cny)
    if usd_p is not None:
        real_input_cost = (
            in_other * usd_p["input"]
            + in_cached * usd_p["input_cached"]
            + cc_tok * usd_p["cache_creation"]
        ) / 1_000_000.0
        cost_reason = (out_reason * usd_p["output"]) / 1_000_000.0
        cost_reply = (out_reply * usd_p["output"]) / 1_000_000.0
        total_cost = real_input_cost + cost_reason + cost_reply
        cache_savings = max(0.0, in_cached * (usd_p["input"] - usd_p["input_cached"]) / 1_000_000.0)
    else:
        real_input_cost = None
        cost_reason = None
        cost_reply = None
        total_cost = None
        cache_savings = 0.0

    est_map = est if isinstance(est, dict) else {}
    input_weights = {dim: max(0, int(est_map.get(dim, 0) or 0)) for dim in INPUT_DIMENSIONS}
    est_input_sum = sum(input_weights.values())
    has_attribution = est_input_sum > 0

    alloc_in_tokens = _allocate_integer_tokens(input_weights, real_input_total)
    mode = str(allocation_mode or "prefix_cache").lower()

    dim_costs: dict[str, float | None] = {dim: None for dim in INPUT_DIMENSIONS}
    if usd_p is not None and real_input_cost is not None and est_input_sum > 0:
        if mode == "proportional":
            for dim in INPUT_DIMENSIONS:
                dim_costs[dim] = real_input_cost * (input_weights[dim] / est_input_sum)
        else:
            # Prefix-cache-aware allocation: assign cached hits first from stable prefix to dynamic suffix
            rem_cached = in_cached
            rem_cc = cc_tok
            rem_other = in_other
            for dim in INPUT_DIMENSIONS:
                tok = alloc_in_tokens[dim]
                use_cached = min(tok, rem_cached)
                rem_cached -= use_cached
                rem_tok = tok - use_cached

                use_cc = min(rem_tok, rem_cc)
                rem_cc -= use_cc
                rem_tok -= use_cc

                use_other = min(rem_tok, rem_other)
                rem_other -= use_other

                dim_costs[dim] = (
                    use_cached * usd_p["input_cached"]
                    + use_cc * usd_p["cache_creation"]
                    + use_other * usd_p["input"]
                ) / 1_000_000.0

    breakdown: dict[str, dict[str, Any]] = {}
    total_cost_for_pct = (
        total_cost if (total_cost is not None and total_cost > 0) else None
    )
    for dim in INPUT_DIMENSIONS:
        tok = alloc_in_tokens[dim]
        c_usd = dim_costs[dim]
        if total_cost_for_pct is not None and c_usd is not None:
            pct = (c_usd / total_cost_for_pct) * 100.0
        elif total_tokens > 0 and has_attribution:
            pct = (tok / total_tokens) * 100.0
        else:
            pct = 0.0
        breakdown[dim] = {
            "tokens": tok,
            "cost_usd": c_usd,
            "pct": round(pct, 2),
        }

    # Sub-allocate plugin_injected across its 5 sub-channels
    sub_weights = {sub: max(0, int(est_map.get(sub, 0) or 0)) for sub in PLUGIN_SUB_DIMENSIONS}
    sub_sum = sum(sub_weights.values())
    pi_tokens = breakdown["plugin_injected"]["tokens"]
    pi_cost = breakdown["plugin_injected"]["cost_usd"]
    alloc_sub_tokens = _allocate_integer_tokens(sub_weights, pi_tokens)
    plugin_sub: dict[str, dict[str, Any]] = {}
    for sub in PLUGIN_SUB_DIMENSIONS:
        s_tok = alloc_sub_tokens[sub]
        s_ratio = (sub_weights[sub] / sub_sum) if sub_sum > 0 else 0.0
        s_cost = (
            (pi_cost * s_ratio)
            if (pi_cost is not None and sub_sum > 0)
            else (0.0 if pi_cost is not None else None)
        )
        if total_cost_for_pct is not None and s_cost is not None:
            s_pct = (s_cost / total_cost_for_pct) * 100.0
        elif total_tokens > 0 and has_attribution:
            s_pct = (s_tok / total_tokens) * 100.0
        else:
            s_pct = 0.0
        plugin_sub[sub] = {
            "tokens": s_tok,
            "cost_usd": s_cost,
            "pct": round(s_pct, 2),
        }

    # Sub-allocate plugin_injected across individual plugins (when tracked)
    by_plugin_out: list[dict[str, Any]] = []
    raw_by_plugin = est_map.get("by_plugin")
    if isinstance(raw_by_plugin, list) and raw_by_plugin and pi_tokens > 0:
        plugin_weights: dict[str, int] = {}
        plugin_meta: dict[str, dict[str, Any]] = {}
        for item in raw_by_plugin:
            if not isinstance(item, dict):
                continue
            pname = str(item.get("name") or "").strip()
            ptot = max(0, int(item.get("total", 0) or 0))
            if not pname or ptot <= 0:
                continue
            plugin_weights[pname] = plugin_weights.get(pname, 0) + ptot
            existing_m = plugin_meta.setdefault(
                pname,
                {
                    "name": pname,
                    "display_name": str(item.get("display_name") or pname),
                    **{ch: 0 for ch in PLUGIN_CHANNELS},
                },
            )
            for ch in PLUGIN_CHANNELS:
                existing_m[ch] += max(0, int(item.get(ch, 0) or 0))

        tracked_sum = sum(plugin_weights.values())
        est_pi_total = max(0, int(est_map.get("plugin_injected", 0) or 0))
        if est_pi_total > tracked_sum:
            residual = est_pi_total - tracked_sum
            plugin_weights["__other__"] = residual
            plugin_meta["__other__"] = {
                "name": "__other__",
                "display_name": "其他 / 未命名注入",
                "system": 0,
                "extra": residual,
                "prompt": 0,
                "tools": 0,
                "history": 0,
            }

        pw_sum = sum(plugin_weights.values())
        if pw_sum > 0:
            alloc_p_tokens = _allocate_integer_tokens(plugin_weights, pi_tokens)
            for pname, w in plugin_weights.items():
                p_tok = alloc_p_tokens[pname]
                p_ratio = w / pw_sum
                p_cost = (pi_cost * p_ratio) if pi_cost is not None else None
                if total_cost_for_pct is not None and p_cost is not None:
                    p_pct = (p_cost / total_cost_for_pct) * 100.0
                elif total_tokens > 0 and has_attribution:
                    p_pct = (p_tok / total_tokens) * 100.0
                else:
                    p_pct = 0.0
                m = plugin_meta[pname]
                ch_weights = {ch: m[ch] for ch in PLUGIN_CHANNELS}
                ch_alloc = _allocate_integer_tokens(ch_weights, p_tok)
                by_plugin_out.append(
                    {
                        "name": m["name"],
                        "display_name": m["display_name"],
                        "tokens": p_tok,
                        "cost_usd": p_cost,
                        "pct": round(p_pct, 2),
                        "channels": ch_alloc,
                    }
                )
            by_plugin_out.sort(key=lambda x: x["tokens"], reverse=True)

    if total_cost_for_pct is not None and cost_reason is not None and cost_reply is not None:
        reason_pct = (cost_reason / total_cost_for_pct) * 100.0
        reply_pct = (cost_reply / total_cost_for_pct) * 100.0
    else:
        reason_pct = (out_reason / total_tokens * 100.0) if total_tokens > 0 else 0.0
        reply_pct = (out_reply / total_tokens * 100.0) if total_tokens > 0 else 0.0

    breakdown["output_reasoning"] = {
        "tokens": out_reason,
        "cost_usd": cost_reason,
        "pct": round(reason_pct, 2),
    }
    breakdown["output_reply"] = {
        "tokens": out_reply,
        "cost_usd": cost_reply,
        "pct": round(reply_pct, 2),
    }

    return {
        "has_attribution": has_attribution,
        "allocation_mode": mode,
        "breakdown": breakdown,
        "plugin_injected_sub": plugin_sub,
        "plugin_injected_by_plugin": by_plugin_out,
        "total_tokens": total_tokens,
        "input_total": real_input_total,
        "output_total": out_total,
        "cost_usd": total_cost,
        "cache_savings_usd": cache_savings,
    }


def extract_response_usage(resp: Any) -> dict[str, Any]:
    """Extract normalized usage metrics across OpenAI, Anthropic, DeepSeek, and Gemini responses."""
    raw = _field(resp, "raw_completion")
    resp_usage = _field(resp, "usage")
    raw_usage = _field(raw, "usage")
    usage_meta = _field(raw, "usage_metadata") or _field(resp, "usage_metadata")

    model = None
    for candidate in (
        _field(raw, "model"),
        _field(resp, "model"),
        _field(resp, "model_name"),
    ):
        if candidate and str(candidate).strip():
            model = str(candidate).strip()
            break

    in_other = _to_int(_field(resp_usage, "input_other"))
    in_cached = _to_int(_field(resp_usage, "input_cached"))
    out_total = _to_int(_field(resp_usage, "output"))

    prompt_tok = _to_int(_field(raw_usage, "prompt_tokens"))
    if prompt_tok is None:
        prompt_tok = _to_int(_field(raw_usage, "input_tokens"))
    if prompt_tok is None:
        prompt_tok = _to_int(_field(usage_meta, "prompt_token_count"))

    completion_tok = _to_int(_field(raw_usage, "completion_tokens"))
    if completion_tok is None:
        completion_tok = _to_int(_field(raw_usage, "output_tokens"))
    if completion_tok is None:
        completion_tok = _to_int(_field(usage_meta, "candidates_token_count"))

    cache_read = None
    for val in (
        _field(raw_usage, "cache_read_input_tokens"),
        _field(_field(raw_usage, "prompt_tokens_details"), "cached_tokens"),
        _field(_field(raw_usage, "input_tokens_details"), "cached_tokens"),
        _field(raw_usage, "prompt_cache_hit_tokens"),
        _field(usage_meta, "cached_content_token_count"),
        _field(_field(resp_usage, "prompt_tokens_details"), "cached_tokens"),
    ):
        parsed = _to_int(val)
        if parsed is not None:
            cache_read = parsed
            break

    cache_creation = _to_int(_field(raw_usage, "cache_creation_input_tokens")) or 0

    reasoning = None
    for val in (
        _field(_field(raw_usage, "completion_tokens_details"), "reasoning_tokens"),
        _field(_field(raw_usage, "output_tokens_details"), "reasoning_tokens"),
        _field(raw_usage, "reasoning_tokens"),
        _field(usage_meta, "thoughts_token_count"),
        _field(_field(resp_usage, "completion_tokens_details"), "reasoning_tokens"),
        _field(resp_usage, "reasoning_tokens"),
    ):
        parsed = _to_int(val)
        if parsed is not None:
            reasoning = parsed
            break

    if in_other is None and prompt_tok is not None:
        cached_val = cache_read or 0
        if cached_val <= prompt_tok:
            in_other = prompt_tok - cached_val
            in_cached = cached_val
        else:
            in_other = prompt_tok
            in_cached = 0

    in_other = in_other or 0
    in_cached = in_cached or 0

    if in_cached == 0 and cache_read is not None and 0 < cache_read <= in_other:
        in_cached = cache_read
        in_other = in_other - cache_read

    if out_total is None:
        out_total = completion_tok or 0
        if (
            _field(usage_meta, "thoughts_token_count") is not None
            and _field(raw_usage, "completion_tokens") is None
            and reasoning
        ):
            total_tok = _to_int(_field(usage_meta, "total_token_count"))
            if total_tok is not None and total_tok >= (in_other + in_cached + out_total + reasoning):
                out_total += reasoning

    return {
        "model": model,
        "input_other": max(0, in_other),
        "input_cached": max(0, in_cached),
        "cache_creation": max(0, cache_creation),
        "output_total": max(0, out_total),
        "output_reasoning": min(max(0, out_total), max(0, reasoning or 0)),
    }
