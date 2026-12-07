"""Tests for full-chain context snapshots, plugin injection delta, and real-cost allocation."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from astrbot_plugin_token_cost.attribution import (
    INPUT_DIMENSIONS,
    PLUGIN_SUB_DIMENSIONS,
    allocate_turn_breakdown,
    compute_attribution_delta,
    extract_response_usage,
    snapshot_request,
)


class AttributionTests(unittest.TestCase):
    def test_snapshot_and_4ch_plugin_delta(self) -> None:
        req = SimpleNamespace(
            prompt="你好，帮我查天气",
            image_urls=["https://example.com/a.png"],
            audio_urls=[],
            system_prompt="你是 AstrBot 助手。",
            contexts=[
                {"role": "user", "content": "上一句问题"},
                {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "name": "weather"}]},
                {"role": "tool", "tool_call_id": "c1", "content": "北京晴 22度"},
            ],
            func_tool=SimpleNamespace(
                func_list=[{"name": "weather", "description": "查询天气", "parameters": {"city": "str"}}]
            ),
            extra_user_content_parts=[],
        )
        initial = snapshot_request(req)

        # Simulate other plugins injecting system, extra, prompt, tools, and history + KB RAG
        req.prompt += "\n[插件模板补充上下文]"
        req.system_prompt += "\n[记忆插件] 用户喜欢简洁回答，偏好摄氏度。"
        req.extra_user_content_parts.append(SimpleNamespace(type="text", text="当前时间: 2026-12-07 10:00"))
        req.extra_user_content_parts.append(SimpleNamespace(type="text", text="知识库参考资料：AstrBot 支持插件扩展。"))
        req.contexts.append({"role": "system", "content": "插件插入的一条长期记忆背景"})
        req.contexts.append({"role": "user", "content": "插件插入的历史对话上下文"})
        req.func_tool.func_list.append({"name": "search", "description": "网页搜索", "parameters": {}})

        final = snapshot_request(req)
        delta = compute_attribution_delta(initial, final)

        self.assertGreater(delta["user_text"], 0)
        self.assertEqual(delta["user_media"], 300)
        self.assertGreater(delta["history_chat"], 0)
        self.assertGreater(delta["history_tool"], 0)
        self.assertGreater(delta["knowledge_base"], 0)
        self.assertGreater(delta["injected_system"], 0)
        self.assertGreater(delta["injected_extra"], 0)
        self.assertGreater(delta["injected_prompt"], 0)
        self.assertGreater(delta["injected_tools"], 0)
        self.assertGreater(delta["injected_history"], 0)
        self.assertEqual(
            delta["plugin_injected"],
            delta["injected_system"]
            + delta["injected_extra"]
            + delta["injected_prompt"]
            + delta["injected_tools"]
            + delta["injected_history"],
        )

    def test_proportional_allocation_invariants(self) -> None:
        est = {
            "user_text": 20,
            "user_media": 300,
            "system_base": 100,
            "history_chat": 300,
            "history_tool": 50,
            "tools_base": 120,
            "knowledge_base": 60,
            "plugin_injected": 180,
            "injected_system": 40,
            "injected_extra": 70,
            "injected_prompt": 20,
            "injected_tools": 30,
            "injected_history": 20,
            "by_plugin": [
                {
                    "name": "astrbot_plugin_memory",
                    "display_name": "长期记忆",
                    "total": 100,
                    "system": 30,
                    "extra": 40,
                    "prompt": 10,
                    "tools": 0,
                    "history": 20,
                },
                {
                    "name": "astrbot_plugin_search",
                    "display_name": "网页搜索",
                    "total": 50,
                    "system": 0,
                    "extra": 30,
                    "prompt": 10,
                    "tools": 10,
                    "history": 0,
                },
            ],
        }
        price = {"input": 3.0, "input_cached": 0.3, "output": 15.0, "currency": "USD"}
        # 800 cached / 852 uncached: prefix (system+tools+history = 570/1130 ≈ 833 tok) consumes cached hits,
        # so tail plugin_injected & user_text pay mostly uncached rate under prefix_cache mode.
        res_prefix = allocate_turn_breakdown(
            est,
            real_input_other=852,
            real_input_cached=800,
            real_output_total=500,
            real_output_reasoning=150,
            price=price,
            usd_to_cny=7.2,
            allocation_mode="prefix_cache",
        )
        res_prop = allocate_turn_breakdown(
            est,
            real_input_other=852,
            real_input_cached=800,
            real_output_total=500,
            real_output_reasoning=150,
            price=price,
            usd_to_cny=7.2,
            allocation_mode="proportional",
        )

        # Total turn cost is 100% identical across both modes
        self.assertAlmostEqual(res_prefix["cost_usd"], res_prop["cost_usd"], places=12)
        # Prefix-cache mode assigns higher cost to uncached tail plugin_injected & lower cost to cached system_base
        self.assertGreater(
            res_prefix["breakdown"]["plugin_injected"]["cost_usd"],
            res_prop["breakdown"]["plugin_injected"]["cost_usd"],
        )
        self.assertLess(
            res_prefix["breakdown"]["system_base"]["cost_usd"],
            res_prop["breakdown"]["system_base"]["cost_usd"],
        )

        for res in (res_prefix, res_prop):
            self.assertTrue(res["has_attribution"])
            bd = res["breakdown"]
            sub = res["plugin_injected_sub"]

            # Allocated input tokens must sum strictly to real input total
            alloc_in_sum = sum(bd[d]["tokens"] for d in INPUT_DIMENSIONS)
            self.assertEqual(alloc_in_sum, 852 + 800)

            # Sub-channels must sum strictly to plugin_injected tokens
            self.assertEqual(
                sum(sub[s]["tokens"] for s in PLUGIN_SUB_DIMENSIONS),
                bd["plugin_injected"]["tokens"],
            )

            # Per-plugin breakdown (including residual __other__) must sum strictly to plugin_injected
            by_plugin = res["plugin_injected_by_plugin"]
            self.assertEqual(len(by_plugin), 3)
            self.assertEqual(by_plugin[0]["display_name"], "长期记忆")
            self.assertEqual(sum(p["tokens"] for p in by_plugin), bd["plugin_injected"]["tokens"])
            self.assertAlmostEqual(
                sum(p["cost_usd"] for p in by_plugin),
                bd["plugin_injected"]["cost_usd"],
                places=12,
            )

            # Output split invariant
            self.assertEqual(bd["output_reasoning"]["tokens"], 150)
            self.assertEqual(bd["output_reply"]["tokens"], 350)

            # Cost sum invariant
            expected_cost = (852 * 3.0 + 800 * 0.3 + 500 * 15.0) / 1_000_000.0
            alloc_cost_sum = sum(bd[d]["cost_usd"] for d in bd)
            self.assertAlmostEqual(res["cost_usd"], expected_cost, places=12)
            self.assertAlmostEqual(alloc_cost_sum, expected_cost, places=12)

    def test_extract_response_usage_vendors(self) -> None:
        # DeepSeek / OpenAI style where input_cached=0 in AstrBot usage, but prompt_cache_hit_tokens is present
        resp_ds = SimpleNamespace(
            usage=SimpleNamespace(input_other=1000, input_cached=0, output=300),
            raw_completion=SimpleNamespace(
                model="deepseek-reasoner",
                usage={
                    "prompt_cache_hit_tokens": 600,
                    "completion_tokens_details": {"reasoning_tokens": 180},
                },
            ),
        )
        u1 = extract_response_usage(resp_ds)
        self.assertEqual(u1["model"], "deepseek-reasoner")
        self.assertEqual(u1["input_other"], 400)
        self.assertEqual(u1["input_cached"], 600)
        self.assertEqual(u1["output_total"], 300)
        self.assertEqual(u1["output_reasoning"], 180)

        # Gemini usage_metadata style
        resp_gem = SimpleNamespace(
            model="gemini-2.5-flash",
            raw_completion=SimpleNamespace(
                usage_metadata={
                    "prompt_token_count": 1200,
                    "cached_content_token_count": 500,
                    "candidates_token_count": 200,
                    "thoughts_token_count": 80,
                    "total_token_count": 1480,
                }
            ),
        )
        u2 = extract_response_usage(resp_gem)
        self.assertEqual(u2["input_other"], 700)
        self.assertEqual(u2["input_cached"], 500)
        self.assertEqual(u2["output_total"], 280)
        self.assertEqual(u2["output_reasoning"], 80)


if __name__ == "__main__":
    unittest.main()
