"""Tests for pricing matching, time-of-day periods, currency conversion, and persistence."""

from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from astrbot_plugin_token_cost.pricing import (
    compute_cost_usd,
    load_pricing_config,
    match_pricing,
    normalize_model_name,
    resolve_effective_price,
    save_pricing_config,
)


class PricingTests(unittest.TestCase):
    def test_normalize_model_name(self) -> None:
        self.assertEqual(normalize_model_name("anthropic/claude-sonnet-4.6:beta"), "claude-sonnet-4.6")
        self.assertEqual(normalize_model_name("openai/gpt-4o-20241120"), "gpt-4o")
        self.assertEqual(normalize_model_name("deepseek/deepseek-chat"), "deepseek-chat")

    def test_match_custom_only_no_builtin_clutter(self) -> None:
        # Unconfigured models must be unpriced (no built-in auto-match)
        price_none, key_none, src_none = match_pricing("claude-sonnet-4.6", {})
        self.assertEqual(src_none, "unpriced")
        self.assertIsNone(price_none)
        self.assertIsNone(key_none)

        custom = {
            "gpt-5-mini": {"input": 1.0, "input_cached": 0.1, "output": 4.0, "currency": "CNY"}
        }
        price, key, source = match_pricing("openai/gpt-5-mini", custom)
        self.assertEqual(source, "custom")
        self.assertEqual(key, "gpt-5-mini")
        self.assertIsNotNone(price)
        self.assertEqual(price["currency"], "CNY")

    def test_time_of_day_periods_normal_and_cross_midnight(self) -> None:
        tz_bj = timezone(timedelta(hours=8))
        base = {
            "input": 2.0,
            "input_cached": 0.2,
            "output": 4.0,
            "currency": "CNY",
            "periods": [
                {
                    "id": "night",
                    "name": "夜间半价",
                    "start": "23:00",
                    "end": "07:00",
                    "mode": "multiplier",
                    "multiplier": 0.5,
                },
                {
                    "id": "noon",
                    "name": "午间特价",
                    "start": "12:00",
                    "end": "14:00",
                    "mode": "override",
                    "input": 1.0,
                    "input_cached": 0.05,
                    "output": 2.0,
                },
            ],
        }

        # 02:00 Beijing == 18:00 UTC previous day -> hits cross-midnight 23:00-07:00 (0.5x)
        dt_night = datetime(2026, 12, 6, 18, 0, tzinfo=UTC)
        eff1, p1 = resolve_effective_price(base, dt_night, tz_bj)
        self.assertIsNotNone(p1)
        self.assertEqual(p1["name"], "夜间半价")
        self.assertAlmostEqual(eff1["input"], 1.0)
        self.assertAlmostEqual(eff1["output"], 2.0)

        # 12:30 Beijing == 04:30 UTC -> hits 12:00-14:00 override
        dt_noon = datetime(2026, 12, 7, 4, 30, tzinfo=UTC)
        eff2, p2 = resolve_effective_price(base, dt_noon, tz_bj)
        self.assertIsNotNone(p2)
        self.assertEqual(p2["name"], "午间特价")
        self.assertAlmostEqual(eff2["input_cached"], 0.05)

        # Override with explicit cache_creation
        base_cc = {
            "input": 3.0,
            "input_cached": 0.3,
            "cache_creation": 3.75,
            "output": 15.0,
            "currency": "USD",
            "periods": [
                {
                    "id": "cc_p",
                    "name": "特价写入",
                    "start": "12:00",
                    "end": "14:00",
                    "mode": "override",
                    "input": 2.0,
                    "input_cached": 0.2,
                    "cache_creation": 2.5,
                    "output": 10.0,
                }
            ],
        }
        eff_cc, _ = resolve_effective_price(base_cc, dt_noon, tz_bj)
        self.assertAlmostEqual(eff_cc["cache_creation"], 2.5)
        cost_cc, _ = compute_cost_usd(0, 0, 0, eff_cc, usd_to_cny=7.2, cache_creation=1_000_000)
        self.assertAlmostEqual(cost_cc, 2.5, places=9)

        # Omitted cache_creation defaults to 1x input
        cost_default_cc, _ = compute_cost_usd(
            0, 0, 0, {"input": 3.0, "input_cached": 0.3, "output": 15.0, "currency": "USD"}, cache_creation=1_000_000
        )
        self.assertAlmostEqual(cost_default_cc, 3.0, places=9)

    def test_weekday_periods_and_cross_midnight_spillover(self) -> None:
        tz_bj = timezone(timedelta(hours=8))
        # 2026-12-04 is Friday (5), 12-05 is Saturday (6), 12-06 is Sunday (7), 12-07 is Monday (1)
        base = {
            "input": 2.0,
            "input_cached": 0.2,
            "output": 4.0,
            "currency": "CNY",
            "periods": [
                {
                    "id": "wk_night",
                    "name": "工作日夜间",
                    "start": "23:00",
                    "end": "07:00",
                    "weekdays": [1, 2, 3, 4, 5],
                    "mode": "multiplier",
                    "multiplier": 0.5,
                },
                {
                    "id": "weekend_all",
                    "name": "周末特惠",
                    "start": "00:00",
                    "end": "00:00",
                    "weekdays": [6, 7],
                    "mode": "multiplier",
                    "multiplier": 0.75,
                },
            ],
        }
        # Friday 23:30 BJ (15:30 UTC) -> hits wk_night (0.5x)
        eff_fri, p_fri = resolve_effective_price(base, datetime(2026, 12, 4, 15, 30, tzinfo=UTC), tz_bj)
        self.assertIsNotNone(p_fri)
        self.assertEqual(p_fri["name"], "工作日夜间")
        self.assertAlmostEqual(eff_fri["input"], 1.0)

        # Saturday 02:00 BJ (Fri 18:00 UTC) -> spillover from Friday hits wk_night (0.5x)
        eff_sat_early, p_sat_early = resolve_effective_price(
            base, datetime(2026, 12, 4, 18, 0, tzinfo=UTC), tz_bj
        )
        self.assertIsNotNone(p_sat_early)
        self.assertEqual(p_sat_early["name"], "工作日夜间")

        # Saturday 14:00 BJ (Sat 06:00 UTC) -> hits weekend_all (0.75x)
        eff_sat_day, p_sat_day = resolve_effective_price(
            base, datetime(2026, 12, 5, 6, 0, tzinfo=UTC), tz_bj
        )
        self.assertIsNotNone(p_sat_day)
        self.assertEqual(p_sat_day["name"], "周末特惠")
        self.assertAlmostEqual(eff_sat_day["input"], 1.5)

        # Sunday 23:30 BJ (Sun 15:30 UTC) -> hits weekend_all (0.75x), NOT wk_night
        eff_sun_night, p_sun_night = resolve_effective_price(
            base, datetime(2026, 12, 6, 15, 30, tzinfo=UTC), tz_bj
        )
        self.assertIsNotNone(p_sun_night)
        self.assertEqual(p_sun_night["name"], "周末特惠")

        # Monday 10:00 BJ (Mon 02:00 UTC) -> base price
        eff_mon, p_mon = resolve_effective_price(
            base, datetime(2026, 12, 7, 2, 0, tzinfo=UTC), tz_bj
        )
        self.assertIsNone(p_mon)
        self.assertAlmostEqual(eff_mon["input"], 2.0)

        # 10:00 Beijing == 02:00 UTC -> base price
        dt_day = datetime(2026, 12, 7, 2, 0, tzinfo=UTC)
        eff3, p3 = resolve_effective_price(base, dt_day, tz_bj)
        self.assertIsNone(p3)
        self.assertAlmostEqual(eff3["input"], 2.0)

    def test_cost_and_cache_savings(self) -> None:
        price = {"input": 2.0, "input_cached": 0.2, "output": 10.0, "currency": "USD"}
        cost, savings = compute_cost_usd(500_000, 1_000_000, 100_000, price, usd_to_cny=7.2)
        self.assertAlmostEqual(cost, 1.0 + 0.2 + 1.0, places=9)
        self.assertAlmostEqual(savings, 1.8, places=9)

        cny_price = {"input": 7.2, "input_cached": 0.72, "output": 14.4, "currency": "CNY"}
        cost_usd, sav_usd = compute_cost_usd(1_000_000, 0, 1_000_000, cny_price, usd_to_cny=7.2)
        self.assertAlmostEqual(cost_usd, 3.0, places=9)
        self.assertAlmostEqual(sav_usd, 0.0, places=9)

    def test_save_and_load_pricing_config_with_periods_and_retain_days(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            saved = save_pricing_config(
                tmp,
                {
                    "currency": "USD",
                    "usd_to_cny": 7.15,
                    "retain_days": 0,
                    "record_prompt_preview": False,
                    "allocation_mode": "proportional",
                    "include_background": True,
                    "hidden_models": ["  Old-Model ", "old-model", "test-model"],
                    "custom_pricing": {
                        "My-Model": {
                            "input": 1.5,
                            "input_cached": 0.3,
                            "output": 6.0,
                            "currency": "CNY",
                            "periods": [
                                {
                                    "id": "free",
                                    "name": "限时免费",
                                    "start": "00:00",
                                    "end": "06:00",
                                    "weekdays": [6, 7],
                                    "mode": "multiplier",
                                    "multiplier": 0.0,
                                }
                            ],
                        }
                    },
                },
            )
            self.assertEqual(saved["currency"], "USD")
            self.assertEqual(saved["retain_days"], 0)
            self.assertFalse(saved["record_prompt_preview"])
            self.assertEqual(saved["allocation_mode"], "proportional")
            self.assertTrue(saved["include_background"])
            loaded = load_pricing_config(tmp)
            self.assertEqual(loaded["usd_to_cny"], 7.15)
            self.assertEqual(loaded["retain_days"], 0)
            self.assertFalse(loaded["record_prompt_preview"])
            self.assertEqual(loaded["allocation_mode"], "proportional")
            self.assertTrue(loaded["include_background"])
            self.assertEqual(loaded["hidden_models"], ["old-model", "test-model"])
            self.assertIn("my-model", loaded["custom_pricing"])
            self.assertEqual(len(loaded["custom_pricing"]["my-model"]["periods"]), 1)
            self.assertEqual(loaded["custom_pricing"]["my-model"]["periods"][0]["multiplier"], 0.0)
            self.assertEqual(loaded["custom_pricing"]["my-model"]["periods"][0]["weekdays"], [6, 7])


if __name__ == "__main__":
    unittest.main()
