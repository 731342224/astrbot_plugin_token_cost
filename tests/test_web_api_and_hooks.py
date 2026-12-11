"""End-to-end tests for Main lifecycle, read-only hooks, /cost command, and Web API handlers."""

from __future__ import annotations

import functools
import inspect
import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace


def _install_astrbot_stubs() -> None:
    """Install lightweight AstrBot & Quart stubs so Main/WebApi can run in pure unittest."""
    if "astrbot" in sys.modules:
        return

    astrbot_mod = types.ModuleType("astrbot")
    api_mod = types.ModuleType("astrbot.api")
    api_mod.logger = SimpleNamespace(
        info=lambda *a, **k: None,
        warning=lambda *a, **k: None,
        debug=lambda *a, **k: None,
        error=lambda *a, **k: None,
    )
    event_mod = types.ModuleType("astrbot.api.event")
    provider_mod = types.ModuleType("astrbot.api.provider")
    star_mod = types.ModuleType("astrbot.api.star")
    web_mod = types.ModuleType("astrbot.api.web")

    class _Filter:
        @staticmethod
        def on_llm_request(priority: int = 0):
            return lambda fn: fn

        @staticmethod
        def on_llm_response():
            return lambda fn: fn

        @staticmethod
        def command(name: str):
            return lambda fn: fn

    class _Star:
        def __init__(self, context):
            self.context = context

        def get_data_dir(self):
            return getattr(self, "_stub_data_dir", Path(tempfile.gettempdir()) / "astrbot_stub")

    class _StarTools:
        _dir: Path | None = None

        @classmethod
        def get_data_dir(cls):
            return cls._dir

    class _AstrMessageEvent:
        pass

    class _ProviderRequest:
        pass

    class _LLMResponse:
        pass

    class _Context:
        pass

    event_mod.filter = _Filter
    event_mod.AstrMessageEvent = _AstrMessageEvent
    provider_mod.ProviderRequest = _ProviderRequest
    provider_mod.LLMResponse = _LLMResponse
    star_mod.Star = _Star
    star_mod.Context = _Context
    star_mod.StarTools = _StarTools
    web_mod.request = SimpleNamespace(query={}, path_params={}, method="GET", json=None)

    core_mod = types.ModuleType("astrbot.core")
    core_star_mod = types.ModuleType("astrbot.core.star")
    core_star_star_mod = types.ModuleType("astrbot.core.star.star")
    core_star_handler_mod = types.ModuleType("astrbot.core.star.star_handler")

    class _RegistryStub:
        def __init__(self) -> None:
            self._items: list[Any] = []

        def get_handlers_by_event_type(self, ev_type: Any, plugins_name: Any = None) -> list[Any]:
            return list(self._items)

    core_star_star_mod.star_map = {}
    core_star_handler_mod.EventType = SimpleNamespace(OnLLMRequestEvent="OnLLMRequestEvent")
    core_star_handler_mod.star_handlers_registry = _RegistryStub()

    sys.modules["astrbot"] = astrbot_mod
    sys.modules["astrbot.api"] = api_mod
    sys.modules["astrbot.api.event"] = event_mod
    sys.modules["astrbot.api.provider"] = provider_mod
    sys.modules["astrbot.api.star"] = star_mod
    sys.modules["astrbot.api.web"] = web_mod
    sys.modules["astrbot.core"] = core_mod
    sys.modules["astrbot.core.star"] = core_star_mod
    sys.modules["astrbot.core.star.star"] = core_star_star_mod
    sys.modules["astrbot.core.star.star_handler"] = core_star_handler_mod


_install_astrbot_stubs()

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from astrbot.api import star as stub_star, web as stub_web
from astrbot.core.star import star as stub_core_star, star_handler as stub_core_handler
from astrbot_plugin_token_cost.main import Main


