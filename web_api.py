"""Web API endpoints exposed via AstrBot Context.register_web_api."""

from __future__ import annotations

import asyncio
import csv
import inspect
import io
from datetime import UTC, datetime
from typing import Any

from .attribution import ALL_DIMENSIONS
from .pricing import load_pricing_config, save_pricing_config
from .store import (
    TurnStore,
    aggregate_plugins,
    aggregate_summary,
    compute_time_windows,
    enrich_turn_row,
    resolve_timezone,
)

PLUGIN_NAME = "astrbot_plugin_token_cost"
PLUGIN_VERSION = "2.4.0"


def _resolve_include_bg(req: Any, pricing_cfg: dict[str, Any]) -> bool:
    raw = str(_get_query_param(req, "include_bg", "") or "").strip().lower()
    if raw in ("1", "true", "yes"):
        return True
    if raw in ("0", "false", "no"):
        return False
    return bool(pricing_cfg.get("include_background", False))


def _csv_safe(value: Any) -> str:
    """Escape leading spreadsheet formula triggers (=, +, -, @, tab) in CSV text cells."""
    s = str(value or "").replace("\r", " ").replace("\n", " ")
    if s.lstrip().startswith(("=", "+", "-", "@", "\t")):
        return "'" + s
    return s


def _collect_configured_models(context: Any) -> list[dict[str, str]]:
    """Discover LLM models currently configured in AstrBot."""
    out: list[dict[str, str]] = []
    seen: set[str] = set()

    def _add(model_name: str, provider_id: str, supplier: str) -> None:
        m = str(model_name or "").strip()
        if not m:
            return
        k = m.lower()
        if k in seen:
            return
        seen.add(k)
        out.append({"model": m, "provider_id": provider_id, "supplier": supplier})

    try:
        cfg = context.get_config() if context is not None and hasattr(context, "get_config") else None
        if isinstance(cfg, dict):
            sources = cfg.get("provider_sources")
            source_by_id: dict[str, dict[str, Any]] = {}
            if isinstance(sources, list):
                for src in sources:
                    if isinstance(src, dict) and str(src.get("id") or "").strip():
                        source_by_id[str(src["id"]).strip()] = src

            prov_list = cfg.get("provider")
            if isinstance(prov_list, list):
                for p in prov_list:
                    if not isinstance(p, dict):
                        continue
                    if p.get("enable", True) is False:
                        continue
                    pid = str(p.get("id") or "").strip()
                    sid = str(p.get("provider_source_id") or "").strip()
                    src = source_by_id.get(sid, {})
                    ptype = str(p.get("provider_type") or src.get("provider_type") or "").strip().lower()
                    if ptype and ptype != "chat_completion":
                        continue
                    supplier = str(
                        src.get("name")
                        or src.get("display_name")
                        or src.get("id")
                        or p.get("provider_source_name")
                        or sid
                        or pid
                    ).strip()
                    mc = p.get("model_config")
                    if not isinstance(mc, dict):
                        mc = {}
                    main_model = str(p.get("model") or mc.get("model") or "").strip()
                    if main_model:
                        _add(main_model, pid, supplier)
                    ml = p.get("model_list")
                    if ml is None:
                        ml = mc.get("model_list")
                    if isinstance(ml, list):
                        for item in ml:
                            if isinstance(item, str):
                                _add(item, pid, supplier)
                            elif isinstance(item, dict):
                                if item.get("enable", True) is False:
                                    continue
                                m = str(item.get("model_name") or item.get("model") or "").strip()
                                _add(m, pid, supplier)
    except Exception:
        pass

    if not out and context is not None and hasattr(context, "get_all_providers"):
        try:
            for prov in context.get_all_providers() or []:
                meta = prov.meta() if callable(getattr(prov, "meta", None)) else None
                pid = str(getattr(meta, "id", "") or "")
                m = str((prov.get_model() if callable(getattr(prov, "get_model", None)) else "") or getattr(meta, "model", "") or "").strip()
                if m:
                    _add(m, pid, pid)
        except Exception:
            pass

    return out


