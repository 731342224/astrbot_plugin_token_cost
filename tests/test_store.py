"""Tests for SQLite TurnStore, filtering, pruning, and summary aggregation."""

from __future__ import annotations

import asyncio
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
    aggregate_summary,
    dedupe_native_rows,
    format_session_label,
)


class StoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_insert_query_filter_and_prune(self) -> None:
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
                            "plugin_injected": 600,
                            "injected_extra": 450,
                            "injected_system": 150,
                            "history_chat": 1000,
                            "system_base": 360,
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
                    summary["global_breakdown"]["dimensions"]["plugin_injected"]["tokens"], 0
                )
                self.assertEqual(len(summary["models"]), 1)
                self.assertAlmostEqual(summary["models"][0]["cache_hit_rate"], 66.67, places=2)
                self.assertEqual(len(summary["sessions"]), 1)
            finally:
                await store.close()

    def test_dedupe_native_rows_preserves_background_and_legacy(self) -> None:
        earliest = datetime(2026, 12, 7, 1, 0, 0, tzinfo=UTC)
        turn_rows = [
            {
                "created_at": "2026-12-07T02:00:00+00:00",
                "model": "deepseek-chat",
                "input_other": 400,
                "input_cached": 600,
                "cache_creation": 0,
                "output_total": 120,
            }
        ]
        native_rows = [
            # Matches turn_rows[0] (even with provider prefix + slight timestamp offset) -> dropped
            {
                "id": -1,
                "created_at": "2026-12-07T02:00:03+00:00",
                "model": "deepseek/deepseek-chat",
                "input_other": 400,
                "input_cached": 600,
                "output_total": 120,
                "agent_type": "astrbot",
            },
            # Second identical call in ProviderStat not in turn_rows -> 1:1 protection keeps it as plugin_bg
            {
                "id": -2,
                "created_at": "2026-12-07T02:00:05+00:00",
                "model": "deepseek-chat",
                "input_other": 400,
                "input_cached": 600,
                "output_total": 120,
                "agent_type": "memory_plugin",
            },
            # Pre-plugin historical record -> kept as legacy
            {
                "id": -3,
                "created_at": "2026-12-06T20:00:00+00:00",
                "model": "gpt-5-mini",
                "input_other": 200,
                "input_cached": 0,
                "output_total": 50,
                "agent_type": "astrbot",
            },
        ]
        unmatched = dedupe_native_rows(native_rows, turn_rows, earliest_turn_at=earliest)
        self.assertEqual(len(unmatched), 2)
        self.assertEqual(unmatched[0]["id"], -2)
        self.assertEqual(unmatched[0]["source_type"], "plugin_bg")
        self.assertFalse(unmatched[0]["is_native_legacy"])
        self.assertEqual(unmatched[1]["id"], -3)
        self.assertEqual(unmatched[1]["source_type"], "legacy")
        self.assertTrue(unmatched[1]["is_native_legacy"])


if __name__ == "__main__":
    unittest.main()
