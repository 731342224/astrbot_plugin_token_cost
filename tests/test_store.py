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
                await store.insert_turn(
                    {
                        "created_at": now.isoformat(),
                        "umo": "",
                        "session_label": "长期记忆 · 后台调用",
                        "model": "deepseek-chat",
                        "prompt_preview": "[记忆提炼] 总结",
                        "input_other": 300,
                        "input_cached": 200,
                        "output_total": 800,
                        "output_reasoning": 200,
                        "est": {},
                        "has_attribution": False,
                        "source_type": "background",
                        "caller_plugin": "astrbot_plugin_mem",
                        "caller_display_name": "长期记忆",
                    }
                )
                await store.insert_turn(
                    {
                        "created_at": now.isoformat(),
                        "umo": "aiocqhttp:FriendMessage:20002",
                        "session_label": format_session_label("aiocqhttp:FriendMessage:20002"),
                        "model": "claude-sonnet-4.6",
                        "prompt_preview": "[工具调用: weather] 查天气",
                        "input_other": 500,
                        "input_cached": 500,
                        "output_total": 100,
                        "est": {"user_text": 40, "system_base": 960},
                        "has_attribution": True,
                        "source_type": "chat_tool",
                    }
                )

                self.assertEqual(await store.count_records(), 3)
                self.assertEqual(await store.count_records(include_background=False), 2)
                self.assertEqual(await store.count_background_records(), 1)

                chat_only = await store.fetch_rows(include_background=False)
                self.assertEqual(len(chat_only), 2)
                with_bg = await store.fetch_rows(include_background=True)
                self.assertEqual(len(with_bg), 3)
                only_tool = await store.fetch_rows(source_type="chat_tool")
                self.assertEqual(len(only_tool), 1)
                only_bg = await store.fetch_rows(source_type="background", query="长期记忆")
                self.assertEqual(len(only_bg), 1)
                self.assertEqual(only_bg[0]["caller_plugin"], "astrbot_plugin_mem")

                summary = aggregate_summary(with_bg, [], pricing_cfg)
                self.assertEqual(summary["kpis"]["calls"], 3)
                self.assertEqual(summary["kpis"]["tool_calls"], 1)
                self.assertEqual(summary["kpis"]["background_calls"], 1)
                self.assertEqual(summary["kpis"]["total_tokens"], 3400 + 1300 + 1100)
                self.assertEqual(summary["global_breakdown"]["attributed_calls"], 2)
                self.assertGreater(summary["kpis"]["cost_usd"], 0.0)
                self.assertGreater(
                    summary["global_breakdown"]["dimensions"]["knowledge_base"]["tokens"], 0
                )
                self.assertGreater(
                    summary["global_breakdown"]["dimensions"]["plugin_injected"]["tokens"], 0
                )
                self.assertEqual(len(summary["models"]), 2)
                # Background calls must be excluded from sessions and merged into plugin leaderboard
                self.assertEqual(len(summary["sessions"]), 1)
                self.assertAlmostEqual(summary["sessions"][0]["share_pct"], 100.0, places=2)
                by_plug_sum = summary["global_breakdown"]["plugin_injected_by_plugin"]
                mem_entry = next(p for p in by_plug_sum if p["name"] == "astrbot_plugin_mem")
                self.assertEqual(mem_entry["background_calls"], 1)
                self.assertEqual(mem_entry["background_tokens"], 1300)

                # Test aggregate_plugins across all / injected / background modes
                plugins_all = aggregate_plugins(with_bg, pricing_cfg, mode="all")
                self.assertEqual(plugins_all["mode"], "all")
                self.assertEqual(plugins_all["summary"]["active_plugins_count"], 1)
                self.assertEqual(plugins_all["plugins"][0]["name"], "astrbot_plugin_mem")
                self.assertEqual(plugins_all["plugins"][0]["calls"], 2)
                self.assertEqual(plugins_all["plugins"][0]["injected_calls"], 1)
                self.assertEqual(plugins_all["plugins"][0]["background_calls"], 1)
                self.assertEqual(plugins_all["summary"]["background_calls"], 1)
                self.assertEqual(plugins_all["records"]["total"], 2)

                plugins_inj = aggregate_plugins(with_bg, pricing_cfg, mode="injected")
                self.assertEqual(plugins_inj["plugins"][0]["calls"], 1)
                self.assertEqual(plugins_inj["records"]["items"][0]["id"], recent_id)
                self.assertEqual(plugins_inj["records"]["items"][0]["call_kind"], "injected")

                plugins_bg = aggregate_plugins(with_bg, pricing_cfg, mode="background")
                self.assertEqual(plugins_bg["plugins"][0]["calls"], 1)
                self.assertEqual(plugins_bg["records"]["items"][0]["call_kind"], "background")

                plugins_agg = aggregate_plugins(chat_only, pricing_cfg)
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

                counts_by_model = await store.count_records_by_model()
                self.assertEqual(counts_by_model.get("claude-sonnet-4.6"), 2)
                self.assertEqual(counts_by_model.get("deepseek-chat"), 1)
                deleted_ds = await store.delete_records_by_model("DEEPSEEK-CHAT")
                self.assertEqual(deleted_ds, 1)
                self.assertEqual(await store.count_records(), 2)
                self.assertNotIn("deepseek-chat", await store.count_records_by_model())
            finally:
                await store.close()

    async def test_legacy_db_schema_migration_adds_source_type(self) -> None:
        import sqlite3

        with tempfile.TemporaryDirectory() as tmp:
            db_file = Path(tmp) / "legacy.db"
            conn = sqlite3.connect(str(db_file))
            conn.executescript(
                """
                CREATE TABLE turn_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    umo TEXT NOT NULL DEFAULT '',
                    session_label TEXT NOT NULL DEFAULT '',
                    provider_id TEXT NOT NULL DEFAULT '',
                    model TEXT NOT NULL DEFAULT '',
                    prompt_preview TEXT NOT NULL DEFAULT '',
                    input_other INTEGER NOT NULL DEFAULT 0,
                    input_cached INTEGER NOT NULL DEFAULT 0,
                    cache_creation INTEGER NOT NULL DEFAULT 0,
                    output_total INTEGER NOT NULL DEFAULT 0,
                    output_reasoning INTEGER NOT NULL DEFAULT 0,
                    est_json TEXT NOT NULL DEFAULT '{}',
                    has_attribution INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO turn_records (created_at, model, input_other, output_total)
                VALUES ('2026-12-07T00:00:00+00:00', 'deepseek-chat', 100, 20);
                """
            )
            conn.commit()
            conn.close()

            store = TurnStore(db_file)
            await store.init()
            try:
                rows = await store.fetch_rows()
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["source_type"], "chat")
                self.assertEqual(rows[0]["caller_plugin"], "")
                self.assertEqual(rows[0]["caller_display_name"], "")
            finally:
                await store.close()


if __name__ == "__main__":
    unittest.main()
