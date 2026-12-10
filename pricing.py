"""Model pricing configuration, time-of-day periods, fuzzy matching, and cost calculation."""

from __future__ import annotations

import json
import os
import re
import tempfile
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

# No static built-in model clutter: pricing is driven strictly by user configuration
# and models discovered from AstrBot's configured providers or usage history.
DEFAULT_PRICING: dict[str, dict[str, Any]] = {}

_DATE_SUFFIX_RE = re.compile(r"[-_](20\d{6}|20\d{2}-\d{2}-\d{2}|\d{4})$")
_TAG_SUFFIX_RE = re.compile(r":(free|beta|preview|latest|thinking)$")
_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _fallback_tz() -> tzinfo:
    try:
        return ZoneInfo("Asia/Shanghai")
    except Exception:
        return timezone(timedelta(hours=8), name="Asia/Shanghai")


def _sanitize_hidden_models(raw: Any) -> list[str]:
    """Normalize and deduplicate hidden model keys."""
    if not isinstance(raw, (list, tuple, set)):
        return []
    return sorted({str(x).strip().lower() for x in raw if str(x or "").strip()})


def normalize_model_name(model: str | None) -> str:
    """Normalize a model identifier by removing vendor prefixes and noise suffixes."""
    raw = str(model or "").strip().lower()
    if not raw:
        return ""
    if "/" in raw:
        raw = raw.rsplit("/", 1)[-1]
    raw = _TAG_SUFFIX_RE.sub("", raw)
    raw = _DATE_SUFFIX_RE.sub("", raw)
    return raw.strip()


def _parse_hhmm(val: Any) -> int | None:
    """Parse 'HH:MM' into minutes since midnight [0, 1439]."""
    s = str(val or "").strip()
    m = _HHMM_RE.match(s)
    if not m:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def _sanitize_periods(raw_periods: Any, default_currency: str = "CNY") -> list[dict[str, Any]]:
    """Validate and normalize time-of-day pricing periods."""
    if not isinstance(raw_periods, list):
        return []
    out: list[dict[str, Any]] = []
    for idx, p in enumerate(raw_periods):
        if not isinstance(p, dict):
            continue
        start_s = str(p.get("start") or "").strip()
        end_s = str(p.get("end") or "").strip()
        if _parse_hhmm(start_s) is None or _parse_hhmm(end_s) is None:
            continue

        mode = str(p.get("mode") or "multiplier").strip().lower()
        if mode not in ("multiplier", "override"):
            mode = "multiplier"

        name = str(p.get("name") or f"时段 {idx + 1}").strip()[:32]
        pid = str(p.get("id") or f"p_{idx + 1}").strip()[:32]

        raw_wd = p.get("weekdays")
        weekdays: list[int] = []
        if isinstance(raw_wd, list):
            cleaned_wd: set[int] = set()
            for w in raw_wd:
                try:
                    wi = int(w)
                    if 1 <= wi <= 7:
                        cleaned_wd.add(wi)
                except (TypeError, ValueError):
                    pass
            if cleaned_wd and len(cleaned_wd) < 7:
                weekdays = sorted(cleaned_wd)

        item: dict[str, Any] = {
            "id": pid,
            "name": name,
            "start": start_s,
            "end": end_s,
            "mode": mode,
        }
        if weekdays:
            item["weekdays"] = weekdays
        if mode == "multiplier":
            try:
                mult = max(0.0, float(p.get("multiplier", 1.0)))
            except (TypeError, ValueError):
                mult = 1.0
            item["multiplier"] = round(mult, 4)
        else:
            try:
                item["input"] = max(0.0, float(p.get("input", 0.0)))
                item["input_cached"] = max(0.0, float(p.get("input_cached", item["input"])))
                item["output"] = max(0.0, float(p.get("output", 0.0)))
            except (TypeError, ValueError):
                continue
            cc_val = p.get("cache_creation")
            if cc_val is not None and str(cc_val).strip() != "":
                try:
                    item["cache_creation"] = max(0.0, float(cc_val))
                except (TypeError, ValueError):
                    pass
            item["currency"] = default_currency
        out.append(item)
    return out