def _get_request() -> Any:
    """Resolve active request object from astrbot.api.web or quart."""
    try:
        from astrbot.api.web import request

        return request
    except Exception:
        from quart import request

        return request


def _get_query_param(req: Any, key: str, default: Any = "") -> Any:
    """Read query param across AstrBot PluginRequest (.query) and Quart (.args)."""
    query_obj = getattr(req, "query", None)
    if query_obj is not None and hasattr(query_obj, "get"):
        return query_obj.get(key, default)
    args_obj = getattr(req, "args", None)
    if args_obj is not None and hasattr(args_obj, "get"):
        return args_obj.get(key, default)
    return default


async def _get_json_body(req: Any) -> Any:
    """Read JSON body across AstrBot PluginRequest (await req.json()) and Quart (await req.json)."""
    json_attr = getattr(req, "json", None)
    if callable(json_attr):
        try:
            res = json_attr(default={})
        except TypeError:
            res = json_attr()
        return await res if inspect.isawaitable(res) else res
    if inspect.isawaitable(json_attr):
        return await json_attr
    return json_attr


def _ok(data: Any) -> dict[str, Any]:
    return {"success": True, "data": data}


def _err(message: str) -> dict[str, Any]:
    return {"success": False, "error": str(message)}


class TokenCostWebApi:
    """Encapsulates all REST API handlers for the Token Cost dashboard."""

    def __init__(self, plugin: Any) -> None:
        self.plugin = plugin

    def register_routes(self) -> None:
        """Register Web API routes with AstrBot Context."""
        reg = self.plugin.context.register_web_api
        prefix = f"/{PLUGIN_NAME}"
        routes = [
            (f"{prefix}/summary", self.api_summary, ["GET"], "Token cost summary and breakdown"),
            (f"{prefix}/plugins", self.api_plugins, ["GET"], "Plugin injection cost breakdown and per-turn details"),
            (f"{prefix}/records", self.api_records, ["GET"], "Paginated conversation cost records"),
            (
                f"{prefix}/records/export",
                self.api_export_records,
                ["GET"],
                "Export filtered conversation cost records as CSV",
            ),
            (
                f"{prefix}/records/clear",
                self.api_clear_records,
                ["POST"],
                "Clear all stored turn cost records",
            ),
            (
                f"{prefix}/records/<record_id>",
                self.api_record_detail,
                ["GET"],
                "Single conversation turn breakdown detail",
            ),
            (f"{prefix}/pricing", self.api_pricing, ["GET", "POST"], "Get or update model pricing and settings"),
            (
                f"{prefix}/models/delete",
                self.api_delete_model,
                ["POST"],
                "Hide, restore, or delete a model pricing rule and optionally its records",
            ),
        ]
        for route, handler, methods, desc in routes:
            reg(route, handler, methods, desc)

    async def _combined_rows(
        self,
        start_utc: datetime | None,
        end_utc: datetime | None,
        *,
        model: str | None = None,
        umo: str | None = None,
        query: str | None = None,
        include_background: bool = False,
        source_type: str | None = None,
    ) -> list[dict[str, Any]]:
        store: TurnStore = self.plugin.store
        return await store.fetch_rows(
            start_utc=start_utc,
            end_utc=end_utc,
            model=model,
            umo=umo,
            query=query,
            include_background=include_background,
            source_type=source_type,
        )

    async def api_summary(self, **kwargs: Any) -> dict[str, Any]:
        """GET /summary?range=today|7d|30d|month|all&include_bg=0|1"""
        try:
            req = _get_request()
            range_key = str(_get_query_param(req, "range", "7d") or "7d").lower()
            if range_key not in ("today", "7d", "30d", "month", "all"):
                range_key = "7d"

            pricing_cfg = self.plugin.get_pricing_config()
            include_bg = _resolve_include_bg(req, pricing_cfg)
            tz = resolve_timezone(self.plugin.context)
            now_utc = datetime.now(UTC)
            start_utc, end_utc, prev_start, prev_end, bucket_mode = compute_time_windows(
                range_key, now_utc=now_utc, tz=tz
            )
            rows = await self._combined_rows(start_utc, end_utc, include_background=include_bg)
            prev_rows: list[dict[str, Any]] = []
            if prev_start is not None and prev_end is not None:
                prev_rows = await self._combined_rows(
                    prev_start, prev_end, include_background=include_bg
                )

            agg = aggregate_summary(
                rows,
                prev_rows,
                pricing_cfg,
                bucket_mode=bucket_mode,
                tz=tz,
            )
            agg["range"] = range_key
            agg["currency"] = pricing_cfg["currency"]
            agg["usd_to_cny"] = pricing_cfg["usd_to_cny"]
            agg["retain_days"] = int(pricing_cfg.get("retain_days", 60))
            agg["record_prompt_preview"] = bool(pricing_cfg.get("record_prompt_preview", True))
            agg["allocation_mode"] = str(pricing_cfg.get("allocation_mode") or "prefix_cache")
            agg["include_background"] = include_bg
            agg["stored_records_count"] = await self.plugin.store.count_records()
            agg["background_records_count"] = await self.plugin.store.count_background_records()
            agg["plugin_version"] = PLUGIN_VERSION
            agg["timezone"] = str(tz)
            agg["last_updated"] = now_utc.isoformat()
            return _ok(agg)
        except Exception as e:
            return _err(f"加载总览数据失败: {e}")

    async def api_plugins(self, **kwargs: Any) -> dict[str, Any]:
        """GET /plugins?range=...&plugin=...&mode=all|injected|background&page=1&page_size=20"""
        try:
            req = _get_request()
            range_key = str(_get_query_param(req, "range", "7d") or "7d").lower()
            if range_key not in ("today", "7d", "30d", "month", "all"):
                range_key = "7d"
            mode = str(_get_query_param(req, "mode", "all") or "all").strip().lower()
            if mode not in ("all", "injected", "background"):
                mode = "all"
            plugin_name = str(_get_query_param(req, "plugin", "") or "").strip() or None
            try:
                page = max(1, int(_get_query_param(req, "page", 1)))
            except (TypeError, ValueError):
                page = 1
            try:
                page_size = min(100, max(5, int(_get_query_param(req, "page_size", 20))))
            except (TypeError, ValueError):
                page_size = 20

            tz = resolve_timezone(self.plugin.context)
            start_utc, end_utc, _, _, bucket_mode = compute_time_windows(range_key, tz=tz)
            rows = await self._combined_rows(start_utc, end_utc, include_background=True)
            pricing_cfg = self.plugin.get_pricing_config()
            data = aggregate_plugins(
                rows,
                pricing_cfg,
                bucket_mode=bucket_mode,
                tz=tz,
                plugin_name=plugin_name,
                page=page,
                page_size=page_size,
                mode=mode,
            )
            data["range"] = range_key
            data["currency"] = pricing_cfg["currency"]
            data["usd_to_cny"] = pricing_cfg["usd_to_cny"]
            data["allocation_mode"] = str(pricing_cfg.get("allocation_mode") or "prefix_cache")
            return _ok(data)
        except Exception as e:
            return _err(f"加载插件花费统计失败: {e}")

    async def api_records(self, **kwargs: Any) -> dict[str, Any]:
        """GET /records?range=...&model=...&umo=...&q=...&source_type=...&page=1&page_size=25"""
        try:
            req = _get_request()
            range_key = str(_get_query_param(req, "range", "7d") or "7d").lower()
            model = str(_get_query_param(req, "model", "") or "").strip() or None
            umo = str(_get_query_param(req, "umo", "") or "").strip() or None
            query = str(_get_query_param(req, "q", "") or "").strip() or None
            raw_src = str(_get_query_param(req, "source_type", "") or "").strip().lower()
            source_type = raw_src if raw_src in ("chat", "chat_tool", "background") else None
            try:
                page = max(1, int(_get_query_param(req, "page", 1)))
            except (TypeError, ValueError):
                page = 1
            try:
                page_size = min(100, max(5, int(_get_query_param(req, "page_size", 25))))
            except (TypeError, ValueError):
                page_size = 25

            pricing_cfg = self.plugin.get_pricing_config()
            include_bg = _resolve_include_bg(req, pricing_cfg)
            effective_inc_bg = include_bg or (source_type == "background")
            tz = resolve_timezone(self.plugin.context)
            start_utc, end_utc, _, _, _ = compute_time_windows(range_key, tz=tz)

            # Unfiltered rows in window supply filter dropdown options
            all_window_rows = await self._combined_rows(
                start_utc, end_utc, include_background=effective_inc_bg
            )
            avail_models = sorted(
                {str(r.get("model") or "unknown") for r in all_window_rows if r.get("model")}
            )
            session_map: dict[str, str] = {}
            for r in all_window_rows:
                if str(r.get("source_type") or "chat") == "background":
                    continue
                u = str(r.get("umo") or "")
                if u and u not in session_map:
                    session_map[u] = str(r.get("session_label") or u)
            avail_sessions = [{"umo": k, "label": v} for k, v in sorted(session_map.items())]

            filtered_rows = (
                await self._combined_rows(
                    start_utc,
                    end_utc,
                    model=model,
                    umo=umo,
                    query=query,
                    include_background=effective_inc_bg,
                    source_type=source_type,
                )
                if (model or umo or query or source_type)
                else all_window_rows
            )

            total = len(filtered_rows)
            offset = (page - 1) * page_size
            page_slice = filtered_rows[offset : offset + page_size]

            items: list[dict[str, Any]] = []
            for r in page_slice:
                en = enrich_turn_row(r, pricing_cfg, tz=tz)
                segments = [
                    {
                        "key": dim,
                        "tokens": en["breakdown"][dim]["tokens"],
                        "pct": en["breakdown"][dim]["pct"],
                        "cost_usd": en["breakdown"][dim]["cost_usd"],
                    }
                    for dim in ALL_DIMENSIONS
                    if en["breakdown"][dim]["tokens"] > 0
                ]
                items.append(
                    {
                        "id": en["id"],
                        "created_at": en["created_at"],
                        "umo": en["umo"],
                        "session_label": en["session_label"],
                        "model": en["model"],
                        "prompt_preview": en["prompt_preview"],
                        "input_other": en["input_other"],
                        "input_cached": en["input_cached"],
                        "cache_creation": en["cache_creation"],
                        "input_total": en["input_total"],
                        "output_total": en["output_total"],
                        "output_reasoning": en["output_reasoning"],
                        "total_tokens": en["total_tokens"],
                        "cache_hit_rate": en["cache_hit_rate"],
                        "cost_usd": en["cost_usd"],
                        "cache_savings_usd": en["cache_savings_usd"],
                        "priced": en["priced"],
                        "matched_period": en["matched_period"],
                        "has_attribution": en["has_attribution"],
                        "is_native_legacy": en["is_native_legacy"],
                        "source_type": en["source_type"],
                        "caller_plugin": en["caller_plugin"],
                        "caller_display_name": en["caller_display_name"],
                        "agent_type": en["agent_type"],
                        "plugin_injected_tokens": en["breakdown"]["plugin_injected"]["tokens"],
                        "plugin_injected_cost_usd": en["breakdown"]["plugin_injected"]["cost_usd"],
                        "segments": segments,
                    }
                )

            return _ok(
                {
                    "items": items,
                    "total": total,
                    "page": page,
                    "page_size": page_size,
                    "available_models": avail_models,
                    "available_sessions": avail_sessions,
                    "currency": pricing_cfg["currency"],
                    "usd_to_cny": pricing_cfg["usd_to_cny"],
                    "retain_days": int(pricing_cfg.get("retain_days", 60)),
                    "include_background": include_bg,
                    "stored_records_count": await self.plugin.store.count_records(),
                    "background_records_count": await self.plugin.store.count_background_records(),
                }
            )
        except Exception as e:
            return _err(f"加载对话明细失败: {e}")

    async def api_export_records(self, **kwargs: Any) -> dict[str, Any]:
        """GET /records/export?range=...&model=...&umo=...&q=...&source_type=...&currency=...&include_bg=..."""
        try:
            req = _get_request()
            range_key = str(_get_query_param(req, "range", "7d") or "7d").lower()
            if range_key not in ("today", "7d", "30d", "month", "all"):
                range_key = "7d"
            model = str(_get_query_param(req, "model", "") or "").strip() or None
            umo = str(_get_query_param(req, "umo", "") or "").strip() or None
            query = str(_get_query_param(req, "q", "") or "").strip() or None
            raw_src = str(_get_query_param(req, "source_type", "") or "").strip().lower()
            source_type = raw_src if raw_src in ("chat", "chat_tool", "background") else None

            pricing_cfg = self.plugin.get_pricing_config()
            include_bg = _resolve_include_bg(req, pricing_cfg)
            effective_inc_bg = include_bg or (source_type == "background")
            req_currency = str(
                _get_query_param(req, "currency", pricing_cfg.get("currency", "CNY")) or "CNY"
            ).upper()
            target_currency = "USD" if req_currency == "USD" else "CNY"
            usd_to_cny = float(pricing_cfg.get("usd_to_cny", 7.2) or 7.2)

            tz = resolve_timezone(self.plugin.context)
            start_utc, end_utc, _, _, _ = compute_time_windows(range_key, tz=tz)
            rows = await self._combined_rows(
                start_utc,
                end_utc,
                model=model,
                umo=umo,
                query=query,
                include_background=effective_inc_bg,
                source_type=source_type,
            )

            from .store import parse_iso_utc

            def _fmt_cost(val_usd: float | None) -> str:
                if val_usd is None:
                    return ""
                converted = float(val_usd) * (usd_to_cny if target_currency == "CNY" else 1.0)
                return f"{converted:.6f}"

            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(
                [
                    "ID",
                    "时间",
                    "调用类型",
                    "发起插件",
                    "会话",
                    "模型",
                    "总Token",
                    "输入(未命中)",
                    "缓存命中",
                    "缓存写入",
                    "总输出",
                    "深度思考",
                    "缓存命中率(%)",
                    "知识库检索Token",
                    f"知识库检索花费({target_currency})",
                    "插件注入Token",
                    f"插件注入花费({target_currency})",
                    f"总花费({target_currency})",
                    f"缓存节省({target_currency})",
                    "分时规则",
                    "消息摘要",
                ]
            )
            for r in rows:
                en = enrich_turn_row(r, pricing_cfg, tz=tz)
                dt = parse_iso_utc(en.get("created_at"))
                time_str = (
                    dt.astimezone(tz).strftime("%Y-%m-%d %H:%M:%S")
                    if dt is not None
                    else str(en.get("created_at") or "")
                )
                src = str(en.get("source_type") or "chat")
                src_label = (
                    "工具调用轮次"
                    if src == "chat_tool"
                    else ("后台调用" if src == "background" else "对话回复")
                )
                mp = en.get("matched_period")
                period_name = mp.get("name", "") if isinstance(mp, dict) else ""
                bd = en.get("breakdown") or {}
                kb_dim = bd.get("knowledge_base") or {}
                plug_dim = bd.get("plugin_injected") or {}
                writer.writerow(
                    [
                        en.get("id"),
                        time_str,
                        src_label,
                        _csv_safe(en.get("caller_display_name") or ""),
                        _csv_safe(en.get("session_label") or en.get("umo") or ""),
                        _csv_safe(en.get("model") or ""),
                        int(en.get("total_tokens") or 0),
                        int(en.get("input_other") or 0),
                        int(en.get("input_cached") or 0),
                        int(en.get("cache_creation") or 0),
                        int(en.get("output_total") or 0),
                        int(en.get("output_reasoning") or 0),
                        f"{float(en.get('cache_hit_rate') or 0.0):.2f}",
                        int(kb_dim.get("tokens") or 0),
                        _fmt_cost(kb_dim.get("cost_usd")),
                        int(plug_dim.get("tokens") or 0),
                        _fmt_cost(plug_dim.get("cost_usd")),
                        _fmt_cost(en.get("cost_usd")) if en.get("priced") else "",
                        _fmt_cost(en.get("cache_savings_usd")) if en.get("priced") else "",
                        _csv_safe(period_name),
                        _csv_safe(en.get("prompt_preview") or ""),
                    ]
                )

            csv_content = "\ufeff" + buf.getvalue()
            filename = f"astrbot_token_cost_{range_key}_{datetime.now(tz).strftime('%Y%m%d_%H%M%S')}.csv"
            return _ok({"filename": filename, "csv": csv_content, "count": len(rows)})
        except Exception as e:
            return _err(f"导出对话记录失败: {e}")

    async def api_clear_records(self, **kwargs: Any) -> dict[str, Any]:
        """POST /records/clear {confirm: true}"""
        try:
            req = _get_request()
            body = await _get_json_body(req)
            if not isinstance(body, dict) or body.get("confirm") is not True:
                return _err("清空操作需要 confirm=true 二次确认")
            deleted = await self.plugin.store.clear_all_records()
            return _ok({"deleted": deleted})
        except Exception as e:
            return _err(f"清空对话记录失败: {e}")

    async def api_record_detail(self, record_id: Any = None, **kwargs: Any) -> dict[str, Any]:
        """GET /records/<record_id>"""
        try:
            raw_id = record_id if record_id is not None else kwargs.get("record_id")
            if raw_id is None:
                path_params = getattr(_get_request(), "path_params", None)
                if isinstance(path_params, dict):
                    raw_id = path_params.get("record_id")
            try:
                rid = int(str(raw_id))
            except (TypeError, ValueError):
                return _err("无效的记录 ID")

            row = await self.plugin.store.fetch_record_by_id(rid) if rid > 0 else None
            if row is None:
                return _err("未找到该对话记录")

            pricing_cfg = self.plugin.get_pricing_config()
            tz = resolve_timezone(self.plugin.context)
            enriched = enrich_turn_row(row, pricing_cfg, tz=tz)
            enriched["currency"] = pricing_cfg["currency"]
            enriched["usd_to_cny"] = pricing_cfg["usd_to_cny"]
            return _ok(enriched)
        except Exception as e:
            return _err(f"加载记录详情失败: {e}")

    async def api_pricing(self, **kwargs: Any) -> dict[str, Any]:
        """GET /pricing or POST /pricing"""
        try:
            req = _get_request()
            method = str(getattr(req, "method", "GET") or "GET").upper()
            if method == "POST":
                body = await _get_json_body(req)
                if not isinstance(body, dict):
                    return _err("请求体格式错误")
                current = self.plugin.get_pricing_config()
                merged = {
                    "currency": body.get("currency", current["currency"]),
                    "usd_to_cny": body.get("usd_to_cny", current["usd_to_cny"]),
                    "retain_days": body.get("retain_days", current.get("retain_days", 60)),
                    "record_prompt_preview": body.get(
                        "record_prompt_preview", current.get("record_prompt_preview", True)
                    ),
                    "allocation_mode": body.get(
                        "allocation_mode", current.get("allocation_mode", "prefix_cache")
                    ),
                    "include_background": body.get(
                        "include_background", current.get("include_background", False)
                    ),
                    "hidden_models": body.get("hidden_models", current.get("hidden_models", [])),
                    "custom_pricing": body.get("custom_pricing", current["custom_pricing"]),
                }
                saved = await asyncio.to_thread(save_pricing_config, self.plugin.data_dir, merged)
                self.plugin.pricing_cfg = saved
                retain = int(saved.get("retain_days", 0))
                if retain > 0:
                    await self.plugin.store.prune_older_than(retain)
                return _ok(saved)

            pricing_cfg = await asyncio.to_thread(
                load_pricing_config,
                self.plugin.data_dir,
                getattr(self.plugin, "config", None),
            )
            self.plugin.pricing_cfg = pricing_cfg
            observed = await self.plugin.store.list_observed_models()
            configured_models = _collect_configured_models(self.plugin.context)
            stored_count = await self.plugin.store.count_records()
            model_record_counts = await self.plugin.store.count_records_by_model()
            return _ok(
                {
                    "currency": pricing_cfg["currency"],
                    "usd_to_cny": pricing_cfg["usd_to_cny"],
                    "retain_days": int(pricing_cfg.get("retain_days", 60)),
                    "record_prompt_preview": bool(pricing_cfg.get("record_prompt_preview", True)),
                    "allocation_mode": str(pricing_cfg.get("allocation_mode") or "prefix_cache"),
                    "include_background": bool(pricing_cfg.get("include_background", False)),
                    "hidden_models": list(pricing_cfg.get("hidden_models") or []),
                    "stored_records_count": stored_count,
                    "background_records_count": await self.plugin.store.count_background_records(),
                    "model_record_counts": model_record_counts,
                    "custom_pricing": pricing_cfg["custom_pricing"],
                    "configured_models": configured_models,
                    "observed_models": sorted(set(observed)),
                }
            )
        except Exception as e:
            return _err(f"单价配置操作失败: {e}")

    async def api_delete_model(self, **kwargs: Any) -> dict[str, Any]:
        """POST /models/delete {model, action: hide|delete|restore, delete_records?: bool, confirm?: bool}"""
        try:
            req = _get_request()
            body = await _get_json_body(req)
            if not isinstance(body, dict):
                return _err("请求体格式错误")

            model_key = str(body.get("model") or "").strip().lower()
            if not model_key:
                return _err("模型标识不能为空")

            action = str(body.get("action") or "hide").strip().lower()
            if action not in ("hide", "delete", "restore"):
                return _err("无效的操作类型")

            current = self.plugin.get_pricing_config()
            custom_pricing = {
                str(k).strip().lower(): v
                for k, v in (current.get("custom_pricing") or {}).items()
                if str(k).strip()
            }
            hidden_set = {
                str(m).strip().lower()
                for m in (current.get("hidden_models") or [])
                if str(m).strip()
            }
            deleted_records = 0

            if action == "restore":
                hidden_set.discard(model_key)
            elif action == "hide":
                hidden_set.add(model_key)
            else:
                delete_records = bool(body.get("delete_records", False))
                if delete_records and body.get("confirm") is not True:
                    return _err("删除历史消费记录需要 confirm=true 二次确认")

                custom_pricing.pop(model_key, None)
                if delete_records:
                    deleted_records = await self.plugin.store.delete_records_by_model(model_key)

                configured_keys = {
                    str(c.get("model") or "").strip().lower()
                    for c in _collect_configured_models(self.plugin.context)
                    if c.get("model")
                }
                observed_keys = {
                    str(m or "").strip().lower()
                    for m in await self.plugin.store.list_observed_models()
                    if str(m or "").strip()
                }
                if model_key in configured_keys or model_key in observed_keys:
                    hidden_set.add(model_key)
                else:
                    hidden_set.discard(model_key)

            merged = {
                "currency": current["currency"],
                "usd_to_cny": current["usd_to_cny"],
                "retain_days": current.get("retain_days", 60),
                "record_prompt_preview": current.get("record_prompt_preview", True),
                "allocation_mode": current.get("allocation_mode", "prefix_cache"),
                "include_background": current.get("include_background", False),
                "hidden_models": sorted(hidden_set),
                "custom_pricing": custom_pricing,
            }
            saved = await asyncio.to_thread(save_pricing_config, self.plugin.data_dir, merged)
            self.plugin.pricing_cfg = saved
            return _ok(
                {
                    "model": model_key,
                    "action": action,
                    "deleted_records": deleted_records,
                    "hidden_models": list(saved.get("hidden_models") or []),
                }
            )
        except Exception as e:
            return _err(f"模型操作失败: {e}")