class _FakeProvider:
    def __init__(self) -> None:
        self.stream_steps: list[Any] = []

    def meta(self):
        return SimpleNamespace(id="prov_1", model="claude-sonnet-4.6")

    def get_model(self):
        return "claude-sonnet-4.6"

    async def text_chat(self, prompt=None, **kwargs):
        return SimpleNamespace(
            usage=SimpleNamespace(input_other=300, input_cached=100, output=850),
            raw_completion=SimpleNamespace(
                model="deepseek-chat",
                usage={"completion_tokens_details": {"reasoning_tokens": 200}},
            ),
        )

    async def text_chat_stream(self, prompt=None, **kwargs):
        for step in self.stream_steps:
            # Also exercise nested call inside stream to verify re-entrancy guard (no double counting!)
            if isinstance(step, dict) and step.get("call_inner"):
                await self.text_chat(prompt="nested-ignored")
            if isinstance(step, dict) and step.get("split_tc_chunk"):
                yield SimpleNamespace(
                    is_chunk=True,
                    tools_call_name=step["split_tc_chunk"],
                    usage=None,
                    raw_completion=None,
                )
            else:
                yield SimpleNamespace(is_chunk=True, usage=None, raw_completion=None)
            yield step["resp"]


class _FakeContext:
    def __init__(self) -> None:
        self.routes: list[tuple] = []
        self.provider = _FakeProvider()

    def register_web_api(self, route, handler, methods, desc):
        self.routes.append((route, handler, methods, desc))

    def get_config(self):
        return {
            "timezone": "Asia/Shanghai",
            "provider_sources": [
                {"id": "src_ds", "name": "DeepSeek Official", "provider_type": "chat_completion"},
                {"id": "src_tts", "name": "TTS", "provider_type": "text_to_speech"},
            ],
            "provider": [
                {
                    "id": "p_ds",
                    "enable": True,
                    "provider_source_id": "src_ds",
                    "model": "deepseek-flash",
                    "model_list": [
                        {"model_name": "mimo-v2.6-pro", "enable": True},
                        {"model_name": "disabled-model", "enable": False},
                    ],
                },
                {
                    "id": "p_disabled",
                    "enable": False,
                    "model": "should-not-appear",
                },
                {
                    "id": "p_tts",
                    "enable": True,
                    "provider_source_id": "src_tts",
                    "model": "edge-tts",
                },
            ],
        }

    def get_all_providers(self):
        return [self.provider]

    def get_using_provider(self, umo=None):
        return self.provider