def _sanitize_price_entry(entry: Any, *, default_currency: str = "CNY") -> dict[str, Any] | None:
    """Validate and normalize a pricing entry dict (including optional periods)."""
    if not isinstance(entry, dict):
        return None
    try:
        p_in = max(0.0, float(entry.get("input", 0.0)))
        p_cached = max(0.0, float(entry.get("input_cached", p_in)))
        p_out = max(0.0, float(entry.get("output", 0.0)))
    except (TypeError, ValueError):
        return None

    cur = str(entry.get("currency") or default_currency).upper()
    if cur not in ("USD", "CNY"):
        cur = "CNY"

    out: dict[str, Any] = {
        "input": p_in,
        "input_cached": p_cached,
        "output": p_out,
        "currency": cur,
    }
    cc_val = entry.get("cache_creation")
    if cc_val is not None and str(cc_val).strip() != "":
        try:
            out["cache_creation"] = max(0.0, float(cc_val))
        except (TypeError, ValueError):
            pass

    periods = _sanitize_periods(entry.get("periods"), default_currency=cur)
    if periods:
        out["periods"] = periods
    return out


def _match_in_table(
    target_norm: str,
    target_raw: str,
    table: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any] | None, str | None]:
    """Match model name against a pricing table: exact > prefix > substring (longest key first)."""
    if not target_norm and not target_raw:
        return None, None

    for candidate in (target_raw, target_norm):
        if candidate and candidate in table:
            return table[candidate], candidate

    norm_keys = sorted(
        ((normalize_model_name(k), k) for k in table if k),
        key=lambda item: len(item[0]),
        reverse=True,
    )
    for norm_k, orig_k in norm_keys:
        if norm_k == target_norm:
            return table[orig_k], orig_k

    for norm_k, orig_k in norm_keys:
        if norm_k and (target_norm.startswith(norm_k) or norm_k.startswith(target_norm)):
            return table[orig_k], orig_k

    for norm_k, orig_k in norm_keys:
        if norm_k and len(norm_k) >= 3 and norm_k in target_norm:
            return table[orig_k], orig_k

    return None, None


def match_pricing(
    model: str | None,
    custom_pricing: dict[str, dict[str, Any]] | None = None,
) -> tuple[dict[str, Any] | None, str | None, str]:
    """Resolve pricing rule for a model strictly from configured pricing.

    Returns ``(price_dict, matched_key, source)`` where ``source`` is
    ``"custom"`` or ``"unpriced"``.
    """
    target_raw = str(model or "").strip().lower()
    target_norm = normalize_model_name(model)
    if not target_raw and not target_norm:
        return None, None, "unpriced"

    if custom_pricing:
        normalized_custom: dict[str, dict[str, Any]] = {}
        for k, v in custom_pricing.items():
            clean = _sanitize_price_entry(v)
            if clean is not None and str(k).strip():
                normalized_custom[str(k).strip().lower()] = clean
        matched, key = _match_in_table(target_norm, target_raw, normalized_custom)
        if matched is not None:
            return matched, key, "custom"

    return None, None, "unpriced"


