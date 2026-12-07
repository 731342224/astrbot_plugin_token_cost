import type { CurrencyCode } from "./types";

export function currencySymbol(currency: CurrencyCode): string {
  return currency === "CNY" ? "￥" : "$";
}

export function convertUsd(
  amountUsd: number | null | undefined,
  currency: CurrencyCode,
  usdToCny: number,
): number | null {
  if (amountUsd === null || amountUsd === undefined || Number.isNaN(amountUsd)) {
    return null;
  }
  return currency === "CNY" ? amountUsd * (usdToCny > 0 ? usdToCny : 7.2) : amountUsd;
}

export function formatCost(
  amountUsd: number | null | undefined,
  currency: CurrencyCode,
  usdToCny: number,
): string {
  const val = convertUsd(amountUsd, currency, usdToCny);
  if (val === null) return "未定价";
  const sym = currencySymbol(currency);
  if (val === 0) return `${sym}0.00`;
  if (val < 0.0001) return `<${sym}0.0001`;
  if (val < 0.01) return `${sym}${val.toFixed(4)}`;
  if (val < 10) return `${sym}${val.toFixed(3)}`;
  return `${sym}${val.toFixed(2)}`;
}

export function formatTokens(n: number | null | undefined): string {
  const val = Math.max(0, Math.round(n ?? 0));
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 10_000) return `${(val / 1_000).toFixed(1)}k`;
  return val.toLocaleString("en-US");
}

export function formatExactTokens(n: number | null | undefined): string {
  return Math.max(0, Math.round(n ?? 0)).toLocaleString("en-US");
}

export function formatPct(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0.0%";
  return `${v.toFixed(1)}%`;
}

export function calcDeltaPct(current: number, previous: number): number | null {
  if (!Number.isFinite(previous) || previous <= 0) {
    return current > 0 ? null : 0;
  }
  return ((current - previous) / previous) * 100;
}

export function formatDateTime(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}:${ss}`;
}