class WebApiAndHooksTests(unittest.IsolatedAsyncioTestCase):
    async def test_hooks_command_and_web_apis(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            stub_star.StarTools._dir = Path(tmp)
            # Register two third-party plugin OnLLMRequestEvent handlers to test per-plugin attribution
            async def _mem_hook(ev, r):
                r.system_prompt += "\n[长期记忆] 用户偏好简洁回答。"

            async def _search_hook(ev, r):
                r.extra_user_content_parts.append(
                    SimpleNamespace(type="text", text="[网页搜索] 检索到三条网页摘要。")
                )
                r.prompt += "\n[模板约束] 请分点作答。"

            class _FakePluginInstance:
                async def _async_gen_unbound(self_arg, ev, r):
                    r.extra_user_content_parts.append(
                        SimpleNamespace(type="text", text="[插件] 自定义知识库补充片段。")
                    )
                    yield "chunk"

            fake_inst = _FakePluginInstance()

            h_mem = SimpleNamespace(
                handler_module_path="packages.astrbot_plugin_memory.main",
                handler=_mem_hook,
            )
            h_search = SimpleNamespace(
                handler_module_path="packages.astrbot_plugin_websearch.main",
                handler=_search_hook,
            )
            h_gen = SimpleNamespace(
                handler_module_path="packages.astrbot_plugin_gen.main",
                handler=_FakePluginInstance._async_gen_unbound,
            )
            stub_core_star.star_map.clear()
            stub_core_star.star_map["packages.astrbot_plugin_memory.main"] = SimpleNamespace(
                name="astrbot_plugin_memory", display_name="长期记忆助手"
            )
            stub_core_star.star_map["packages.astrbot_plugin_websearch.main"] = SimpleNamespace(
                name="astrbot_plugin_websearch", display_name="网页搜索助手"
            )
            stub_core_star.star_map["packages.astrbot_plugin_gen.main"] = SimpleNamespace(
                name="astrbot_plugin_gen", display_name="异步生成插件"
            )
            stub_core_handler.star_handlers_registry._items = [h_mem, h_search, h_gen]

            ctx = _FakeContext()
            plugin = Main(ctx, {"currency": "CNY", "usd_to_cny": 7.2, "retain_days": 30})
            await plugin.initialize()
            try:
                # Verify 8 routes registered with plugin prefix and static export/clear before <record_id>
                self.assertEqual(len(ctx.routes), 8)
                self.assertTrue(all(r[0].startswith("/astrbot_plugin_token_cost/") for r in ctx.routes))
                paths = [r[0] for r in ctx.routes]
                self.assertIn("/astrbot_plugin_token_cost/plugins", paths)
                self.assertIn("/astrbot_plugin_token_cost/models/delete", paths)
                self.assertLess(
                    paths.index("/astrbot_plugin_token_cost/records/export"),
                    paths.index("/astrbot_plugin_token_cost/records/<record_id>"),
                )
                self.assertLess(
                    paths.index("/astrbot_plugin_token_cost/records/clear"),
                    paths.index("/astrbot_plugin_token_cost/records/<record_id>"),
                )

                # Verify hooks are strict async coroutines (not async generators), including wrapped handlers
                self.assertFalse(inspect.isasyncgenfunction(plugin.on_llm_request_head))
                self.assertFalse(inspect.isasyncgenfunction(plugin.on_llm_request_tail))
                self.assertFalse(inspect.isasyncgenfunction(plugin.on_llm_response))
                self.assertTrue(inspect.iscoroutinefunction(h_mem.handler))
                self.assertTrue(inspect.iscoroutinefunction(h_search.handler))
                self.assertTrue(inspect.isasyncgenfunction(h_gen.handler))

                # Simulate head -> wrapped plugin hooks -> tail -> response (including pre-hook KB & CSV formula test)
                event = SimpleNamespace(
                    unified_msg_origin="aiocqhttp:GroupMessage:123456",
                    plain_result=lambda txt: txt,
                )
                req = SimpleNamespace(
                    prompt="=HYPERLINK(\"http://evil\",\"测试全链路\")",
                    image_urls=[],
                    audio_urls=[],
                    system_prompt="你是测试助手",
                    contexts=[{"role": "user", "content": "你好"}],
                    func_tool=None,
                    extra_user_content_parts=[
                        SimpleNamespace(type="text", text="知识库参考资料：核心配置说明")
                    ],
                    model="claude-sonnet-4.6",
                )

                await plugin.on_llm_request_head(event, req)
                await h_mem.handler(event, req)
                await h_search.handler(event, req)
                gen_out = [x async for x in h_gen.handler(fake_inst, event, req)]
                self.assertEqual(gen_out, ["chunk"])
                await plugin.on_llm_request_tail(event, req)

                # Simulate 2-step ToolLoop via Provider.text_chat_stream:
                # Step 1: intermediate tool call (tool name on chunk 1, usage on chunk 2)
                # Step 2: final assistant reply (must retain Step 1 plugin attribution, and not double-count on on_llm_response)
                step1_resp = SimpleNamespace(
                    is_chunk=False,
                    tools_call_name=[],
                    usage=SimpleNamespace(input_other=500, input_cached=1000, output=200),
                    raw_completion=SimpleNamespace(
                        model="claude-sonnet-4.6",
                        usage={"completion_tokens_details": {"reasoning_tokens": 50}},
                    ),
                )
                step2_resp = SimpleNamespace(
                    is_chunk=False,
                    tools_call_name=[],
                    usage=SimpleNamespace(input_other=600, input_cached=1200, output=150),
                    raw_completion=SimpleNamespace(
                        model="claude-sonnet-4.6",
                        usage={"completion_tokens_details": {"reasoning_tokens": 30}},
                    ),
                )

                ctx.provider.stream_steps = [
                    {"resp": step1_resp, "call_inner": True, "split_tc_chunk": ["weather"]}
                ]
                _ = [c async for c in ctx.provider.text_chat_stream(prompt=req.prompt, contexts=req.contexts)]

                ctx.provider.stream_steps = [{"resp": step2_resp}]
                _ = [
                    c
                    async for c in ctx.provider.text_chat_stream(
                        prompt="",
                        system_prompt=req.system_prompt,
                        contexts=req.contexts
                        + [
                            {"role": "assistant", "content": "", "tool_calls": [{"id": "w1", "function": {"name": "weather"}}]},
                            {"role": "tool", "tool_call_id": "w1", "content": "晴 22度"},
                        ],
                    )
                ]

                # Final on_llm_response runs -> must NOT duplicate step2_resp, and clears active chat ctx
                await plugin.on_llm_response(event, step2_resp)

                # Outside active chat turn: simulate a third-party plugin calling text_chat directly
                stub_core_star.star_map["packages.astrbot_plugin_diary.main"] = SimpleNamespace(
                    name="astrbot_plugin_diary", display_name="日记长期记忆"
                )
                ns_bg: dict[str, object] = {"prov": ctx.provider}
                exec(
                    "async def _run_bg():\n"
                    "    return await prov.text_chat(prompt='[记忆整理] 总结今日要点')\n",
                    {"__name__": "packages.astrbot_plugin_diary.main", "prov": ctx.provider},
                    ns_bg,
                )
                await ns_bg["_run_bg"]()  # type: ignore[misc]

                # Fail-open check with broken objects
                await plugin.on_llm_request_head(None, None)  # type: ignore[arg-type]
                await plugin.on_llm_response(None, None)  # type: ignore[arg-type]

                # Test /cost command (default excludes background, notes 1 bg call)
                cmd_outputs = [out async for out in plugin.cmd_cost(event, "today")]
                self.assertEqual(len(cmd_outputs), 1)
                self.assertIn("Token 花费统计", cmd_outputs[0])
                self.assertIn("claude-sonnet-4.6", cmd_outputs[0])
                self.assertIn("后台插件调用", cmd_outputs[0])

                # Test Web API summary default (chat only = 2 calls: chat_tool + chat; background_records_count = 1)
                stub_web.request = SimpleNamespace(query={"range": "today"}, method="GET")
                summary_res = await plugin.web_api.api_summary()
                self.assertTrue(summary_res["success"])
                self.assertEqual(summary_res["data"]["plugin_version"], "2.4.1")
                self.assertEqual(summary_res["data"]["kpis"]["calls"], 2)
                self.assertEqual(summary_res["data"]["kpis"]["tool_calls"], 1)
                self.assertEqual(summary_res["data"]["background_records_count"], 1)
                self.assertFalse(summary_res["data"]["include_background"])
                self.assertGreater(
                    summary_res["data"]["global_breakdown"]["dimensions"]["knowledge_base"]["tokens"],
                    0,
                )
                self.assertGreater(
                    summary_res["data"]["global_breakdown"]["dimensions"]["plugin_injected"]["tokens"],
                    0,
                )
                summary_plugs = summary_res["data"]["global_breakdown"]["plugin_injected_by_plugin"]
                self.assertEqual(
                    {p["display_name"] for p in summary_plugs},
                    {"长期记忆助手", "网页搜索助手", "异步生成插件"},
                )

                # Test include_bg=1 includes the background call (calls=3) without polluting attribution
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "include_bg": "1"}, method="GET"
                )
                summary_bg = await plugin.web_api.api_summary()
                self.assertTrue(summary_bg["success"])
                self.assertEqual(summary_bg["data"]["kpis"]["calls"], 3)
                self.assertEqual(summary_bg["data"]["kpis"]["background_calls"], 1)
                self.assertEqual(summary_bg["data"]["global_breakdown"]["attributed_calls"], 2)
                self.assertEqual(len(summary_bg["data"]["sessions"]), 1)
                self.assertEqual(
                    summary_bg["data"]["sessions"][0]["umo"], "aiocqhttp:GroupMessage:123456"
                )
                diary_entry = next(
                    (
                        p
                        for p in summary_bg["data"]["global_breakdown"]["plugin_injected_by_plugin"]
                        if p["name"] == "astrbot_plugin_diary"
                    ),
                    None,
                )
                self.assertIsNotNone(diary_entry)
                self.assertEqual(diary_entry["background_calls"], 1)

                # Test Web API /plugins endpoint (mode=all includes injected 2 steps + diary background call)
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "plugin": "astrbot_plugin_websearch", "mode": "all"},
                    method="GET",
                )
                plugins_res = await plugin.web_api.api_plugins()
                self.assertTrue(plugins_res["success"])
                self.assertEqual(plugins_res["data"]["mode"], "all")
                self.assertEqual(plugins_res["data"]["selected_plugin"], "astrbot_plugin_websearch")
                # Step 1 & Step 2 both carry plugin injection attribution
                self.assertEqual(plugins_res["data"]["records"]["total"], 2)
                self.assertGreater(plugins_res["data"]["records"]["items"][0]["channels"]["prompt"], 0)
                self.assertGreater(len(plugins_res["data"]["trend"]), 0)
                self.assertGreater(plugins_res["data"]["trend"][0]["total_plugin_tokens"], 0)
                # Diary plugin should appear in mode=background with caller_display_name
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "mode": "background"}, method="GET"
                )
                plugins_bg = await plugin.web_api.api_plugins()
                self.assertTrue(plugins_bg["success"])
                self.assertEqual(plugins_bg["data"]["plugins"][0]["name"], "astrbot_plugin_diary")
                self.assertEqual(plugins_bg["data"]["plugins"][0]["display_name"], "日记长期记忆")
                self.assertEqual(plugins_bg["data"]["records"]["items"][0]["call_kind"], "background")

                # Test Quart fallback (.args) also works
                stub_web.request = SimpleNamespace(args={"range": "today"}, method="GET")
                summary_quart = await plugin.web_api.api_summary()
                self.assertTrue(summary_quart["success"])

                # Test Web API records list & detail (including chat_tool + chat + background)
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "page": "1", "include_bg": "0"}, method="GET"
                )
                rec_res = await plugin.web_api.api_records()
                self.assertTrue(rec_res["success"])
                self.assertEqual(rec_res["data"]["total"], 2)
                self.assertEqual(
                    {it["source_type"] for it in rec_res["data"]["items"]},
                    {"chat", "chat_tool"},
                )
                self.assertIn("cache_hit_rate", rec_res["data"]["items"][0])
                tool_rec = next(it for it in rec_res["data"]["items"] if it["source_type"] == "chat_tool")
                self.assertTrue(tool_rec["prompt_preview"].startswith("[工具调用: weather]"))
                final_rec = next(it for it in rec_res["data"]["items"] if it["source_type"] == "chat")
                self.assertGreater(final_rec["plugin_injected_tokens"], 0)
                rec_id = tool_rec["id"]

                # Filter records explicitly by source_type=background (must return diary caller even when include_bg=0)
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "source_type": "background", "include_bg": "0"},
                    method="GET",
                )
                bg_recs = await plugin.web_api.api_records()
                self.assertTrue(bg_recs["success"])
                self.assertEqual(bg_recs["data"]["total"], 1)
                self.assertEqual(bg_recs["data"]["items"][0]["caller_plugin"], "astrbot_plugin_diary")
                self.assertEqual(bg_recs["data"]["items"][0]["caller_display_name"], "日记长期记忆")

                stub_web.request = SimpleNamespace(
                    query={}, path_params={"record_id": str(rec_id)}, method="GET"
                )
                detail_res = await plugin.web_api.api_record_detail()
                self.assertTrue(detail_res["success"])
                self.assertEqual(detail_res["data"]["source_type"], "chat_tool")
                self.assertEqual(detail_res["data"]["breakdown"]["output_reasoning"]["tokens"], 50)
                self.assertGreater(
                    detail_res["data"]["plugin_injected_sub"]["injected_extra"]["tokens"], 0
                )
                self.assertGreater(
                    detail_res["data"]["plugin_injected_sub"]["injected_prompt"]["tokens"], 0
                )
                by_plug = detail_res["data"]["plugin_injected_by_plugin"]
                self.assertEqual(
                    {p["display_name"] for p in by_plug},
                    {"长期记忆助手", "网页搜索助手", "异步生成插件"},
                )

                # Test Web API pricing POST (unified settings) + GET (configured_models)
                async def _json_method(default=None):
                    return {
                        "currency": "USD",
                        "usd_to_cny": 7.1,
                        "retain_days": 90,
                        "record_prompt_preview": False,
                        "allocation_mode": "proportional",
                        "custom_pricing": {
                            "claude-sonnet-4.6": {
                                "input": 3.0,
                                "input_cached": 0.3,
                                "output": 15.0,
                                "currency": "USD",
                            },
                            "deepseek-flash": {
                                "input": 1.0,
                                "input_cached": 0.1,
                                "cache_creation": 1.25,
                                "output": 2.0,
                                "currency": "CNY",
                                "periods": [
                                    {
                                        "id": "p1",
                                        "name": "夜间半价",
                                        "start": "00:00",
                                        "end": "08:00",
                                        "mode": "multiplier",
                                        "multiplier": 0.5,
                                    }
                                ],
                            }
                        },
                    }

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_json_method)
                post_res = await plugin.web_api.api_pricing()
                self.assertTrue(post_res["success"])
                self.assertEqual(post_res["data"]["currency"], "USD")
                self.assertEqual(post_res["data"]["retain_days"], 90)
                self.assertFalse(post_res["data"]["record_prompt_preview"])
                self.assertEqual(post_res["data"]["allocation_mode"], "proportional")

                stub_web.request = SimpleNamespace(query={}, method="GET")
                get_res = await plugin.web_api.api_pricing()
                self.assertTrue(get_res["success"])
                self.assertFalse(get_res["data"]["record_prompt_preview"])
                self.assertEqual(get_res["data"]["allocation_mode"], "proportional")
                self.assertNotIn("builtin_pricing", get_res["data"])
                self.assertIn("deepseek-flash", get_res["data"]["custom_pricing"])
                self.assertEqual(
                    get_res["data"]["custom_pricing"]["deepseek-flash"]["cache_creation"], 1.25
                )
                self.assertIn("claude-sonnet-4.6", get_res["data"]["observed_models"])
                self.assertEqual(get_res["data"]["hidden_models"], [])
                self.assertEqual(get_res["data"]["model_record_counts"].get("claude-sonnet-4.6"), 2)
                self.assertEqual(get_res["data"]["model_record_counts"].get("deepseek-chat"), 1)
                configured_names = {m["model"] for m in get_res["data"]["configured_models"]}
                self.assertEqual(configured_names, {"deepseek-flash", "mimo-v2.6-pro"})

                # Partial POST /pricing with only retain_days (from RecordsView) must preserve custom_pricing
                async def _retain_only(default=None):
                    return {"retain_days": 30}

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_retain_only)
                retain_res = await plugin.web_api.api_pricing()
                self.assertTrue(retain_res["success"])
                self.assertEqual(retain_res["data"]["retain_days"], 30)
                self.assertIn("deepseek-flash", retain_res["data"]["custom_pricing"])

                # Export filtered records as UTF-8 BOM CSV (chat-only = 2 rows, include_bg=1 = 3 rows)
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "currency": "CNY", "include_bg": "0"}, method="GET"
                )
                export_res = await plugin.web_api.api_export_records()
                self.assertTrue(export_res["success"])
                self.assertEqual(export_res["data"]["count"], 2)
                self.assertTrue(export_res["data"]["filename"].endswith(".csv"))
                csv_text = export_res["data"]["csv"]
                self.assertTrue(csv_text.startswith("\ufeffID,时间,调用类型,发起插件,会话,模型"))
                self.assertIn("claude-sonnet-4.6", csv_text)
                self.assertIn("'=HYPERLINK", csv_text)
                self.assertIn("工具调用轮次", csv_text)

                # Verify /plugins trend cost is > 0 after pricing is configured
                stub_web.request = SimpleNamespace(
                    query={"range": "today", "plugin": "astrbot_plugin_websearch"}, method="GET"
                )
                plugins_priced = await plugin.web_api.api_plugins()
                self.assertTrue(plugins_priced["success"])
                self.assertGreater(plugins_priced["data"]["trend"][0]["total_plugin_cost_usd"], 0)

                # Test POST /models/delete: hide keeps pricing, restore unhides, delete removes pricing & optional records
                async def _hide_ds(default=None):
                    return {"model": "deepseek-flash", "action": "hide"}

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_hide_ds)
                hide_res = await plugin.web_api.api_delete_model()
                self.assertTrue(hide_res["success"])
                self.assertIn("deepseek-flash", hide_res["data"]["hidden_models"])
                self.assertIn("deepseek-flash", plugin.get_pricing_config()["custom_pricing"])

                async def _restore_ds(default=None):
                    return {"model": "deepseek-flash", "action": "restore"}

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_restore_ds)
                restore_res = await plugin.web_api.api_delete_model()
                self.assertTrue(restore_res["success"])
                self.assertNotIn("deepseek-flash", restore_res["data"]["hidden_models"])

                async def _del_cs_no_confirm(default=None):
                    return {
                        "model": "claude-sonnet-4.6",
                        "action": "delete",
                        "delete_records": True,
                        "confirm": False,
                    }

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_del_cs_no_confirm)
                del_fail = await plugin.web_api.api_delete_model()
                self.assertFalse(del_fail["success"])

                async def _del_cs_keep_records(default=None):
                    return {
                        "model": "claude-sonnet-4.6",
                        "action": "delete",
                        "delete_records": False,
                        "confirm": True,
                    }

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_del_cs_keep_records)
                del_keep = await plugin.web_api.api_delete_model()
                self.assertTrue(del_keep["success"])
                self.assertEqual(del_keep["data"]["deleted_records"], 0)
                self.assertNotIn("claude-sonnet-4.6", plugin.get_pricing_config()["custom_pricing"])
                self.assertIn("claude-sonnet-4.6", del_keep["data"]["hidden_models"])
                self.assertEqual(await plugin.store.count_records(), 3)

                async def _del_bg_with_records(default=None):
                    return {
                        "model": "deepseek-chat",
                        "action": "delete",
                        "delete_records": True,
                        "confirm": True,
                    }

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_del_bg_with_records)
                del_bg = await plugin.web_api.api_delete_model()
                self.assertTrue(del_bg["success"])
                self.assertEqual(del_bg["data"]["deleted_records"], 1)
                self.assertNotIn("deepseek-chat", del_bg["data"]["hidden_models"])
                self.assertEqual(await plugin.store.count_records(), 2)

                # Clear records requires confirm=True
                async def _clear_no_confirm(default=None):
                    return {"confirm": False}

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_clear_no_confirm)
                clear_fail = await plugin.web_api.api_clear_records()
                self.assertFalse(clear_fail["success"])
                self.assertEqual(await plugin.store.count_records(), 2)

                async def _clear_confirmed(default=None):
                    return {"confirm": True}

                stub_web.request = SimpleNamespace(query={}, method="POST", json=_clear_confirmed)
                clear_ok = await plugin.web_api.api_clear_records()
                self.assertTrue(clear_ok["success"])
                self.assertEqual(clear_ok["data"]["deleted"], 2)
                self.assertEqual(await plugin.store.count_records(), 0)
            finally:
                await plugin.terminate()
                # Verify wrapped handlers and providers were cleanly restored to originals
                self.assertIs(h_mem.handler, _mem_hook)
                self.assertIs(h_search.handler, _search_hook)
                self.assertIs(h_gen.handler, _FakePluginInstance._async_gen_unbound)
                self.assertFalse(getattr(ctx.provider.text_chat, "_token_cost_prov_wrapped", False))
                self.assertFalse(getattr(ctx.provider.text_chat_stream, "_token_cost_prov_wrapped", False))
                stub_core_handler.star_handlers_registry._items = []
                stub_core_star.star_map.clear()

    async def test_partial_hook_preserve_and_hot_reload_no_double_bind(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            stub_star.StarTools._dir = Path(tmp)

            class _MemeSender:
                async def inject_meme_prompt(self, event, req):
                    req.system_prompt += "\n[meme] 允许发表情包"

            class _AsyncGenSender:
                async def stream_hook(self, event, req):
                    req.extra_user_content_parts.append(SimpleNamespace(type="text", text="[gen] 补充"))
                    yield "ok"

            meme_inst = _MemeSender()
            gen_inst = _AsyncGenSender()

            # Case 1: Pre-bound functools.partial coroutine + async-gen (typical loaded AstrBot plugins)
            orig_meme_partial = functools.partial(_MemeSender.inject_meme_prompt, meme_inst)
            orig_gen_partial = functools.partial(_AsyncGenSender.stream_hook, gen_inst)
            h_meme = SimpleNamespace(
                handler_module_path="packages.meme_manager.main",
                handler=orig_meme_partial,
            )
            h_gen = SimpleNamespace(
                handler_module_path="packages.astrbot_plugin_gen2.main",
                handler=orig_gen_partial,
            )
            # Case 2: Unbound method wrapped first, then bound via partial by AstrBot later
            h_late_bind = SimpleNamespace(
                handler_module_path="packages.astrbot_plugin_late.main",
                handler=_MemeSender.inject_meme_prompt,
            )

            stub_core_handler.star_handlers_registry._items = [h_meme, h_gen, h_late_bind]
            ctx = _FakeContext()
            plugin = Main(ctx)
            await plugin.initialize()
            try:
                # Case 1 must preserve functools.partial outer wrapper and exact inner types
                self.assertIsInstance(h_meme.handler, functools.partial)
                self.assertIsInstance(h_gen.handler, functools.partial)
                self.assertTrue(inspect.isasyncgenfunction(h_gen.handler.func))

                # Simulate AstrBot reload loop re-checking `isinstance(h.handler, functools.partial)`
                for h, inst in ((h_meme, meme_inst), (h_gen, gen_inst)):
                    if not isinstance(h.handler, functools.partial):
                        h.handler = functools.partial(h.handler, inst)
                # Case 2: AstrBot binds unbound wrapped handler via functools.partial later
                if not isinstance(h_late_bind.handler, functools.partial):
                    h_late_bind.handler = functools.partial(h_late_bind.handler, meme_inst)

                # Repeated wrapping across reloads must NOT double-wrap
                plugin._ensure_plugin_hooks_wrapped()

                event = SimpleNamespace(unified_msg_origin="telegram:FriendMessage:42", plain_result=lambda t: t)
                req = SimpleNamespace(
                    prompt="hi",
                    image_urls=[],
                    audio_urls=[],
                    system_prompt="base",
                    contexts=[],
                    func_tool=None,
                    extra_user_content_parts=[],
                )
                await plugin.on_llm_request_head(event, req)
                # Calls must execute cleanly with exact 3 args (no double-self TypeError!)
                await h_meme.handler(event, req)
                out = [x async for x in h_gen.handler(event, req)]
                self.assertEqual(out, ["ok"])
                await h_late_bind.handler(event, req)
                await plugin.on_llm_request_tail(event, req)

                self.assertGreater(event._token_cost_attr["plugin_injected"], 0)
            finally:
                await plugin.terminate()
                # Originals and late-bound partial instances must be restored intact
                self.assertIs(h_meme.handler, orig_meme_partial)
                self.assertIs(h_gen.handler, orig_gen_partial)
                self.assertIsInstance(h_late_bind.handler, functools.partial)
                self.assertIs(h_late_bind.handler.func, _MemeSender.inject_meme_prompt)
                self.assertEqual(h_late_bind.handler.args, (meme_inst,))
                stub_core_handler.star_handlers_registry._items = []


if __name__ == "__main__":
    unittest.main()