def resolve_effective_price(
    price: dict[str, Any] | None,
    dt_utc: datetime | None,
    tz: tzinfo | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Apply matching time-of-day pricing period for a call timestamp.

    Supports normal windows (e.g. ``08:00``-``20:00``), cross-midnight windows
    (e.g. ``23:00``-``07:00``), and full-day windows (``start == end``).
    """
    if not price:
        return None, None
    periods = price.get("periods")
    if not isinstance(periods, list) or not periods or dt_utc is None:
        return price, None

    aware = dt_utc.replace(tzinfo=UTC) if dt_utc.tzinfo is None else dt_utc.astimezone(UTC)
    local_dt = aware.astimezone(tz or _fallback_tz())
    cur_min = local_dt.hour * 60 + local_dt.minute
    cur_wd = local_dt.isoweekday()
    prev_wd = 7 if cur_wd == 1 else cur_wd - 1

    for p in periods:
        if not isinstance(p, dict):
            continue
        start_min = _parse_hhmm(p.get("start"))
        end_min = _parse_hhmm(p.get("end"))
        if start_min is None or end_min is None:
            continue

        weekdays = set(int(w) for w in (p.get("weekdays") or []) if 1 <= int(w) <= 7)

        if start_min < end_min:
            hit = (not weekdays or cur_wd in weekdays) and (start_min <= cur_min < end_min)
        elif start_min > end_min:
            if cur_min >= start_min:
                hit = not weekdays or cur_wd in weekdays
            elif cur_min < end_min:
                hit = not weekdays or prev_wd in weekdays
            else:
                hit = False
        else:
            hit = not weekdays or cur_wd in weekdays

        if not hit:
            continue

        mode = str(p.get("mode") or "multiplier").lower()
        effective = dict(price)
        if mode == "override":
            effective["input"] = float(p.get("input", price.get("input", 0.0)))
            effective["input_cached"] = float(
                p.get("input_cached", effective["input"])
            )
            effective["output"] = float(p.get("output", price.get("output", 0.0)))
            if "cache_creation" in p and p["cache_creation"] is not None:
                effective["cache_creation"] = float(p["cache_creation"])
            else:
                effective.pop("cache_creation", None)
        else:
            mult = max(0.0, float(p.get("multiplier", 1.0)))
            effective["input"] = float(price.get("input", 0.0)) * mult
            effective["input_cached"] = float(
                price.get("input_cached", price.get("input", 0.0))
            ) * mult
            effective["output"] = float(price.get("output", 0.0)) * mult
            if "cache_creation" in price:
                effective["cache_creation"] = float(price["cache_creation"]) * mult

        period_info = {
            "id": p.get("id", ""),
            "name": p.get("name", ""),
            "start": p.get("start", ""),
            "end": p.get("end", ""),
            "weekdays": list(p.get("weekdays") or []),
            "mode": mode,
            "multiplier": p.get("multiplier") if mode == "multiplier" else None,
        }
        return effective, period_info

    return price, None


def to_usd_price(price: dict[str, Any] | None, usd_to_cny: float) -> dict[str, float] | None:
    """Convert a price entry into USD per 1M tokens."""
    if not price:
        return None
    rate = usd_to_cny if usd_to_cny and usd_to_cny > 0 else 7.2
    factor = (1.0 / rate) if str(price.get("currency") or "USD").upper() == "CNY" else 1.0
    p_in = float(price.get("input", 0.0)) * factor
    p_cached = float(price.get("input_cached", p_in)) * factor
    p_out = float(price.get("output", 0.0)) * factor
    p_cc = float(price.get("cache_creation", p_in)) * factor
    return {
        "input": p_in,
        "input_cached": p_cached,
        "output": p_out,
        "cache_creation": p_cc,
    }


def compute_cost_usd(
    input_other: int,
    input_cached: int,
    output_total: int,
    price: dict[str, Any] | None,
    usd_to_cny: float = 7.2,
    cache_creation: int = 0,
) -> tuple[float | None, float]:
    """Compute (total_cost_usd, cache_savings_usd) for a single invocation."""
    usd_p = to_usd_price(price, usd_to_cny)
    if usd_p is None:
        return None, 0.0

    in_other = max(0, int(input_other or 0))
    in_cached = max(0, int(input_cached or 0))
    out_tok = max(0, int(output_total or 0))
    cc_tok = max(0, int(cache_creation or 0))

    cost = (
        in_other * usd_p["input"]
        + in_cached * usd_p["input_cached"]
        + cc_tok * usd_p["cache_creation"]
        + out_tok * usd_p["output"]
    ) / 1_000_000.0
    savings = max(0.0, in_cached * (usd_p["input"] - usd_p["input_cached"]) / 1_000_000.0)
    return cost, savings


def default_pricing_config(schema_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Build baseline settings & pricing config (Single Source of Truth)."""
    cfg = schema_cfg if isinstance(schema_cfg, dict) else {}
    cur = str(cfg.get("currency") or "CNY").upper()
    if cur not in ("CNY", "USD"):
        cur = "CNY"
    try:
        rate = float(cfg.get("usd_to_cny") or 7.2)
        if rate <= 0:
            rate = 7.2
    except (TypeError, ValueError):
        rate = 7.2
    try:
        retain_days = max(0, int(cfg.get("retain_days", 60)))
    except (TypeError, ValueError):
        retain_days = 60
    raw_preview = cfg.get("record_prompt_preview", True)
    record_prompt_preview = (
        raw_preview if isinstance(raw_preview, bool) else str(raw_preview).lower() not in ("false", "0", "no")
    )
    alloc_mode = str(cfg.get("allocation_mode") or "prefix_cache").strip().lower()
    if alloc_mode not in ("prefix_cache", "proportional"):
        alloc_mode = "prefix_cache"
    raw_bg = cfg.get("include_background", False)
    include_background = (
        raw_bg if isinstance(raw_bg, bool) else str(raw_bg).lower() in ("true", "1", "yes")
    )
    return {
        "currency": cur,
        "usd_to_cny": round(rate, 4),
        "retain_days": retain_days,
        "record_prompt_preview": record_prompt_preview,
        "allocation_mode": alloc_mode,
        "include_background": include_background,
        "hidden_models": _sanitize_hidden_models(cfg.get("hidden_models")),
        "custom_pricing": {},
    }


def load_pricing_config(
    data_dir: Path | str,
    schema_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Load persisted pricing.json merged with legacy/default values."""
    base = default_pricing_config(schema_cfg)
    path = Path(data_dir) / "pricing.json"
    if not path.exists():
        return base
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return base
        cur = str(raw.get("currency") or base["currency"]).upper()
        if cur in ("CNY", "USD"):
            base["currency"] = cur
        try:
            rate = float(raw.get("usd_to_cny") or base["usd_to_cny"])
            if rate > 0:
                base["usd_to_cny"] = round(rate, 4)
        except (TypeError, ValueError):
            pass
        if "retain_days" in raw and raw["retain_days"] is not None:
            try:
                base["retain_days"] = max(0, int(raw["retain_days"]))
            except (TypeError, ValueError):
                pass
        if "record_prompt_preview" in raw and isinstance(raw["record_prompt_preview"], bool):
            base["record_prompt_preview"] = raw["record_prompt_preview"]
        raw_alloc = str(raw.get("allocation_mode") or "").strip().lower()
        if raw_alloc in ("prefix_cache", "proportional"):
            base["allocation_mode"] = raw_alloc
        if "include_background" in raw and isinstance(raw["include_background"], bool):
            base["include_background"] = raw["include_background"]
        if "hidden_models" in raw:
            base["hidden_models"] = _sanitize_hidden_models(raw.get("hidden_models"))
        custom_raw = raw.get("custom_pricing")
        if isinstance(custom_raw, dict):
            clean_map: dict[str, dict[str, Any]] = {}
            for k, v in custom_raw.items():
                key = str(k).strip().lower()
                clean = _sanitize_price_entry(v, default_currency=base["currency"])
                if key and clean is not None:
                    clean_map[key] = clean
            base["custom_pricing"] = clean_map
    except Exception:
        return base
    return base


def save_pricing_config(data_dir: Path | str, payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and atomically write pricing.json."""
    target_dir = Path(data_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    clean_cfg = default_pricing_config(payload)

    custom_raw = payload.get("custom_pricing") if isinstance(payload, dict) else None
    clean_custom: dict[str, dict[str, Any]] = {}
    if isinstance(custom_raw, dict):
        for k, v in custom_raw.items():
            key = str(k).strip().lower()
            entry = _sanitize_price_entry(v, default_currency=clean_cfg["currency"])
            if key and entry is not None:
                clean_custom[key] = entry
    clean_cfg["custom_pricing"] = clean_custom

    dest = target_dir / "pricing.json"
    fd, tmp_path = tempfile.mkstemp(prefix=".pricing_", suffix=".json", dir=str(target_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(clean_cfg, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_path, dest)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise
    return clean_cfg
