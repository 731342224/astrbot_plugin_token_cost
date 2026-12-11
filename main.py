"""AstrBot plugin entry point for lightweight Token Cost & Full Breakdown Dashboard."""

from __future__ import annotations

from contextvars import ContextVar
from datetime import UTC, datetime
import functools
import inspect
from pathlib import Path
import re
import sys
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
from .web_api import PLUGIN_NAME, TokenCostWebApi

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
        self._wrapped_handlers: list[tuple[Any, Any, Any, bool]] = []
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

    def _build_plugin_lookup(self) -> tuple[dict[str, tuple[str, str]], dict[str, tuple[str, str]]]:
        """Build lookup maps (by_module_path, by_dir_name) for loaded AstrBot plugins."""
        by_mod: dict[str, tuple[str, str]] = {}
        by_dir: dict[str, tuple[str, str]] = {}
        candidates: list[Any] = []
        try:
            from astrbot.core.star.star import star_map

            if isinstance(star_map, dict):
                candidates.extend(star_map.values())
        except Exception:
            pass
        try:
            if hasattr(self.context, "get_all_stars"):
                stars = self.context.get_all_stars()
                if stars:
                    candidates.extend(stars)
        except Exception:
            pass

        for meta in candidates:
            if meta is None:
                continue
            name = str(getattr(meta, "name", "") or "").strip()
            disp = str(getattr(meta, "display_name", "") or name).strip() or name
            if not name or name == PLUGIN_NAME:
                continue
            mod_path = str(getattr(meta, "module_path", "") or "").strip()
            root_dir = str(getattr(meta, "root_dir_name", "") or "").strip()
            if mod_path:
                by_mod[mod_path] = (name, disp)
                parts = [p for p in mod_path.split(".") if p]
                if len(parts) >= 3 and parts[0] == "data" and parts[1] == "plugins":
                    by_mod.setdefault(".".join(parts[:3]), (name, disp))
                    by_dir.setdefault(parts[2], (name, disp))
            if root_dir and root_dir != PLUGIN_NAME:
                by_dir[root_dir] = (name, disp)
        return by_mod, by_dir

    def _detect_caller_plugin(self) -> tuple[str, str]:
        """Inspect current Python call stack to identify which plugin/system initiated an LLM call."""
        by_mod, by_dir = self._build_plugin_lookup()
        saw_astrbot_core = False
        frame: Any = None
        try:
            frame = sys._getframe(1)
            depth = 0
            while frame is not None and depth < 64:
                depth += 1
                mod = str(frame.f_globals.get("__name__") or "")
                fname = str(frame.f_code.co_filename or "").replace("\\", "/")

                if PLUGIN_NAME in mod or f"/{PLUGIN_NAME}/" in fname:
                    frame = frame.f_back
                    continue

                if mod.startswith("astrbot."):
                    saw_astrbot_core = True
                elif mod:
                    if mod in by_mod:
                        return by_mod[mod]
                    # Check package prefix matches (e.g. data.plugins.foo.bar -> data.plugins.foo)
                    cur_mod = mod
                    while "." in cur_mod:
                        cur_mod = cur_mod.rsplit(".", 1)[0]
                        if cur_mod in by_mod:
                            return by_mod[cur_mod]

                m = re.search(r"(?:^|/)data/plugins/([^/]+)/", fname)
                if m:
                    dir_name = m.group(1)
                    if dir_name and dir_name != PLUGIN_NAME:
                        return by_dir.get(dir_name) or (dir_name, dir_name)

                parts = [p for p in mod.split(".") if p]
                if len(parts) >= 3 and parts[0] == "data" and parts[1] == "plugins":
                    dir_name = parts[2]
                    if dir_name and dir_name != PLUGIN_NAME:
                        return by_dir.get(dir_name) or (dir_name, dir_name)
                for p in parts:
                    if p.startswith("astrbot_plugin_") and p != PLUGIN_NAME:
                        return by_dir.get(p) or self._resolve_plugin_identity(mod)

                frame = frame.f_back
        except Exception:
            pass
        finally:
            frame = None

        if saw_astrbot_core:
            return "__astrbot_core__", "AstrBot 系统内置"
        return "__unknown_bg__", "未知后台调用"

    @staticmethod
    def _extract_tool_call_info(obj: Any) -> tuple[bool, list[str]]:
        """Detect whether a response or stream chunk invokes tools and extract tool names."""
        if obj is None:
            return False, []
        has_tc = False
        names: list[str] = []

        def _add_name(raw_name: Any) -> None:
            s = str(raw_name or "").strip()
            if s and s not in names:
                names.append(s)

        tcn = getattr(obj, "tools_call_name", None)
        if isinstance(tcn, (list, tuple)):
            for item in tcn:
                _add_name(item)
            if tcn:
                has_tc = True
        elif isinstance(tcn, str) and tcn.strip():
            _add_name(tcn)
            has_tc = True

        if getattr(obj, "tools_call_args", None) or getattr(obj, "tools_call_ids", None):
            has_tc = True
        if str(getattr(obj, "role", "") or "").lower() == "tool":
            has_tc = True

        raw = getattr(obj, "raw_completion", None)
        if raw is not None:
            choices = getattr(raw, "choices", None)
            if choices is None and isinstance(raw, dict):
                choices = raw.get("choices")
            if isinstance(choices, list) and choices:
                c0 = choices[0]
                finish = getattr(c0, "finish_reason", None)
                if finish is None and isinstance(c0, dict):
                    finish = c0.get("finish_reason")
                if str(finish or "").lower() == "tool_calls":
                    has_tc = True
                for attr in ("message", "delta"):
                    msg = getattr(c0, attr, None)
                    if msg is None and isinstance(c0, dict):
                        msg = c0.get(attr)
                    if msg is None:
                        continue
                    tcs = getattr(msg, "tool_calls", None)
                    if tcs is None and isinstance(msg, dict):
                        tcs = msg.get("tool_calls")
                    if tcs:
                        has_tc = True
                        tc_list = tcs if isinstance(tcs, (list, tuple)) else [tcs]
                        for tc in tc_list:
                            fn = getattr(tc, "function", None)
                            if fn is None and isinstance(tc, dict):
                                fn = tc.get("function")
                            fn_name = getattr(fn, "name", None) if fn is not None else None
                            if fn_name is None and isinstance(fn, dict):
                                fn_name = fn.get("name")
                            if fn_name is None:
                                fn_name = getattr(tc, "name", None) or (
                                    tc.get("name") if isinstance(tc, dict) else None
                                )
                            _add_name(fn_name)

        return has_tc, names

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

    @staticmethod
    def _is_hook_wrapped(fn: Any) -> bool:
        """Walk partial / __wrapped__ layers to avoid double-wrapping across plugin hot-reloads."""
        cur = fn
        seen: set[int] = set()
        while cur is not None and id(cur) not in seen:
            seen.add(id(cur))
            if getattr(cur, "_token_cost_wrapped", False):
                return True
            if isinstance(cur, functools.partial):
                cur = cur.func
            else:
                cur = getattr(cur, "__wrapped__", None)
        return False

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
                if orig is None or self._is_hook_wrapped(orig):
                    continue

                is_partial = isinstance(orig, functools.partial)
                raw_fn = orig.func if is_partial else orig
                if raw_fn is None or not callable(raw_fn) or self._is_hook_wrapped(raw_fn):
                    continue

                plugin_name, display_name = self._resolve_plugin_identity(mod_path)
                recorder = self._record_plugin_delta
                extractor = self._extract_event_and_req

                if inspect.isasyncgenfunction(raw_fn):

                    @functools.wraps(raw_fn)
                    async def _instrumented_gen(
                        *args: Any,
                        _orig: Any = raw_fn,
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

                    wrapped_fn: Any = _instrumented_gen
                else:

                    @functools.wraps(raw_fn)
                    async def _instrumented_coro(
                        *args: Any,
                        _orig: Any = raw_fn,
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

                    wrapped_fn = _instrumented_coro

                wrapped_fn._token_cost_wrapped = True  # type: ignore[attr-defined]
                wrapped_fn._token_cost_orig = raw_fn  # type: ignore[attr-defined]

                if is_partial:
                    # Keep functools.partial outer wrapper so AstrBot StarManager recognizes it as already bound.
                    final_handler: Any = functools.partial(
                        wrapped_fn, *orig.args, **(orig.keywords or {})
                    )
                    try:
                        final_handler._token_cost_wrapped = True  # type: ignore[attr-defined]
                        final_handler._token_cost_orig = orig  # type: ignore[attr-defined]
                    except Exception:
                        pass
                else:
                    final_handler = wrapped_fn

                h.handler = final_handler
                self._wrapped_handlers.append((h, orig, raw_fn, is_partial))
            except Exception:
                continue

    def _unwrap_plugin_hooks(self) -> None:
        """Restore all wrapped OnLLMRequestEvent handlers on plugin unload."""
        for h, orig, raw_fn, was_partial in self._wrapped_handlers:
            try:
                cur = getattr(h, "handler", None)
                if cur is None or not self._is_hook_wrapped(cur):
                    continue
                if isinstance(cur, functools.partial):
                    if (
                        was_partial
                        and cur.args == orig.args
                        and (cur.keywords or {}) == (orig.keywords or {})
                    ):
                        h.handler = orig
                    else:
                        h.handler = functools.partial(
                            raw_fn, *cur.args, **(cur.keywords or {})
                        )
                else:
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

                            caller_plugin, caller_display = _pself._detect_caller_plugin()
                            tok = _IN_PROVIDER_CALL.set(True)
                            last_usage_resp: Any = None
                            stream_has_tc = False
                            stream_tc_names: list[str] = []
                            try:
                                stream = _orig(*args, **kwargs)
                                if inspect.isawaitable(stream):
                                    stream = await stream
                                async for chunk in stream:
                                    try:
                                        c_has_tc, c_names = _pself._extract_tool_call_info(chunk)
                                        if c_has_tc:
                                            stream_has_tc = True
                                        for nm in c_names:
                                            if nm not in stream_tc_names:
                                                stream_tc_names.append(nm)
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
                                            _prov,
                                            last_usage_resp,
                                            args,
                                            kwargs,
                                            caller_plugin=caller_plugin,
                                            caller_display=caller_display,
                                            extra_has_tool_call=stream_has_tc,
                                            extra_tool_names=stream_tc_names,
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

                            caller_plugin, caller_display = _pself._detect_caller_plugin()
                            tok = _IN_PROVIDER_CALL.set(True)
                            try:
                                res = _orig(*args, **kwargs)
                                resp = await res if inspect.isawaitable(res) else res
                            finally:
                                _IN_PROVIDER_CALL.reset(tok)

                            if resp is not None:
                                try:
                                    await _pself._record_provider_response(
                                        prov=_prov,
                                        resp=resp,
                                        args=args,
                                        kwargs=kwargs,
                                        caller_plugin=caller_plugin,
                                        caller_display=caller_display,
                                    )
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
    def _build_step_est(
        args: tuple[Any, ...],
        kwargs: dict[str, Any],
        base_est: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Build 10-dim attribution estimates for follow-up tool steps, carrying forward plugin & KB shares."""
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
        step_est: dict[str, Any] = compute_attribution_delta(snap, snap)
        if not isinstance(base_est, dict) or not base_est:
            return step_est

        base_sys = max(0, int(base_est.get("injected_system", 0) or 0))
        carry_sys = min(base_sys, step_est["system_base"])
        step_est["system_base"] -= carry_sys
        step_est["injected_system"] = carry_sys

        base_tools = max(0, int(base_est.get("injected_tools", 0) or 0))
        carry_tools = min(base_tools, step_est["tools_base"])
        step_est["tools_base"] -= carry_tools
        step_est["injected_tools"] = carry_tools

        prev_extra = max(0, int(base_est.get("injected_extra", 0) or 0))
        prev_prompt = max(0, int(base_est.get("injected_prompt", 0) or 0))
        prev_hist = max(0, int(base_est.get("injected_history", 0) or 0))
        carry_kb = max(0, int(base_est.get("knowledge_base", 0) or 0) - step_est["knowledge_base"])

        pool = step_est["history_chat"] + step_est["user_text"]
        need = prev_extra + prev_prompt + prev_hist + carry_kb
        inj_extra = inj_prompt = inj_hist = add_kb = 0
        if need > 0 and pool > 0:
            scale = min(1.0, pool / need)
            inj_extra = int(round(prev_extra * scale))
            inj_prompt = int(round(prev_prompt * scale))
            inj_hist = int(round(prev_hist * scale))
            add_kb = int(round(carry_kb * scale))
            overflow = (inj_extra + inj_prompt + inj_hist + add_kb) - pool
            if overflow > 0:
                vals = [inj_extra, inj_hist, inj_prompt, add_kb]
                for i in range(4):
                    cut = min(vals[i], overflow)
                    vals[i] -= cut
                    overflow -= cut
                    if overflow <= 0:
                        break
                inj_extra, inj_hist, inj_prompt, add_kb = vals

            deduct = inj_extra + inj_prompt + inj_hist + add_kb
            from_hist = min(step_est["history_chat"], deduct)
            step_est["history_chat"] -= from_hist
            rem = deduct - from_hist
            if rem > 0:
                step_est["user_text"] = max(0, step_est["user_text"] - rem)

        step_est["injected_extra"] = inj_extra
        step_est["injected_prompt"] = inj_prompt
        step_est["injected_history"] = inj_hist
        step_est["knowledge_base"] += add_kb
        step_est["plugin_injected"] = (
            carry_sys + inj_extra + inj_prompt + carry_tools + inj_hist
        )

        raw_by_plugin = base_est.get("by_plugin")
        if isinstance(raw_by_plugin, list) and raw_by_plugin:
            ch_pairs = (
                ("system", base_sys, carry_sys),
                ("extra", prev_extra, inj_extra),
                ("prompt", prev_prompt, inj_prompt),
                ("tools", base_tools, carry_tools),
                ("history", prev_hist, inj_hist),
            )
            carried_plugins: list[dict[str, Any]] = []
            for item in raw_by_plugin:
                if not isinstance(item, dict):
                    continue
                pname = str(item.get("name") or "").strip()
                if not pname:
                    continue
                new_item: dict[str, Any] = {
                    "name": pname,
                    "display_name": str(item.get("display_name") or pname),
                    "total": 0,
                }
                p_sum = 0
                for ch_key, b_val, c_val in ch_pairs:
                    orig_ch = max(0, int(item.get(ch_key, 0) or 0))
                    if orig_ch > 0 and b_val > 0 and c_val > 0:
                        scaled_ch = min(orig_ch, int(round(orig_ch * (c_val / b_val))))
                    else:
                        scaled_ch = 0
                    new_item[ch_key] = scaled_ch
                    p_sum += scaled_ch
                if p_sum > 0:
                    new_item["total"] = p_sum
                    carried_plugins.append(new_item)
            if carried_plugins:
                step_est["by_plugin"] = carried_plugins

        return step_est

    async def _record_provider_response(
        self,
        prov: Any,
        resp: Any,
        args: tuple[Any, ...],
        kwargs: dict[str, Any],
        *,
        caller_plugin: str = "",
        caller_display: str = "",
        extra_has_tool_call: bool = False,
        extra_tool_names: list[str] | None = None,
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

        rec_caller_plugin = ""
        rec_caller_display = ""
        if is_active_chat:
            chat_ctx["step"] = int(chat_ctx.get("step", 0)) + 1
            chat_ctx["recorded_by_provider"] = True
            step_num = chat_ctx["step"]
            c_meta = chat_ctx.get("meta") or {}
            resp_has_tc, resp_tc_names = self._extract_tool_call_info(resp)
            tool_names = list(extra_tool_names or [])
            for nm in resp_tc_names:
                if nm not in tool_names:
                    tool_names.append(nm)
            has_tool_call = bool(extra_has_tool_call or resp_has_tc or tool_names)
            source_type = "chat_tool" if has_tool_call else "chat"
            est = (
                chat_ctx.get("est")
                if step_num == 1 and isinstance(chat_ctx.get("est"), dict)
                else self._build_step_est(args, kwargs, base_est=chat_ctx.get("est"))
            )
            umo = str(c_meta.get("umo") or kwargs.get("session_id") or "")
            session_label = str(c_meta.get("session_label") or format_session_label(umo))
            provider_id = prov_id or str(c_meta.get("provider_id") or "")
            model = str(usage.get("model") or kwargs.get("model") or c_meta.get("model") or prov_model or "").strip()
            prompt_preview = str(c_meta.get("prompt_preview") or "")
            if has_tool_call and tool_names:
                t_names = ", ".join(tool_names[:3])
                prompt_preview = f"[工具调用: {t_names}] {prompt_preview}".strip()
        else:
            source_type = "background"
            est = {}
            rec_caller_plugin = caller_plugin or "__unknown_bg__"
            rec_caller_display = caller_display or "未知后台调用"
            umo = str(kwargs.get("session_id") or "")
            if umo:
                session_label = f"{rec_caller_display} · {format_session_label(umo)}"
            elif rec_caller_plugin != "__unknown_bg__":
                session_label = f"{rec_caller_display} · 后台调用"
            else:
                session_label = "后台任务 / 插件调用"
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
            "caller_plugin": rec_caller_plugin,
            "caller_display_name": rec_caller_display,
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
