import { and, eq, gte, lt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { saleLines, sales, shops } from "@/lib/db/schema";

export const runtime = "nodejs";

type Period = "day" | "week" | "month" | "year";

function isPeriod(value: string | null): value is Period {
  return value === "day" || value === "week" || value === "month" || value === "year";
}

function isDateKey(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() > 0 &&
    date.getUTCFullYear() < 9999 &&
    date.toISOString().slice(0, 10) === value;
}

function shiftDate(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function startOfWeek(dateKey: string) {
  const weekday = new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();
  return shiftDate(dateKey, -((weekday + 6) % 7));
}

function getRange(period: Period, anchorDate: string) {
  if (period === "day") return { start: anchorDate, end: shiftDate(anchorDate, 1) };
  if (period === "week") {
    const start = startOfWeek(anchorDate);
    return { start, end: shiftDate(start, 7) };
  }
  if (period === "month") {
    const start = `${anchorDate.slice(0, 7)}-01`;
    const date = new Date(`${start}T00:00:00.000Z`);
    date.setUTCMonth(date.getUTCMonth() + 1);
    return { start, end: date.toISOString().slice(0, 10) };
  }
  const start = `${anchorDate.slice(0, 4)}-01-01`;
  return { start, end: `${Number(anchorDate.slice(0, 4)) + 1}-01-01` };
}

function dateKeyInZone(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export async function GET(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'Admin." }, { status: 403 });

    const url = new URL(request.url);
    const requestedPeriod = url.searchParams.get("period");
    const period = requestedPeriod === null ? "month" : requestedPeriod;
    const requestedDate = url.searchParams.get("date");
    if (!isPeriod(period) || (requestedDate !== null && !isDateKey(requestedDate))) {
      return NextResponse.json({ error: "Période ou date invalide." }, { status: 422 });
    }

    const [shop] = await db.select({
      timezone: shops.timezone,
      defaultCurrency: shops.currency,
    }).from(shops)
      .where(and(eq(shops.id, session.shopId), eq(shops.active, true)))
      .limit(1);
    if (!shop) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });

    let anchorDate: string;
    try {
      const localToday = dateKeyInZone(new Date(), shop.timezone);
      anchorDate = requestedDate ?? localToday;
    } catch {
      return NextResponse.json({ error: "Le fuseau horaire de la boutique est invalide." }, { status: 409 });
    }
    const range = getRange(period, anchorDate);
    const from = sql<Date>`(${range.start}::timestamp at time zone ${shop.timezone})`;
    const until = sql<Date>`(${range.end}::timestamp at time zone ${shop.timezone})`;
    const filters = [
      eq(sales.shopId, session.shopId),
      gte(sales.createdAt, from),
      lt(sales.createdAt, until),
    ];

    const bucket = period === "day"
      ? sql<string>`to_char(date_trunc('hour', ${sales.createdAt} at time zone ${shop.timezone}), 'YYYY-MM-DD"T"HH24:00:00')`
      : period === "year"
        ? sql<string>`to_char(date_trunc('month', ${sales.createdAt} at time zone ${shop.timezone}), 'YYYY-MM')`
        : sql<string>`to_char(date_trunc('day', ${sales.createdAt} at time zone ${shop.timezone}), 'YYYY-MM-DD')`;

    const [series, summaryRows, unitsByCurrency, topItems] = await Promise.all([
      db.select({
        bucket,
        currency: sales.currency,
        salesCount: sql<number>`count(${sales.id})::int`,
        salesTotal: sql<string>`coalesce(sum(${sales.totalAmount}), 0)::text`,
      }).from(sales)
        .where(and(...filters))
        .groupBy(bucket, sales.currency)
        .orderBy(bucket),
      db.select({
        currency: sales.currency,
        salesCount: sql<number>`count(${sales.id})::int`,
        salesTotal: sql<string>`coalesce(sum(${sales.totalAmount}), 0)::text`,
      }).from(sales)
        .where(and(...filters))
        .groupBy(sales.currency),
      db.select({
        currency: saleLines.currency,
        unitsSold: sql<number>`coalesce(sum(${saleLines.quantity}), 0)::int`,
      }).from(saleLines)
        .innerJoin(sales, and(eq(sales.shopId, saleLines.shopId), eq(sales.id, saleLines.saleId)))
        .where(and(...filters))
        .groupBy(saleLines.currency),
      db.select({
        category: saleLines.categoryName,
        brand: saleLines.brandName,
        model: saleLines.modelName,
        currency: saleLines.currency,
        salesCount: sql<number>`count(distinct ${sales.id})::int`,
        unitsSold: sql<number>`sum(${saleLines.quantity})::int`,
        salesTotal: sql<string>`coalesce(sum(${saleLines.lineTotal}), 0)::text`,
      }).from(saleLines)
        .innerJoin(sales, and(eq(sales.shopId, saleLines.shopId), eq(sales.id, saleLines.saleId)))
        .where(and(...filters))
        .groupBy(saleLines.categoryName, saleLines.brandName, saleLines.modelName, saleLines.currency)
        .orderBy(sql`sum(${saleLines.quantity}) desc`)
        .limit(100),
    ]);

    const unitsMap = new Map(unitsByCurrency.map((item) => [item.currency, item.unitsSold]));
    const currencyTotals = summaryRows.map((item) => ({
      ...item,
      unitsSold: unitsMap.get(item.currency) ?? 0,
    })).sort((a, b) => a.currency.localeCompare(b.currency));

    return NextResponse.json({
      period,
      anchorDate,
      rangeStart: range.start,
      rangeEnd: shiftDate(range.end, -1),
      timezone: shop.timezone,
      defaultCurrency: shop.defaultCurrency,
      currencyTotals,
      series,
      topItems,
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
