"""Lightweight single-table SQLite turn store + optional AstrBot ProviderStat fallback merge."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from .attribution import (
    ALL_DIMENSIONS,
    INPUT_DIMENSIONS,
    PLUGIN_CHANNELS,
    PLUGIN_SUB_DIMENSIONS,
    allocate_turn_breakdown,
)
from .pricing import (
    compute_cost_usd,
    match_pricing,
    normalize_model_name,
    resolve_effective_price,
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS turn_records (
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
    has_attribution INTEGER NOT NULL DEFAULT 0,
    source_type TEXT NOT NULL DEFAULT 'chat',
    caller_plugin TEXT NOT NULL DEFAULT '',
    caller_display_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_turns_created_at ON turn_records(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turns_umo_created ON turn_records(umo, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_turns_model_created ON turn_records(model, created_at DESC);
"""


def parse_iso_utc(value: Any) -> datetime | None:
    """Parse an ISO timestamp or datetime object into an aware UTC datetime."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    s = str(value).strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    except ValueError:
        return None


def _default_tz() -> tzinfo:
    try:
        return ZoneInfo("Asia/Shanghai")
    except Exception:
        return timezone(timedelta(hours=8), name="Asia/Shanghai")


def resolve_timezone(context: Any) -> tzinfo:
    """Resolve timezone from AstrBot config, defaulting to Asia/Shanghai."""
    tz_name = "Asia/Shanghai"
    try:
        if context is not None and hasattr(context, "get_config"):
            cfg = context.get_config()
            if hasattr(cfg, "get") and cfg.get("timezone"):
                tz_name = str(cfg.get("timezone"))
    except Exception:
        pass
    try:
        return ZoneInfo(tz_name)
    except Exception:
        if tz_name.upper() == "UTC":
            return UTC
        return _default_tz()


def compute_time_windows(
    range_key: str,
    now_utc: datetime | None = None,
    tz: tzinfo | None = None,
) -> tuple[datetime | None, datetime, datetime | None, datetime | None, str]:
    """Compute (start_utc, end_utc, prev_start_utc, prev_end_utc, bucket_mode)."""
    now = now_utc or datetime.now(UTC)
    local_tz = tz or _default_tz()
    now_local = now.astimezone(local_tz)
    key = (range_key or "7d").strip().lower()

    if key == "today":
        start_local = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
        start_utc = start_local.astimezone(UTC)
        span = now - start_utc
        prev_end = start_utc
        prev_start = (start_local - timedelta(days=1)).astimezone(UTC)
        # Keep equal elapsed comparison if early in the day, or full yesterday? Equal elapsed is fairer for KPI delta.
        prev_end = prev_start + span
        return start_utc, now, prev_start, prev_end, "hour"

    if key in ("7d", "30d"):
        days = 7 if key == "7d" else 30
        start_local = (now_local - timedelta(days=days - 1)).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        start_utc = start_local.astimezone(UTC)
        span = now - start_utc
        prev_end = start_utc
        prev_start = start_utc - span
        return start_utc, now, prev_start, prev_end, "day"

    if key == "month":
        start_local = now_local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start_utc = start_local.astimezone(UTC)
        prev_end_local = start_local
        prev_month_last = start_local - timedelta(days=1)
        prev_start_local = prev_month_last.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        return start_utc, now, prev_start_local.astimezone(UTC), prev_end_local.astimezone(UTC), "day"

    # "all"
    return None, now, None, None, "day"


def format_session_label(umo: str, raw_label: str = "") -> str:
    """Produce a concise human-readable label for an AstrBot UMO string."""
    if raw_label and raw_label.strip():
        return raw_label.strip()
    if not umo:
        return "未知会话"
    parts = umo.split(":")
    if len(parts) >= 3:
        platform = parts[0]
        msg_type = "群聊" if "Group" in parts[1] else ("私聊" if "Friend" in parts[1] else parts[1])
        sid = parts[-1]
        short_id = sid if len(sid) <= 12 else f"{sid[:6]}…{sid[-4:]}"
        return f"{platform} · {msg_type} ({short_id})"
    return umo if len(umo) <= 24 else f"{umo[:12]}…{umo[-6:]}"


class TurnStore:
    """Thread-safe async-friendly SQLite store for turn-level token & attribution records."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self._conn: sqlite3.Connection | None = None
        self._lock = asyncio.Lock()

    def _ensure_conn_sync(self) -> sqlite3.Connection:
        if self._conn is None:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.execute("PRAGMA busy_timeout=5000;")
            conn.executescript(_SCHEMA_SQL)
            cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(turn_records)").fetchall()}
            if "source_type" not in cols:
                conn.execute("ALTER TABLE turn_records ADD COLUMN source_type TEXT NOT NULL DEFAULT 'chat'")
            if "caller_plugin" not in cols:
                conn.execute("ALTER TABLE turn_records ADD COLUMN caller_plugin TEXT NOT NULL DEFAULT ''")
            if "caller_display_name" not in cols:
                conn.execute("ALTER TABLE turn_records ADD COLUMN caller_display_name TEXT NOT NULL DEFAULT ''")
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_turns_source_created ON turn_records(source_type, created_at DESC);"
            )
            conn.commit()
            self._conn = conn
        return self._conn

    async def init(self) -> None:
        async with self._lock:
            await asyncio.to_thread(self._ensure_conn_sync)

    async def close(self) -> None:
        async with self._lock:
            def _close() -> None:
                if self._conn is not None:
                    self._conn.close()
                    self._conn = None

            await asyncio.to_thread(_close)

    async def insert_turn(self, record: dict[str, Any]) -> int:
        """Insert a single turn record and return its row id."""
        created = parse_iso_utc(record.get("created_at")) or datetime.now(UTC)
        est = record.get("est")
        est_json = json.dumps(est if isinstance(est, dict) else {}, ensure_ascii=False)
        src_type = str(record.get("source_type") or "chat").strip().lower()
        if src_type not in ("chat", "chat_tool", "background"):
            src_type = "chat"
        params = (
            created.isoformat(),
            str(record.get("umo") or ""),
            str(record.get("session_label") or ""),
            str(record.get("provider_id") or ""),
            str(record.get("model") or ""),
            str(record.get("prompt_preview") or ""),
            max(0, int(record.get("input_other", 0) or 0)),
            max(0, int(record.get("input_cached", 0) or 0)),
            max(0, int(record.get("cache_creation", 0) or 0)),
            max(0, int(record.get("output_total", 0) or 0)),
            max(0, int(record.get("output_reasoning", 0) or 0)),
            est_json,
            1 if record.get("has_attribution") else 0,
            src_type,
            str(record.get("caller_plugin") or "").strip(),
            str(record.get("caller_display_name") or "").strip(),
        )

        async with self._lock:
            def _insert() -> int:
                conn = self._ensure_conn_sync()
                cur = conn.execute(
                    """
                    INSERT INTO turn_records (
                        created_at, umo, session_label, provider_id, model,
                        prompt_preview, input_other, input_cached, cache_creation,
                        output_total, output_reasoning, est_json, has_attribution,
                        source_type, caller_plugin, caller_display_name
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    params,
                )
                conn.commit()
                return int(cur.lastrowid or 0)

            return await asyncio.to_thread(_insert)

    async def prune_older_than(self, retain_days: int) -> int:
        """Delete records older than retain_days (0 disables pruning)."""
        if retain_days <= 0:
            return 0
        cutoff = (datetime.now(UTC) - timedelta(days=retain_days)).isoformat()
        async with self._lock:
            def _prune() -> int:
                conn = self._ensure_conn_sync()
                cur = conn.execute("DELETE FROM turn_records WHERE created_at < ?", (cutoff,))
                conn.commit()
                return int(cur.rowcount or 0)

            return await asyncio.to_thread(_prune)

    async def get_earliest_timestamp(self) -> datetime | None:
        async with self._lock:
            def _min_ts() -> str | None:
                conn = self._ensure_conn_sync()
                row = conn.execute("SELECT MIN(created_at) AS min_ts FROM turn_records").fetchone()
                return row["min_ts"] if row else None

            raw = await asyncio.to_thread(_min_ts)
            return parse_iso_utc(raw)

    async def fetch_rows(
        self,
        *,
        start_utc: datetime | None = None,
        end_utc: datetime | None = None,
        model: str | None = None,
        umo: str | None = None,
        query: str | None = None,
        include_background: bool = False,
        source_type: str | None = None,
    ) -> list[dict[str, Any]]:
        """Fetch matching turn rows ordered newest-first."""
        clauses: list[str] = []
        args: list[Any] = []
        st = str(source_type or "").strip().lower()
        if st in ("chat", "chat_tool", "background"):
            clauses.append("source_type = ?")
            args.append(st)
        elif not include_background:
            clauses.append("source_type != 'background'")
        if start_utc is not None:
            clauses.append("created_at >= ?")
            args.append(start_utc.astimezone(UTC).isoformat())
        if end_utc is not None:
            clauses.append("created_at <= ?")
            args.append(end_utc.astimezone(UTC).isoformat())
        if model:
            clauses.append("model = ?")
            args.append(model)
        if umo:
            clauses.append("umo = ?")
            args.append(umo)
        if query:
            like = f"%{query.strip()}%"
            clauses.append(
                "(prompt_preview LIKE ? OR model LIKE ? OR umo LIKE ? OR session_label LIKE ? OR caller_plugin LIKE ? OR caller_display_name LIKE ?)"
            )
            args.extend([like, like, like, like, like, like])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM turn_records {where_sql} ORDER BY created_at DESC, id DESC"

        async with self._lock:
            def _query() -> list[dict[str, Any]]:
                conn = self._ensure_conn_sync()
                rows = conn.execute(sql, args).fetchall()
                out: list[dict[str, Any]] = []
                for r in rows:
                    d = dict(r)
                    try:
                        d["est"] = json.loads(d.pop("est_json", "{}") or "{}")
                    except Exception:
                        d["est"] = {}
                    d["has_attribution"] = bool(d.get("has_attribution"))
                    d["source_type"] = str(d.get("source_type") or "chat")
                    d["caller_plugin"] = str(d.get("caller_plugin") or "")
                    d["caller_display_name"] = str(d.get("caller_display_name") or "")
                    d["is_native_legacy"] = False
                    out.append(d)
                return out

            return await asyncio.to_thread(_query)

    async def fetch_record_by_id(self, record_id: int) -> dict[str, Any] | None:
        async with self._lock:
            def _one() -> dict[str, Any] | None:
                conn = self._ensure_conn_sync()
                row = conn.execute("SELECT * FROM turn_records WHERE id = ?", (record_id,)).fetchone()
                if not row:
                    return None
                d = dict(row)
                try:
                    d["est"] = json.loads(d.pop("est_json", "{}") or "{}")
                except Exception:
                    d["est"] = {}
                d["has_attribution"] = bool(d.get("has_attribution"))
                d["source_type"] = str(d.get("source_type") or "chat")
                d["caller_plugin"] = str(d.get("caller_plugin") or "")
                d["caller_display_name"] = str(d.get("caller_display_name") or "")
                d["is_native_legacy"] = False
                return d

            return await asyncio.to_thread(_one)

    async def list_observed_models(self) -> list[str]:
        async with self._lock:
            def _models() -> list[str]:
                conn = self._ensure_conn_sync()
                rows = conn.execute(
                    "SELECT DISTINCT model FROM turn_records WHERE model != '' ORDER BY model ASC"
                ).fetchall()
                return [str(r["model"]) for r in rows if r["model"]]

            return await asyncio.to_thread(_models)

    async def count_records_by_model(self) -> dict[str, int]:
        """Return stored record counts grouped by lowercased model identifier."""
        async with self._lock:
            def _counts() -> dict[str, int]:
                conn = self._ensure_conn_sync()
                rows = conn.execute(
                    "SELECT LOWER(TRIM(model)) AS m, COUNT(*) AS cnt FROM turn_records WHERE TRIM(model) != '' GROUP BY LOWER(TRIM(model))"
                ).fetchall()
                return {str(r["m"]): int(r["cnt"] or 0) for r in rows if r["m"]}

            return await asyncio.to_thread(_counts)

    async def delete_records_by_model(self, model: str) -> int:
        """Delete all stored turn records matching a model name (case-insensitive) and reclaim space."""
        key = str(model or "").strip().lower()
        if not key:
            return 0
        async with self._lock:
            def _delete() -> int:
                conn = self._ensure_conn_sync()
                cur = conn.execute("DELETE FROM turn_records WHERE LOWER(TRIM(model)) = ?", (key,))
                conn.commit()
                deleted = int(cur.rowcount or 0)
                if deleted > 0:
                    try:
                        conn.execute("VACUUM")
                    except Exception:
                        pass
                return deleted

            return await asyncio.to_thread(_delete)

    async def count_records(self, *, include_background: bool = True) -> int:
        async with self._lock:
            def _count() -> int:
                conn = self._ensure_conn_sync()
                sql = (
                    "SELECT COUNT(*) AS cnt FROM turn_records"
                    if include_background
                    else "SELECT COUNT(*) AS cnt FROM turn_records WHERE source_type != 'background'"
                )
                row = conn.execute(sql).fetchone()
                return int(row["cnt"] or 0) if row else 0

            return await asyncio.to_thread(_count)

    async def count_background_records(self) -> int:
        async with self._lock:
            def _count() -> int:
                conn = self._ensure_conn_sync()
                row = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM turn_records WHERE source_type = 'background'"
                ).fetchone()
                return int(row["cnt"] or 0) if row else 0

            return await asyncio.to_thread(_count)

    async def clear_all_records(self) -> int:
        async with self._lock:
            def _clear() -> int:
                conn = self._ensure_conn_sync()
                cur = conn.execute("DELETE FROM turn_records")
                conn.commit()
                try:
                    conn.execute("VACUUM")
                except Exception:
                    pass
                return int(cur.rowcount or 0)

            return await asyncio.to_thread(_clear)


def enrich_turn_row(
    row: dict[str, Any],
    pricing_cfg: dict[str, Any],
    *,
    tz: tzinfo | None = None,
) -> dict[str, Any]:
    """Attach pricing resolution (with time-of-day periods) and full 10-dim breakdown."""
    custom_pricing = pricing_cfg.get("custom_pricing") or {}
    rate = float(pricing_cfg.get("usd_to_cny") or 7.2)
    alloc_mode = str(pricing_cfg.get("allocation_mode") or "prefix_cache")
    model = str(row.get("model") or "")
    base_price, matched_key, source = match_pricing(model, custom_pricing)
    dt_utc = parse_iso_utc(row.get("created_at"))
    price, matched_period = resolve_effective_price(base_price, dt_utc, tz or _default_tz())

    alloc = allocate_turn_breakdown(
        row.get("est") or {},
        row.get("input_other", 0),
        row.get("input_cached", 0),
        row.get("output_total", 0),
        row.get("output_reasoning", 0),
        price,
        rate,
        cache_creation=row.get("cache_creation", 0),
        allocation_mode=alloc_mode,
    )

    umo = str(row.get("umo") or "")
    label = format_session_label(umo, str(row.get("session_label") or ""))
    in_total = int(alloc["input_total"] or 0)
    in_cached = int(row.get("input_cached", 0) or 0)
    hit_rate = round((in_cached / in_total * 100.0) if in_total > 0 else 0.0, 2)
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "umo": umo,
        "session_label": label,
        "provider_id": row.get("provider_id", ""),
        "model": model or "unknown",
        "prompt_preview": row.get("prompt_preview", ""),
        "input_other": int(row.get("input_other", 0) or 0),
        "input_cached": in_cached,
        "cache_creation": int(row.get("cache_creation", 0) or 0),
        "input_total": in_total,
        "output_total": alloc["output_total"],
        "output_reasoning": int(row.get("output_reasoning", 0) or 0),
        "total_tokens": alloc["total_tokens"],
        "cache_hit_rate": hit_rate,
        "cost_usd": alloc["cost_usd"],
        "cache_savings_usd": alloc["cache_savings_usd"],
        "priced": price is not None,
        "price_source": source,
        "matched_key": matched_key,
        "price_used": price,
        "matched_period": matched_period,
        "has_attribution": alloc["has_attribution"],
        "allocation_mode": alloc["allocation_mode"],
        "is_native_legacy": False,
        "source_type": str(row.get("source_type") or "chat"),
        "caller_plugin": str(row.get("caller_plugin") or ""),
        "caller_display_name": str(row.get("caller_display_name") or ""),
        "agent_type": "",
        "breakdown": alloc["breakdown"],
        "plugin_injected_sub": alloc["plugin_injected_sub"],
        "plugin_injected_by_plugin": alloc["plugin_injected_by_plugin"],
    }


def aggregate_summary(
    rows: list[dict[str, Any]],
    prev_rows: list[dict[str, Any]],
    pricing_cfg: dict[str, Any],
    *,
    bucket_mode: str = "day",
    tz: tzinfo | None = None,
) -> dict[str, Any]:
    """Aggregate KPIs, period deltas, trend buckets, 9-dim breakdown, models, and sessions."""
    local_tz = tz or _default_tz()
    custom_pricing = pricing_cfg.get("custom_pricing") or {}
    rate = float(pricing_cfg.get("usd_to_cny") or 7.2)

    def _compute_kpis(raw_rows: list[dict[str, Any]]) -> dict[str, Any]:
        cost_usd = 0.0
        savings_usd = 0.0
        in_other = 0
        in_cached = 0
        in_cc = 0
        out_total = 0
        out_reason = 0
        unpriced = 0
        chat_calls = 0
        tool_calls = 0
        bg_calls = 0
        for r in raw_rows:
            src = str(r.get("source_type") or "chat")
            if src == "background":
                bg_calls += 1
            elif src == "chat_tool":
                tool_calls += 1
            else:
                chat_calls += 1
            base_price, _, _ = match_pricing(r.get("model"), custom_pricing)
            dt_utc = parse_iso_utc(r.get("created_at"))
            eff_price, _ = resolve_effective_price(base_price, dt_utc, local_tz)
            c, s = compute_cost_usd(
                r.get("input_other", 0),
                r.get("input_cached", 0),
                r.get("output_total", 0),
                eff_price,
                rate,
                cache_creation=r.get("cache_creation", 0),
            )
            if c is None:
                unpriced += 1
            else:
                cost_usd += c
            savings_usd += s
            in_other += int(r.get("input_other", 0) or 0)
            in_cached += int(r.get("input_cached", 0) or 0)
            in_cc += int(r.get("cache_creation", 0) or 0)
            out_total += int(r.get("output_total", 0) or 0)
            out_reason += int(r.get("output_reasoning", 0) or 0)

        calls = len(raw_rows)
        total_in = in_other + in_cached + in_cc
        total_tok = total_in + out_total
        hit_rate = (in_cached / total_in * 100.0) if total_in > 0 else 0.0
        avg_cost = (cost_usd / calls) if calls > 0 else 0.0
        return {
            "cost_usd": round(cost_usd, 6),
            "cache_savings_usd": round(savings_usd, 6),
            "total_tokens": total_tok,
            "input_other": in_other,
            "input_cached": in_cached,
            "cache_creation": in_cc,
            "output_total": out_total,
            "output_reasoning": out_reason,
            "calls": calls,
            "cache_hit_rate": round(hit_rate, 2),
            "avg_cost_usd": round(avg_cost, 6),
            "unpriced_calls": unpriced,
            "chat_calls": chat_calls,
            "tool_calls": tool_calls,
            "background_calls": bg_calls,
        }

    kpis = _compute_kpis(rows)
    prev_kpis = _compute_kpis(prev_rows)

    trend_map: dict[str, dict[str, Any]] = {}
    model_map: dict[str, dict[str, Any]] = {}
    session_map: dict[str, dict[str, Any]] = {}

    bd_totals: dict[str, dict[str, Any]] = {
        dim: {"tokens": 0, "cost_usd": 0.0} for dim in ALL_DIMENSIONS
    }
    sub_totals: dict[str, dict[str, Any]] = {
        sub: {"tokens": 0, "cost_usd": 0.0} for sub in PLUGIN_SUB_DIMENSIONS
    }
    by_plugin_totals: dict[str, dict[str, Any]] = {}
    attributed_calls = 0
    attributed_tokens = 0
    attributed_cost = 0.0

    for r in rows:
        enriched = enrich_turn_row(r, pricing_cfg, tz=local_tz)
        c_usd = float(enriched["cost_usd"] or 0.0)
        dt = parse_iso_utc(enriched["created_at"])

        # Trend bucket
        if dt is not None:
            dt_local = dt.astimezone(local_tz)
            if bucket_mode == "hour":
                b_key = dt_local.strftime("%Y-%m-%d %H:00")
                b_label = dt_local.strftime("%H:00")
            else:
                b_key = dt_local.strftime("%Y-%m-%d")
                b_label = dt_local.strftime("%m-%d")
            tb = trend_map.setdefault(
                b_key,
                {
                    "bucket": b_key,
                    "label": b_label,
                    "cost_usd": 0.0,
                    "input_other": 0,
                    "input_cached": 0,
                    "cache_creation": 0,
                    "output_total": 0,
                    "calls": 0,
                },
            )
            tb["cost_usd"] += c_usd
            tb["input_other"] += enriched["input_other"]
            tb["input_cached"] += enriched["input_cached"]
            tb["cache_creation"] += enriched["cache_creation"]
            tb["output_total"] += enriched["output_total"]
            tb["calls"] += 1

        # Model aggregation
        m_name = enriched["model"]
        mm = model_map.setdefault(
            m_name,
            {
                "model": m_name,
                "calls": 0,
                "input_other": 0,
                "input_cached": 0,
                "cache_creation": 0,
                "output_total": 0,
                "total_tokens": 0,
                "cost_usd": 0.0,
                "cache_savings_usd": 0.0,
                "priced": enriched["priced"],
                "price_source": enriched["price_source"],
                "matched_key": enriched["matched_key"],
            },
        )
        mm["calls"] += 1
        mm["input_other"] += enriched["input_other"]
        mm["input_cached"] += enriched["input_cached"]
        mm["cache_creation"] += enriched["cache_creation"]
        mm["output_total"] += enriched["output_total"]
        mm["total_tokens"] += enriched["total_tokens"]
        mm["cost_usd"] += c_usd
        mm["cache_savings_usd"] += enriched["cache_savings_usd"]

        # Session aggregation (exclude background plugin calls so plugins never appear as chat sessions)
        if enriched["source_type"] != "background":
            umo_key = enriched["umo"] or "unknown"
            sm = session_map.setdefault(
                umo_key,
                {
                    "umo": umo_key,
                    "label": enriched["session_label"],
                    "calls": 0,
                    "total_tokens": 0,
                    "cost_usd": 0.0,
                    "plugin_injected_tokens": 0,
                },
            )
            sm["calls"] += 1
            sm["total_tokens"] += enriched["total_tokens"]
            sm["cost_usd"] += c_usd
            if enriched["has_attribution"]:
                sm["plugin_injected_tokens"] += enriched["breakdown"]["plugin_injected"]["tokens"]

        if enriched["source_type"] == "background":
            pname = str(enriched.get("caller_plugin") or "").strip() or "__unknown_bg__"
            pdisp = str(enriched.get("caller_display_name") or "").strip() or (
                "未知后台调用" if pname == "__unknown_bg__" else pname
            )
            acc = by_plugin_totals.setdefault(
                pname,
                {
                    "name": pname,
                    "display_name": pdisp,
                    "tokens": 0,
                    "cost_usd": 0.0,
                    "channels": {ch: 0 for ch in PLUGIN_CHANNELS},
                    "background_calls": 0,
                    "background_tokens": 0,
                },
            )
            if acc["display_name"] == pname and pdisp and pdisp != pname:
                acc["display_name"] = pdisp
            acc["tokens"] += int(enriched["total_tokens"] or 0)
            acc["cost_usd"] += c_usd
            acc["background_calls"] += 1
            acc["background_tokens"] += int(enriched["total_tokens"] or 0)

        # Global 9-dimension breakdown (for attributed rows, plus output for all rows)
        if enriched["has_attribution"]:
            attributed_calls += 1
            attributed_tokens += enriched["total_tokens"]
            attributed_cost += c_usd
            for dim in ALL_DIMENSIONS:
                bd_totals[dim]["tokens"] += enriched["breakdown"][dim]["tokens"]
                bd_totals[dim]["cost_usd"] += float(enriched["breakdown"][dim]["cost_usd"] or 0.0)
            for sub in PLUGIN_SUB_DIMENSIONS:
                sub_totals[sub]["tokens"] += enriched["plugin_injected_sub"][sub]["tokens"]
                sub_totals[sub]["cost_usd"] += float(
                    enriched["plugin_injected_sub"][sub]["cost_usd"] or 0.0
                )
            for pitem in enriched.get("plugin_injected_by_plugin") or []:
                pname = str(pitem.get("name") or "")
                if not pname:
                    continue
                pdisp = str(pitem.get("display_name") or pname).strip() or pname
                acc = by_plugin_totals.setdefault(
                    pname,
                    {
                        "name": pname,
                        "display_name": pdisp,
                        "tokens": 0,
                        "cost_usd": 0.0,
                        "channels": {ch: 0 for ch in PLUGIN_CHANNELS},
                        "background_calls": 0,
                        "background_tokens": 0,
                    },
                )
                if acc["display_name"] == pname and pdisp and pdisp != pname:
                    acc["display_name"] = pdisp
                acc["tokens"] += int(pitem.get("tokens", 0) or 0)
                acc["cost_usd"] += float(pitem.get("cost_usd") or 0.0)
                ch_map = pitem.get("channels") or {}
                for ch in PLUGIN_CHANNELS:
                    acc["channels"][ch] += int(ch_map.get(ch, 0) or 0)

    trend = sorted(trend_map.values(), key=lambda x: x["bucket"])
    for tb in trend:
        tb["cost_usd"] = round(tb["cost_usd"], 6)

    total_cost = kpis["cost_usd"]
    models = sorted(model_map.values(), key=lambda x: (x["cost_usd"], x["total_tokens"]), reverse=True)
    for m in models:
        m["cost_usd"] = round(m["cost_usd"], 6)
        m["cache_savings_usd"] = round(m["cache_savings_usd"], 6)
        m["share_pct"] = round((m["cost_usd"] / total_cost * 100.0) if total_cost > 0 else 0.0, 2)
        m_in = m["input_other"] + m["input_cached"] + m["cache_creation"]
        m["cache_hit_rate"] = round((m["input_cached"] / m_in * 100.0) if m_in > 0 else 0.0, 2)

    sessions_total_cost = sum(s["cost_usd"] for s in session_map.values())
    sessions_total_tokens = sum(s["total_tokens"] for s in session_map.values())
    sessions = sorted(session_map.values(), key=lambda x: (x["cost_usd"], x["total_tokens"]), reverse=True)[:15]
    for s in sessions:
        s["cost_usd"] = round(s["cost_usd"], 6)
        s["share_pct"] = round(
            (s["cost_usd"] / sessions_total_cost * 100.0)
            if sessions_total_cost > 0
            else ((s["total_tokens"] / sessions_total_tokens * 100.0) if sessions_total_tokens > 0 else 0.0),
            2,
        )

    global_bd: dict[str, Any] = {}
    for dim in ALL_DIMENSIONS:
        tok = bd_totals[dim]["tokens"]
        c = bd_totals[dim]["cost_usd"]
        pct = (c / attributed_cost * 100.0) if attributed_cost > 0 else (
            (tok / attributed_tokens * 100.0) if attributed_tokens > 0 else 0.0
        )
        global_bd[dim] = {
            "tokens": tok,
            "cost_usd": round(c, 6),
            "pct": round(pct, 2),
        }
    global_sub: dict[str, Any] = {}
    for sub in PLUGIN_SUB_DIMENSIONS:
        tok = sub_totals[sub]["tokens"]
        c = sub_totals[sub]["cost_usd"]
        pct = (c / attributed_cost * 100.0) if attributed_cost > 0 else (
            (tok / attributed_tokens * 100.0) if attributed_tokens > 0 else 0.0
        )
        global_sub[sub] = {
            "tokens": tok,
            "cost_usd": round(c, 6),
            "pct": round(pct, 2),
        }

    pct_cost_denom = total_cost if kpis.get("background_calls", 0) > 0 else attributed_cost
    pct_tok_denom = kpis["total_tokens"] if kpis.get("background_calls", 0) > 0 else attributed_tokens
    global_by_plugin: list[dict[str, Any]] = []
    for pacc in sorted(by_plugin_totals.values(), key=lambda x: (x["cost_usd"], x["tokens"]), reverse=True):
        tok = pacc["tokens"]
        c = pacc["cost_usd"]
        pct = (c / pct_cost_denom * 100.0) if pct_cost_denom > 0 else (
            (tok / pct_tok_denom * 100.0) if pct_tok_denom > 0 else 0.0
        )
        global_by_plugin.append(
            {
                "name": pacc["name"],
                "display_name": pacc["display_name"],
                "tokens": tok,
                "cost_usd": round(c, 6),
                "pct": round(pct, 2),
                "channels": pacc["channels"],
                "background_calls": pacc.get("background_calls", 0),
                "background_tokens": pacc.get("background_tokens", 0),
            }
        )

    return {
        "kpis": kpis,
        "prev_kpis": prev_kpis,
        "trend": trend,
        "global_breakdown": {
            "attributed_calls": attributed_calls,
            "total_calls": len(rows),
            "dimensions": global_bd,
            "plugin_injected_sub": global_sub,
            "plugin_injected_by_plugin": global_by_plugin,
        },
        "models": models,
        "sessions": sessions,
    }


def aggregate_plugins(
    rows: list[dict[str, Any]],
    pricing_cfg: dict[str, Any],
    *,
    bucket_mode: str = "day",
    tz: tzinfo | None = None,
    plugin_name: str | None = None,
    page: int = 1,
    page_size: int = 20,
    mode: str = "all",
) -> dict[str, Any]:
    """Aggregate per-plugin injection and background direct call costs across turns."""
    local_tz = tz or _default_tz()
    m = (mode or "all").strip().lower()
    if m not in ("all", "injected", "background"):
        m = "all"

    baseline_cost = 0.0
    baseline_tokens = 0
    baseline_calls = 0
    plugin_total_cost = 0.0
    plugin_total_tokens = 0
    injected_total_cost = 0.0
    injected_total_tokens = 0
    injected_calls = 0
    background_total_cost = 0.0
    background_total_tokens = 0
    background_calls = 0

    plugin_map: dict[str, dict[str, Any]] = {}
    turns_by_plugin: dict[str, list[dict[str, Any]]] = {}
    trend_map: dict[str, dict[str, Any]] = {}

    def _ensure_plugin_acc(pname: str, pdisp: str) -> dict[str, Any]:
        acc = plugin_map.get(pname)
        if acc is None:
            acc = {
                "name": pname,
                "display_name": pdisp or pname,
                "calls": 0,
                "tokens": 0,
                "cost_usd": 0.0,
                "has_cost": False,
                "channels": {ch: 0 for ch in PLUGIN_CHANNELS},
                "injected_calls": 0,
                "injected_tokens": 0,
                "injected_cost_usd": 0.0,
                "background_calls": 0,
                "background_tokens": 0,
                "background_cost_usd": 0.0,
            }
            plugin_map[pname] = acc
        elif acc["display_name"] == pname and pdisp and pdisp != pname:
            acc["display_name"] = pdisp
        return acc

    for r in rows:
        en = enrich_turn_row(r, pricing_cfg, tz=local_tz)
        src = str(en.get("source_type") or "chat")
        is_bg = src == "background"
        t_cost = float(en.get("cost_usd") or 0.0)
        t_tok = int(en.get("total_tokens") or 0)
        in_scope = m == "all" or (m == "background" and is_bg) or (m == "injected" and not is_bg)

        tb: dict[str, Any] | None = None
        if in_scope:
            baseline_cost += t_cost
            baseline_tokens += t_tok
            baseline_calls += 1
            dt = parse_iso_utc(en.get("created_at"))
            if dt is not None:
                dt_local = dt.astimezone(local_tz)
                if bucket_mode == "hour":
                    b_key = dt_local.strftime("%Y-%m-%d %H:00")
                    b_label = dt_local.strftime("%H:00")
                else:
                    b_key = dt_local.strftime("%Y-%m-%d")
                    b_label = dt_local.strftime("%m-%d")
                tb = trend_map.setdefault(
                    b_key,
                    {
                        "bucket": b_key,
                        "label": b_label,
                        "total_dialogue_cost_usd": 0.0,
                        "total_plugin_cost_usd": 0.0,
                        "total_plugin_tokens": 0,
                        "by_plugin": {},
                        "calls": 0,
                    },
                )
                tb["total_dialogue_cost_usd"] += t_cost
                tb["calls"] += 1

        if not is_bg:
            injected_list = en.get("plugin_injected_by_plugin") or []
            if injected_list:
                injected_calls += 1
            for pitem in injected_list:
                pname = str(pitem.get("name") or "").strip()
                if not pname:
                    continue
                pdisp = str(pitem.get("display_name") or pname).strip() or pname
                ptok = int(pitem.get("tokens") or 0)
                has_cost = pitem.get("cost_usd") is not None
                pcost = float(pitem.get("cost_usd") or 0.0) if has_cost else 0.0
                ch_map = pitem.get("channels") or {}
                clean_ch = {ch: int(ch_map.get(ch, 0) or 0) for ch in PLUGIN_CHANNELS}

                injected_total_tokens += ptok
                injected_total_cost += pcost

                if m in ("all", "injected"):
                    plugin_total_tokens += ptok
                    plugin_total_cost += pcost
                    if tb is not None:
                        tb["total_plugin_cost_usd"] += pcost
                        tb["total_plugin_tokens"] += ptok
                        prev_pc, prev_pt = tb["by_plugin"].get(pname, (0.0, 0))
                        tb["by_plugin"][pname] = (prev_pc + pcost, prev_pt + ptok)

                    acc = _ensure_plugin_acc(pname, pdisp)
                    acc["calls"] += 1
                    acc["tokens"] += ptok
                    acc["cost_usd"] += pcost
                    acc["has_cost"] = acc["has_cost"] or has_cost
                    acc["injected_calls"] += 1
                    acc["injected_tokens"] += ptok
                    acc["injected_cost_usd"] += pcost
                    for ch in PLUGIN_CHANNELS:
                        acc["channels"][ch] += clean_ch[ch]

                    turns_by_plugin.setdefault(pname, []).append(
                        {
                            "id": en["id"],
                            "created_at": en["created_at"],
                            "umo": en["umo"],
                            "session_label": en["session_label"],
                            "model": en["model"],
                            "prompt_preview": en["prompt_preview"],
                            "turn_total_tokens": t_tok,
                            "turn_cost_usd": en["cost_usd"],
                            "plugin_tokens": ptok,
                            "plugin_cost_usd": round(pcost, 6) if has_cost else None,
                            "plugin_pct_of_turn": round(float(pitem.get("pct") or 0.0), 2),
                            "channels": clean_ch,
                            "call_kind": "injected",
                            "source_type": src,
                            "matched_period": en.get("matched_period"),
                        }
                    )
        else:
            background_calls += 1
            background_total_tokens += t_tok
            has_cost = en.get("cost_usd") is not None
            pcost = t_cost if has_cost else 0.0
            background_total_cost += pcost

            if m in ("all", "background"):
                pname = str(en.get("caller_plugin") or "").strip() or "__unknown_bg__"
                pdisp = str(en.get("caller_display_name") or "").strip() or (
                    "未知后台调用" if pname == "__unknown_bg__" else pname
                )
                plugin_total_tokens += t_tok
                plugin_total_cost += pcost

                if tb is not None:
                    tb["total_plugin_cost_usd"] += pcost
                    tb["total_plugin_tokens"] += t_tok
                    prev_pc, prev_pt = tb["by_plugin"].get(pname, (0.0, 0))
                    tb["by_plugin"][pname] = (prev_pc + pcost, prev_pt + t_tok)

                acc = _ensure_plugin_acc(pname, pdisp)
                acc["calls"] += 1
                acc["tokens"] += t_tok
                acc["cost_usd"] += pcost
                acc["has_cost"] = acc["has_cost"] or has_cost
                acc["background_calls"] += 1
                acc["background_tokens"] += t_tok
                acc["background_cost_usd"] += pcost

                turns_by_plugin.setdefault(pname, []).append(
                    {
                        "id": en["id"],
                        "created_at": en["created_at"],
                        "umo": en["umo"],
                        "session_label": en["session_label"],
                        "model": en["model"],
                        "prompt_preview": en["prompt_preview"],
                        "turn_total_tokens": t_tok,
                        "turn_cost_usd": en["cost_usd"],
                        "plugin_tokens": t_tok,
                        "plugin_cost_usd": round(pcost, 6) if has_cost else None,
                        "plugin_pct_of_turn": 100.0,
                        "channels": {ch: 0 for ch in PLUGIN_CHANNELS},
                        "call_kind": "background",
                        "source_type": "background",
                        "matched_period": en.get("matched_period"),
                    }
                )

    plugins_out: list[dict[str, Any]] = []
    for acc in sorted(
        plugin_map.values(),
        key=lambda x: (x["cost_usd"], x["tokens"]),
        reverse=True,
    ):
        calls = acc["calls"]
        tok = acc["tokens"]
        c_usd = acc["cost_usd"]
        pct_of_total = (
            (c_usd / baseline_cost * 100.0)
            if baseline_cost > 0
            else ((tok / baseline_tokens * 100.0) if baseline_tokens > 0 else 0.0)
        )
        share_of_plugins = (
            (c_usd / plugin_total_cost * 100.0)
            if plugin_total_cost > 0
            else ((tok / plugin_total_tokens * 100.0) if plugin_total_tokens > 0 else 0.0)
        )
        plugins_out.append(
            {
                "name": acc["name"],
                "display_name": acc["display_name"],
                "calls": calls,
                "tokens": tok,
                "avg_tokens": round(tok / calls) if calls > 0 else 0,
                "cost_usd": round(c_usd, 6) if acc["has_cost"] else None,
                "avg_cost_usd": round(c_usd / calls, 6) if (acc["has_cost"] and calls > 0) else None,
                "pct": round(pct_of_total, 2),
                "share_of_plugins_pct": round(share_of_plugins, 2),
                "channels": acc["channels"],
                "injected_calls": acc["injected_calls"],
                "injected_tokens": acc["injected_tokens"],
                "injected_cost_usd": round(acc["injected_cost_usd"], 6),
                "background_calls": acc["background_calls"],
                "background_tokens": acc["background_tokens"],
                "background_cost_usd": round(acc["background_cost_usd"], 6),
            }
        )

    selected = (plugin_name or "").strip()
    if selected not in plugin_map:
        selected = plugins_out[0]["name"] if plugins_out else ""

    trend_out: list[dict[str, Any]] = []
    for tb in sorted(trend_map.values(), key=lambda x: x["bucket"]):
        sel_c, sel_t = tb["by_plugin"].get(selected, (0.0, 0)) if selected else (0.0, 0)
        trend_out.append(
            {
                "bucket": tb["bucket"],
                "label": tb["label"],
                "total_dialogue_cost_usd": round(tb["total_dialogue_cost_usd"], 6),
                "total_plugin_cost_usd": round(tb["total_plugin_cost_usd"], 6),
                "total_plugin_tokens": tb["total_plugin_tokens"],
                "selected_plugin_cost_usd": round(sel_c, 6),
                "selected_plugin_tokens": sel_t,
                "calls": tb["calls"],
            }
        )

    selected_turns = turns_by_plugin.get(selected, []) if selected else []
    total_turns = len(selected_turns)
    offset = max(0, (page - 1) * page_size)
    page_slice = selected_turns[offset : offset + page_size]

    plugin_share_pct = (
        (plugin_total_cost / baseline_cost * 100.0)
        if baseline_cost > 0
        else ((plugin_total_tokens / baseline_tokens * 100.0) if baseline_tokens > 0 else 0.0)
    )

    return {
        "mode": m,
        "summary": {
            "total_dialogue_cost_usd": round(baseline_cost, 6),
            "total_dialogue_tokens": baseline_tokens,
            "total_calls": baseline_calls,
            "plugin_total_cost_usd": round(plugin_total_cost, 6),
            "plugin_total_tokens": plugin_total_tokens,
            "plugin_share_pct": round(plugin_share_pct, 2),
            "active_plugins_count": len(plugins_out),
            "injected_cost_usd": round(injected_total_cost, 6),
            "injected_tokens": injected_total_tokens,
            "injected_calls": injected_calls,
            "background_cost_usd": round(background_total_cost, 6),
            "background_tokens": background_total_tokens,
            "background_calls": background_calls,
        },
        "trend": trend_out,
        "plugins": plugins_out,
        "selected_plugin": selected,
        "records": {
            "items": page_slice,
            "total": total_turns,
            "page": page,
            "page_size": page_size,
        },
    }
