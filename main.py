"""AstrBot plugin entry point for lightweight Token Cost & Full Breakdown Dashboard."""

from __future__ import annotations

from contextvars import ContextVar
from datetime import UTC, datetime
import functools
import inspect
from pathlib import Path
import time
from types import SimpleNamespace
from typing import Any

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import LLMResponse, ProviderRequest
from astrbot.api.star import Context, Star, StarTools

from .attribution import (
    compute_attribution_delta,
    estimate_str_tokens,
    extract_response_usage,
    snapshot_request,
)
from .pricing import default_pricing_config, load_pricing_config
from .store import (
    TurnStore,
    aggregate_summary,
    compute_time_windows,
    format_session_label,
    resolve_timezone,
)
from .web_api import TokenCostWebApi

_ACTIVE_CHAT_CTX: ContextVar[dict[str, Any] | None] = ContextVar(
    "_token_cost_active_chat", default=None
)
_IN_PROVIDER_CALL: ContextVar[bool] = ContextVar(
    "_token_cost_in_provider_call", default=False
)


class Main(Star):
    """Lightweight Token Cost & Full-Chain Breakdown Dashboard Plugin."""

    def __init__(self, context: Context, config: dict[str, Any] | None = None) -> None:
        super().__init__(context)
        self.context = context
        self.config = config if isinstance(config, dict) else {}
        self.data_dir = self._resolve_data_dir()
        self.pricing_cfg = default_pricing_config(self.config)
        self.store = TurnStore(self.data_dir / "token_cost.db")
        self.web_api = TokenCostWebApi(self)
        self._pending_snapshots: dict[int, dict[str, int]] = {}
        self._wrapped_handlers: list[tuple[Any, Any]] = []
        self._wrapped_providers: list[tuple[Any, str, Any]] = []
        self._last_prune_ts: float = 0.0

    def _resolve_data_dir(self) -> Path:
        try:
            d = StarTools.get_data_dir()
            if d is not None:
                return Path(d)
        except Exception:
            pass
        try:
            return Path(self.get_data_dir())
        except Exception:
            return Path.cwd() / "data" / "astrbot_plugin_token_cost"

    def get_pricing_config(self) -> dict[str, Any]:
        return self.pricing_cfg

    def _retain_days(self) -> int:
        try:
            raw = self.pricing_cfg.get("retain_days", 60)
            return max(0, int(raw))
        except (TypeError, ValueError):
            return 60

    def _record_prompt_preview(self) -> bool:
        return bool(self.pricing_cfg.get("record_prompt_preview", True))

    def _resolve_plugin_identity(self, module_path: str) -> tuple[str, str]:
        """Resolve (plugin_name, display_name) for a Star handler module path."""
        mod = str(module_path or "").strip()
        try:
            from astrbot.core.star.star import star_map

            meta = star_map.get(mod)
            if meta is not None:
                name = str(getattr(meta, "name", "") or "").strip()
                disp = str(getattr(meta, "display_name", "") or name).strip()
                if name:
                    return name, disp or name
        except Exception:
            pass

        parts = [p for p in mod.split(".") if p]
        for p in parts:
            if p.startswith("astrbot_plugin_"):
                return p, p
        if len(parts) >= 2 and parts[-1] == "main":
            return parts[-2], parts[-2]
        fallback = parts[-1] if parts else "unknown_plugin"
        return fallback, fallback

    @staticmethod
    def _extract_event_and_req(args: tuple[Any, ...], kwargs: dict[str, Any]) -> tuple[Any, Any]:
        """Locate (event, req) regardless of whether handler is bound or unbound."""
        event = kwargs.get("event")
        req = kwargs.get("req") or kwargs.get("request")
        if event is not None and req is not None:
            return event, req
        for arg in args:
            if arg is None:
                continue
            if req is None and (
                hasattr(arg, "prompt")
                or hasattr(arg, "system_prompt")
                or hasattr(arg, "extra_user_content_parts")
            ):
                req = arg
                continue
            if event is None and (
                hasattr(arg, "unified_msg_origin")
                or hasattr(arg, "session_id")
                or hasattr(arg, "plain_result")
            ):
                event = arg
        return event, req

    @staticmethod
    def _record_plugin_delta(
        event: Any,
        req: Any,
        before: dict[str, int] | None,
        plugin_name: str,
        display_name: str,
    ) -> None:
        """Compute and attribute context delta for a single wrapped plugin handler."""
        try:
            if before is None or req is None or event is None:
                return
            after = snapshot_request(req)
            d_sys = max(0, after["system"] - before["system"])
            d_kb_extra = max(0, after["kb_extra"] - before["kb_extra"])
            d_extra = max(0, after["extra"] - before["extra"]) + d_kb_extra
            d_prompt = max(0, after["user_text"] - before["user_text"])
            d_tools = max(0, after["tools"] - before["tools"])
            d_hist = max(
                0,
                (after["history_chat"] + after["history_tool"])
                - (before["history_chat"] + before["history_tool"]),
            )
            d_total = d_sys + d_extra + d_prompt + d_tools + d_hist
            if d_total <= 0:
                return
            if d_kb_extra > 0:
                cur_pkb = int(getattr(event, "_token_cost_plugin_kb_extra", 0) or 0)
                event._token_cost_plugin_kb_extra = cur_pkb + d_kb_extra
            bucket = getattr(event, "_token_cost_by_plugin", None)
            if not isinstance(bucket, dict):
                bucket = {}
                event._token_cost_by_plugin = bucket
            item = bucket.setdefault(
                plugin_name,
                {
                    "name": plugin_name,
                    "display_name": display_name,
                    "total": 0,
                    "system": 0,
                    "extra": 0,
                    "prompt": 0,
                    "tools": 0,
                    "history": 0,
                },
            )
            item["total"] += d_total
            item["system"] += d_sys
            item["extra"] += d_extra
            item["prompt"] += d_prompt
            item["tools"] += d_tools
            item["history"] += d_hist
        except Exception:
            pass

    def _ensure_plugin_hooks_wrapped(self) -> None:
        """Non-invasively wrap OnLLMRequestEvent handlers to measure per-plugin injection."""
        try:
            from astrbot.core.star.star_handler import EventType, star_handlers_registry
        except Exception:
            return

        try:
            ev_type = getattr(EventType, "OnLLMRequestEvent", None)
            if ev_type is None:
                return
            handlers = star_handlers_registry.get_handlers_by_event_type(ev_type)
        except Exception:
            return

        own_mod = str(getattr(self, "__module__", "") or "")
        for h in handlers or []:
            try:
                mod_path = str(getattr(h, "handler_module_path", "") or "")
                if (
                    mod_path == own_mod
                    or "astrbot_plugin_token_cost" in mod_path
                    or "astrbot.core.knowledge_base" in mod_path
                    or (own_mod and mod_path.endswith(own_mod))
                ):
                    continue
                orig = getattr(h, "handler", None)
                if orig is None or getattr(orig, "_token_cost_wrapped", False):
                    continue

                plugin_name, display_name = self._resolve_plugin_identity(mod_path)
                recorder = self._record_plugin_delta
                extractor = self._extract_event_and_req

                if inspect.isasyncgenfunction(orig):

                    @functools.wraps(orig)
                    async def _instrumented_gen(
                        *args: Any,
                        _orig: Any = orig,
                        _pname: str = plugin_name,
                        _dname: str = display_name,
                        _rec: Any = recorder,
                        _ext: Any = extractor,
                        **kwargs: Any,
                    ):
                        event, req = _ext(args, kwargs)
                        before: dict[str, int] | None = None
                        try:
                            if req is not None:
                                before = snapshot_request(req)
                        except Exception:
                            before = None
                        try:
                            async for item in _orig(*args, **kwargs):
                                yield item
                        finally:
                            _rec(event, req, before, _pname, _dname)

                    wrapped: Any = _instrumented_gen
                else:

                    @functools.wraps(orig)
                    async def _instrumented_coro(
                        *args: Any,
                        _orig: Any = orig,
                        _pname: str = plugin_name,
                        _dname: str = display_name,
                        _rec: Any = recorder,
                        _ext: Any = extractor,
                        **kwargs: Any,
                    ) -> Any:
                        event, req = _ext(args, kwargs)
                        before: dict[str, int] | None = None
                        try:
                            if req is not None:
                                before = snapshot_request(req)
                        except Exception:
                            before = None
                        res = _orig(*args, **kwargs)
                        if inspect.isawaitable(res):
                            res = await res
                        _rec(event, req, before, _pname, _dname)
                        return res

                    wrapped = _instrumented_coro

                wrapped._token_cost_wrapped = True  # type: ignore[attr-defined]
                wrapped._token_cost_orig = orig  # type: ignore[attr-defined]
                h.handler = wrapped
                self._wrapped_handlers.append((h, orig))
            except Exception:
                continue

    def _unwrap_plugin_hooks(self) -> None:
        """Restore all wrapped OnLLMRequestEvent handlers on plugin unload."""
        for h, orig in self._wrapped_handlers:
            try:
                cur = getattr(h, "handler", None)
                if getattr(cur, "_token_cost_wrapped", False):
                    h.handler = orig
            except Exception:
                pass
        self._wrapped_handlers.clear()

    async def initialize(self) -> None:
        """Initialize SQLite store, load pricing config, and register Web API routes."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            self.pricing_cfg = load_pricing_config(self.data_dir, self.config)
        except Exception as e:
            logger.warning("[token_cost] 加载定价配置失败，使用默认值: %s", e)

        try:
            await self.store.init()
            retain = self._retain_days()
            if retain > 0:
                await self.store.prune_older_than(retain)
            self._last_prune_ts = time.monotonic()
        except Exception as e:
            logger.warning("[token_cost] 初始化 SQLite 存储失败: %s", e)

        try:
            self.web_api.register_routes()
        except Exception as e:
            logger.warning("[token_cost] 注册 Web API 路由失败: %s", e)

        self._ensure_plugin_hooks_wrapped()
        self._ensure_providers_wrapped()

    async def terminate(self) -> None:
        """Cleanly unwrap hooks/providers and close SQLite resources on plugin unload."""
        self._unwrap_plugin_hooks()
        self._unwrap_providers()
        self._pending_snapshots.clear()
        try:
            await self.store.close()
        except Exception as e:
            logger.warning("[token_cost] 关闭存储连接失败: %s", e)

    def _ensure_providers_wrapped(self) -> None:
        """Non-invasively wrap Provider.text_chat and text_chat_stream to capture all real LLM HTTP calls."""
        providers: list[Any] = []
        try:
            if hasattr(self.context, "get_all_providers"):
                providers.extend(self.context.get_all_providers() or [])
        except Exception:
            pass
        try:
            if hasattr(self.context, "get_using_provider"):
                p = self.context.get_using_provider()
                if p is not None:
                    providers.append(p)
        except Exception:
            pass

        seen_ids: set[int] = set()
        for prov in providers:
            if prov is None or id(prov) in seen_ids:
                continue
            seen_ids.add(id(prov))
            for method_name in ("text_chat", "text_chat_stream"):
                try:
                    orig = getattr(prov, method_name, None)
                    if orig is None or not callable(orig):
                        continue
                    if getattr(orig, "_token_cost_prov_wrapped", False):
                        continue

                    plugin_self = self
                    if method_name == "text_chat_stream" or inspect.isasyncgenfunction(orig):

                        @functools.wraps(orig)
                        async def _wrapped_stream(
                            *args: Any,
                            _orig: Any = orig,
                            _prov: Any = prov,
                            _pself: Any = plugin_self,
                            **kwargs: Any,
                        ):
                            if _IN_PROVIDER_CALL.get():
                                stream = _orig(*args, **kwargs)
                                if inspect.isawaitable(stream):
                                    stream = await stream
                                async for chunk in stream:
                                    yield chunk
                                return

                            tok = _IN_PROVIDER_CALL.set(True)
                            last_usage_resp: Any = None
                            try:
                                stream = _orig(*args, **kwargs)
                                if inspect.isawaitable(stream):
                                    stream = await stream
                                async for chunk in stream:
                                    try:
                                        u = extract_response_usage(chunk)
                                        if (
                                            u["input_other"]
                                            + u["input_cached"]
                                            + u["cache_creation"]
                                            + u["output_total"]
                                        ) > 0:
                                            last_usage_resp = chunk
                                    except Exception:
                                        pass
                                    yield chunk
                            finally:
                                _IN_PROVIDER_CALL.reset(tok)
                                if last_usage_resp is not None:
                                    try:
                                        await _pself._record_provider_response(
                                            _prov, last_usage_resp, args, kwargs
                                        )
                                    except Exception as rec_err:
                                        logger.debug(
                                            "[token_cost] stream 记录异常: %s", rec_err
                                        )

                        wrapped_fn: Any = _wrapped_stream
                    else:

                        @functools.wraps(orig)
                        async def _wrapped_chat(
                            *args: Any,
                            _orig: Any = orig,
                            _prov: Any = prov,
                            _pself: Any = plugin_self,
                            **kwargs: Any,
                        ) -> Any:
                            if _IN_PROVIDER_CALL.get():
                                res = _orig(*args, **kwargs)
                                return await res if inspect.isawaitable(res) else res

                            tok = _IN_PROVIDER_CALL.set(True)
                            try:
                                res = _orig(*args, **kwargs)
                                resp = await res if inspect.isawaitable(res) else res
                            finally:
                                _IN_PROVIDER_CALL.reset(tok)

                            if resp is not None:
                                try:
                                    await _pself._record_provider_response(prov=_prov, resp=resp, args=args, kwargs=kwargs)
                                except Exception as rec_err:
                                    logger.debug("[token_cost] text_chat 记录异常: %s", rec_err)
                            return resp

                        wrapped_fn = _wrapped_chat

                    wrapped_fn._token_cost_prov_wrapped = True  # type: ignore[attr-defined]
                    wrapped_fn._token_cost_prov_orig = orig  # type: ignore[attr-defined]
                    setattr(prov, method_name, wrapped_fn)
                    self._wrapped_providers.append((prov, method_name, orig))
                except Exception:
                    continue

    def _unwrap_providers(self) -> None:
        """Restore all wrapped Provider methods on plugin unload."""
        for prov, method_name, orig in self._wrapped_providers:
            try:
                cur = getattr(prov, method_name, None)
                if getattr(cur, "_token_cost_prov_wrapped", False):
                    setattr(prov, method_name, orig)
            except Exception:
                pass
        self._wrapped_providers.clear()

    @staticmethod
    def _build_step_est(args: tuple[Any, ...], kwargs: dict[str, Any]) -> dict[str, Any]:
        """Build 10-dim attribution estimates from Provider.text_chat(_stream) arguments for follow-up tool steps."""
        prompt = kwargs.get("prompt")
        if prompt is None and args:
            prompt = args[0] if isinstance(args[0], str) else ""
        contexts = kwargs.get("contexts") or []
        req_proxy = SimpleNamespace(
            prompt=prompt or "",
            image_urls=kwargs.get("image_urls") or [],
            audio_urls=kwargs.get("audio_urls") or [],
            system_prompt=kwargs.get("system_prompt") or "",
            contexts=contexts,
            func_tool=kwargs.get("func_tool"),
            extra_user_content_parts=[],
        )
        snap = snapshot_request(req_proxy)
        tcr = kwargs.get("tool_calls_result")
        if tcr:
            try:
                tcr_list = tcr if isinstance(tcr, list) else [tcr]
                extra_tool_tok = 0
                for item in tcr_list:
                    extra_tool_tok += estimate_str_tokens(str(item)[:8000], structured=True)
                snap["history_tool"] = snap.get("history_tool", 0) + extra_tool_tok
            except Exception:
                pass
        return compute_attribution_delta(snap, snap)

    async def _record_provider_response(
        self,
        prov: Any,
        resp: Any,
        args: tuple[Any, ...],
        kwargs: dict[str, Any],
    ) -> None:
        """Record a completed provider response (active chat turn/tool-loop step OR standalone background call)."""
        if resp is None or getattr(resp, "_token_cost_recorded", False):
            return
        usage = extract_response_usage(resp)
        if (
            usage["input_other"]
            + usage["input_cached"]
            + usage["cache_creation"]
            + usage["output_total"]
        ) <= 0:
            return
        try:
            resp._token_cost_recorded = True
        except Exception:
            pass

        prov_id = ""
        prov_model = ""
        try:
            meta_fn = getattr(prov, "meta", None)
            p_meta = meta_fn() if callable(meta_fn) else None
            prov_id = str(getattr(p_meta, "id", "") or "")
            get_m = getattr(prov, "get_model", None)
            prov_model = str((get_m() if callable(get_m) else "") or getattr(p_meta, "model", "") or "")
        except Exception:
            pass

        chat_ctx = _ACTIVE_CHAT_CTX.get()
        is_active_chat = (
            isinstance(chat_ctx, dict)
            and (time.monotonic() - float(chat_ctx.get("created_mono", 0))) < 300.0
        )

        if is_active_chat:
            chat_ctx["step"] = int(chat_ctx.get("step", 0)) + 1
            chat_ctx["recorded_by_provider"] = True
            step_num = chat_ctx["step"]
            c_meta = chat_ctx.get("meta") or {}
            has_tool_call = bool(
                getattr(resp, "tools_call_name", None) or getattr(resp, "tools_call_args", None)
            )
            source_type = "chat_tool" if has_tool_call else "chat"
            est = (
                chat_ctx.get("est")
                if step_num == 1 and isinstance(chat_ctx.get("est"), dict)
                else self._build_step_est(args, kwargs)
            )
            umo = str(c_meta.get("umo") or kwargs.get("session_id") or "")
            session_label = str(c_meta.get("session_label") or format_session_label(umo))
            provider_id = prov_id or str(c_meta.get("provider_id") or "")
            model = str(usage.get("model") or kwargs.get("model") or c_meta.get("model") or prov_model or "").strip()
            prompt_preview = str(c_meta.get("prompt_preview") or "")
            if step_num > 1 and has_tool_call:
                tools_called = getattr(resp, "tools_call_name", None)
                if isinstance(tools_called, list) and tools_called:
                    t_names = ", ".join(str(x) for x in tools_called[:3])
                    prompt_preview = f"[工具调用: {t_names}] {prompt_preview}".strip()
        else:
            source_type = "background"
            est = {}
            umo = str(kwargs.get("session_id") or "")
            session_label = format_session_label(umo) if umo else "后台任务 / 插件调用"
            provider_id = prov_id
            model = str(usage.get("model") or kwargs.get("model") or prov_model or "").strip()
            prompt_preview = ""
            raw_prompt = kwargs.get("prompt")
            if raw_prompt is None and args and isinstance(args[0], str):
                raw_prompt = args[0]
            if self._record_prompt_preview() and raw_prompt:
                single_line = " ".join(str(raw_prompt).strip().split())
                prompt_preview = single_line[:40] + ("…" if len(single_line) > 40 else "")

        has_attr = isinstance(est, dict) and any(
            isinstance(v, (int, float)) and v > 0 for v in est.values()
        )
        record = {
            "created_at": datetime.now(UTC).isoformat(),
            "umo": umo,
            "session_label": session_label,
            "provider_id": provider_id,
            "model": model or "unknown",
            "prompt_preview": prompt_preview,
            "input_other": usage["input_other"],
            "input_cached": usage["input_cached"],
            "cache_creation": usage["cache_creation"],
            "output_total": usage["output_total"],
            "output_reasoning": usage["output_reasoning"],
            "est": est if isinstance(est, dict) else {},
            "has_attribution": has_attr,
            "source_type": source_type,
        }
        await self.store.insert_turn(record)
        retain = self._retain_days()
        now_mono = time.monotonic()
        if retain > 0 and (now_mono - self._last_prune_ts) >= 86400:
            self._last_prune_ts = now_mono
            await self.store.prune_older_than(retain)

    @filter.on_llm_request(priority=100000)
    async def on_llm_request_head(self, event: AstrMessageEvent, req: ProviderRequest) -> None:
        """Read-only head snapshot before other plugins mutate the request."""
        try:
            self._ensure_plugin_hooks_wrapped()
            self._ensure_providers_wrapped()
            _ACTIVE_CHAT_CTX.set(None)
            if event is not None:
                event._token_cost_by_plugin = {}
                event._token_cost_plugin_kb_extra = 0
            if len(self._pending_snapshots) >= 1024:
                self._pending_snapshots.pop(next(iter(self._pending_snapshots)))
            self._pending_snapshots[id(req)] = snapshot_request(req)
        except Exception as e:
            logger.debug("[token_cost] head 快照异常: %s", e)

    @filter.on_llm_request(priority=-100000)
    async def on_llm_request_tail(self, event: AstrMessageEvent, req: ProviderRequest) -> None:
        """Read-only tail snapshot after all plugins finish mutating the request."""
        try:
            initial = self._pending_snapshots.pop(id(req), None)
            final = snapshot_request(req)
            plugin_kb_extra = int(getattr(event, "_token_cost_plugin_kb_extra", 0) or 0)
            est = (
                compute_attribution_delta(initial, final, plugin_kb_extra=plugin_kb_extra)
                if initial is not None
                else compute_attribution_delta(final, final, plugin_kb_extra=plugin_kb_extra)
            )
            by_plugin_map = getattr(event, "_token_cost_by_plugin", None)
            if isinstance(by_plugin_map, dict) and by_plugin_map:
                est["by_plugin"] = list(by_plugin_map.values())
            umo = str(
                getattr(event, "unified_msg_origin", None)
                or getattr(event, "session_id", None)
                or ""
            )
            prompt_text = str(getattr(req, "prompt", "") or "").strip()
            preview = ""
            if self._record_prompt_preview() and prompt_text:
                single_line = " ".join(prompt_text.split())
                preview = single_line[:40] + ("…" if len(single_line) > 40 else "")

            model = str(getattr(req, "model", "") or "").strip()
            provider_id = ""
            try:
                prov = self.context.get_using_provider(umo=umo or None)
                if prov is not None:
                    meta = prov.meta() if callable(getattr(prov, "meta", None)) else None
                    provider_id = str(getattr(meta, "id", "") or "")
                    if not model:
                        model = str(prov.get_model() or getattr(meta, "model", "") or "")
            except Exception:
                pass

            chat_ctx = {
                "event": event,
                "est": est,
                "meta": {
                    "umo": umo,
                    "session_label": format_session_label(umo),
                    "provider_id": provider_id,
                    "model": model,
                    "prompt_preview": preview,
                },
                "step": 0,
                "recorded_by_provider": False,
                "created_mono": time.monotonic(),
            }
            _ACTIVE_CHAT_CTX.set(chat_ctx)
            if event is not None:
                event._token_cost_attr = est
                event._token_cost_meta = chat_ctx["meta"]
                event._token_cost_chat_ctx = chat_ctx
        except Exception as e:
            logger.debug("[token_cost] tail 快照异常: %s", e)

    @filter.on_llm_response()
    async def on_llm_response(self, event: AstrMessageEvent, resp: LLMResponse) -> None:
        """Fallback recorder when provider wrapper didn't intercept the response; also resets active chat ctx."""
        chat_ctx = _ACTIVE_CHAT_CTX.get()
        _ACTIVE_CHAT_CTX.set(None)
        if event is None or resp is None:
            return
        try:
            ev_ctx = getattr(event, "_token_cost_chat_ctx", None) or chat_ctx
            if getattr(resp, "_token_cost_recorded", False) or (
                isinstance(ev_ctx, dict) and ev_ctx.get("recorded_by_provider")
            ):
                return
            usage = extract_response_usage(resp)
            if (
                usage["input_other"]
                + usage["input_cached"]
                + usage["cache_creation"]
                + usage["output_total"]
            ) <= 0:
                return
            meta = getattr(event, "_token_cost_meta", None) or {}
            est = getattr(event, "_token_cost_attr", None)
            # Consume attribution snapshot once so follow-up responses don't reuse stale data
            event._token_cost_attr = None

            umo = str(
                meta.get("umo")
                or getattr(event, "unified_msg_origin", None)
                or getattr(event, "session_id", None)
                or ""
            )
            model = str(usage.get("model") or meta.get("model") or "").strip()
            provider_id = str(meta.get("provider_id") or "")

            if not model and umo:
                try:
                    prov = self.context.get_using_provider(umo=umo)
                    if prov is not None:
                        model = str(prov.get_model() or "")
                except Exception:
                    pass

            record = {
                "created_at": datetime.now(UTC).isoformat(),
                "umo": umo,
                "session_label": meta.get("session_label") or format_session_label(umo),
                "provider_id": provider_id,
                "model": model or "unknown",
                "prompt_preview": str(meta.get("prompt_preview") or ""),
                "input_other": usage["input_other"],
                "input_cached": usage["input_cached"],
                "cache_creation": usage["cache_creation"],
                "output_total": usage["output_total"],
                "output_reasoning": usage["output_reasoning"],
                "est": est if isinstance(est, dict) else {},
                "has_attribution": isinstance(est, dict)
                and sum(v for v in est.values() if isinstance(v, (int, float))) > 0,
            }
            await self.store.insert_turn(record)
            retain = self._retain_days()
            now_mono = time.monotonic()
            if retain > 0 and (now_mono - self._last_prune_ts) >= 86400:
                self._last_prune_ts = now_mono
                await self.store.prune_older_than(retain)
        except Exception as e:
            logger.warning("[token_cost] 响应记录异常: %s", e)

    @filter.command("cost")
    async def cmd_cost(self, event: AstrMessageEvent, range_arg: str = "today"):
        """查询 Token 消耗与花费摘要: /cost [today|7d|month|all]"""
        try:
            raw_arg = str(range_arg or "today").strip().lower()
            alias = {"今日": "today", "今天": "today", "7天": "7d", "本月": "month", "全部": "all"}
            range_key = alias.get(raw_arg, raw_arg)
            if range_key not in ("today", "7d", "30d", "month", "all"):
                range_key = "today"

            tz = resolve_timezone(self.context)
            start_utc, end_utc, prev_start, prev_end, bucket_mode = compute_time_windows(
                range_key, tz=tz
            )
            pricing_cfg = self.get_pricing_config()
            include_bg = bool(pricing_cfg.get("include_background", False))
            all_rows = await self.store.fetch_rows(
                start_utc=start_utc, end_utc=end_utc, include_background=include_bg
            )
            agg = aggregate_summary(all_rows, [], pricing_cfg, bucket_mode=bucket_mode, tz=tz)
            kpis = agg["kpis"]
            cur = pricing_cfg["currency"]
            rate = float(pricing_cfg["usd_to_cny"] or 7.2)
            sym = "￥" if cur == "CNY" else "$"
            factor = rate if cur == "CNY" else 1.0

            label_map = {
                "today": "今日",
                "7d": "近 7 天",
                "30d": "近 30 天",
                "month": "本月",
                "all": "全部累计",
            }
            total_cost = kpis["cost_usd"] * factor
            saved_cost = kpis["cache_savings_usd"] * factor

            lines = [
                f"📊 Token 花费统计（{label_map[range_key]}）",
                f"总花费：{sym}{total_cost:.4f}（缓存节省 {sym}{saved_cost:.4f} · 命中率 {kpis['cache_hit_rate']:.1f}%）",
                (
                    f"总用量：{kpis['total_tokens']:,} tokens（输入 {kpis['input_other']:,} / "
                    f"缓存 {kpis['input_cached']:,} / 输出 {kpis['output_total']:,} · {kpis['calls']} 次调用）"
                ),
            ]
            top_models = agg["models"][:3]
            if top_models:
                lines.append("模型 Top：")
                for m in top_models:
                    mc = m["cost_usd"] * factor
                    lines.append(f"  - {m['model']}: {sym}{mc:.4f}（{m['calls']} 次）")

            umo = str(getattr(event, "unified_msg_origin", None) or "")
            if umo:
                sess_rows = [r for r in all_rows if r.get("umo") == umo]
                sess_agg = aggregate_summary(sess_rows, [], pricing_cfg, tz=tz)
                sc = sess_agg["kpis"]["cost_usd"] * factor
                lines.append(
                    f"本会话：{sym}{sc:.4f}（{sess_agg['kpis']['calls']} 次 · {sess_agg['kpis']['total_tokens']:,} tokens）"
                )
            if not include_bg:
                bg_cnt = await self.store.count_background_records()
                if bg_cnt > 0:
                    lines.append(f"（另有 {bg_cnt} 次后台插件调用未计入，可在面板顶部开启「含后台」对账）")

            yield event.plain_result("\n".join(lines))
        except Exception as e:
            logger.warning("[token_cost] /cost 命令执行失败: %s", e)
            yield event.plain_result(f"查询 Token 花费失败：{e}")
