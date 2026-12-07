"""Tests for SQLite TurnStore, filtering, pruning, summary, and plugin aggregation."""

from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from astrbot_plugin_token_cost.store import (
    TurnStore,
    aggregate_plugins,
    aggregate_summary,
    format_session_label,
)


class StoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_insert_query_filter_prune_and_plugins(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = TurnStore(Path(tmp) / "token_cost.db")
            await store.init()
            try:
                now = datetime.now(UTC)
                old_id = await store.insert_turn(
                    {
                        "created_at": (now - timedelta(days=90)).isoformat(),
                        "umo": "aiocqhttp:GroupMessage:10001",
                        "session_label": format_session_label("aiocqhttp:GroupMessage:10001"),
                        "model": "gpt-4o-mini",
                        "prompt_preview": "很早以前的记录",
                        "input_other": 100,
                        "input_cached": 0,
                        "output_total": 50,
                        "est": {"user_text": 20, "system_base": 80},
                        "has_attribution": True,
                    }
                )
                recent_id = await store.insert_turn(
                    {
                        "created_at": now.isoformat(),
                        "umo": "aiocqhttp:FriendMessage:20002",
                        "session_label": format_session_label("aiocqhttp:FriendMessage:20002"),
                        "model": "claude-sonnet-4.6",
                        "prompt_preview": "帮我分析一下今天插件开销",
                        "input_other": 1000,
                        "input_cached": 2000,
                        "output_total": 400,
                        "output_reasoning": 100,
                        "est": {
                            "user_text": 40,
                            "knowledge_base": 120,
                            "plugin_injected": 600,
                            "injected_extra": 400,
                            "injected_system": 150,
                            "injected_prompt": 50,
                            "history_chat": 880,
                            "system_base": 360,
                            "by_plugin": [
                                {
                                    "name": "astrbot_plugin_mem",
                                    "display_name": "长期记忆",
                                    "total": 600,
                                    "system": 150,
                                    "extra": 400,
                                    "prompt": 50,
                                    "tools": 0,
                                    "history": 0,
                                }
                            ],
                        },
                        "has_attribution": True,
                    }
                )
                self.assertGreater(recent_id, old_id)

                all_rows = await store.fetch_rows()
                self.assertEqual(len(all_rows), 2)

                filtered = await store.fetch_rows(query="插件开销")
                self.assertEqual(len(filtered), 1)
                self.assertEqual(filtered[0]["id"], recent_id)

                # Prune records older than 60 days
                deleted = await store.prune_older_than(60)
                self.assertEqual(deleted, 1)
                remaining = await store.fetch_rows()
                self.assertEqual(len(remaining), 1)
                self.assertEqual(remaining[0]["id"], recent_id)

                pricing_cfg = {
                    "currency": "CNY",
                    "usd_to_cny": 7.2,
                    "allocation_mode": "prefix_cache",
                    "custom_pricing": {
                        "claude-sonnet-4.6": {
                            "input": 3.0,
                            "input_cached": 0.3,
                            "output": 15.0,
                            "currency": "USD",
                        }
                    },
                }
                self.assertEqual(await store.count_records(), 1)
                summary = aggregate_summary(remaining, [], pricing_cfg)
                self.assertEqual(summary["kpis"]["calls"], 1)
                self.assertEqual(summary["kpis"]["total_tokens"], 3400)
                self.assertAlmostEqual(summary["kpis"]["cache_hit_rate"], 66.67, places=2)
                self.assertGreater(summary["kpis"]["cost_usd"], 0.0)
                self.assertGreater(
                    summary["global_breakdown"]["dimensions"]["knowledge_base"]["tokens"], 0
                )
                self.assertGreater(
                    summary["global_breakdown"]["dimensions"]["plugin_injected"]["tokens"], 0
                )
                self.assertEqual(len(summary["models"]), 1)
                self.assertAlmostEqual(summary["models"][0]["cache_hit_rate"], 66.67, places=2)
                self.assertEqual(len(summary["sessions"]), 1)

                plugins_agg = aggregate_plugins(remaining, pricing_cfg)
                self.assertEqual(plugins_agg["summary"]["active_plugins_count"], 1)
                self.assertEqual(plugins_agg["plugins"][0]["name"], "astrbot_plugin_mem")
                self.assertEqual(plugins_agg["plugins"][0]["calls"], 1)
                self.assertGreater(plugins_agg["plugins"][0]["cost_usd"], 0.0)
                self.assertEqual(len(plugins_agg["trend"]), 1)
                self.assertGreater(plugins_agg["trend"][0]["total_plugin_cost_usd"], 0.0)
                self.assertAlmostEqual(
                    plugins_agg["trend"][0]["selected_plugin_cost_usd"],
                    plugins_agg["trend"][0]["total_plugin_cost_usd"],
                    places=6,
                )
                self.assertEqual(plugins_agg["records"]["total"], 1)
                self.assertEqual(plugins_agg["records"]["items"][0]["id"], recent_id)
            finally:
                await store.close()


if __name__ == "__main__":
    unittest.main()
