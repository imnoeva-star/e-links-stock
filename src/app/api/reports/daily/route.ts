import { and, eq, gte, lt, sql } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  brands,
  categories,
  dailyReports,
  deviceModels,
  notificationOutbox,
  saleLines,
  sales,
  shopSettings,
  shops,
  stockItems,
  stockMovements,
} from "@/lib/db/schema";
import { drainTelegramOutbox } from "@/lib/telegram";

export const runtime = "nodejs";

function localDateKey(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function localDayStart(dateKey: string, timezone: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  let guess = target;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
    const actual = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
    guess += target - actual;
  }
  return new Date(guess);
}

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Rapports réservés à l'Admin." }, { status: 403 });
    const [report] = await db.select().from(dailyReports)
      .where(eq(dailyReports.shopId, session.shopId))
      .orderBy(sql`${dailyReports.reportDate} desc`)
      .limit(1);
    return NextResponse.json({ report: report ?? null });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const providedSecret = request.headers.get("x-e-links-cron") ?? "";
    const isCron = Boolean(cronSecret) &&
      Buffer.byteLength(cronSecret!) === Buffer.byteLength(providedSecret) &&
      timingSafeEqual(Buffer.from(cronSecret!), Buffer.from(providedSecret));
    let shopId: string;
    if (isCron) {
      const body = await readJson(request) as { shopId?: unknown };
      if (typeof body.shopId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.shopId)) {
        return NextResponse.json({ error: "Boutique de rapport invalide." }, { status: 422 });
      }
      shopId = body.shopId;
    } else {
      assertSameOrigin(request);
      const session = await getSession();
      if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
      if (session.role !== "admin") return NextResponse.json({ error: "Rapport réservé à l'Admin." }, { status: 403 });
      shopId = session.shopId;
    }

    const [shop] = await db.select({
      currency: shops.currency,
      timezone: shops.timezone,
    }).from(shops).where(and(eq(shops.id, shopId), eq(shops.active, true))).limit(1);
    if (!shop) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });

    const reportDate = localDateKey(new Date(), shop.timezone);
    const start = localDayStart(reportDate, shop.timezone);
    const now = new Date();
    const [salesSummary] = await db.select({
      count: sql<number>`count(distinct ${sales.id})::int`,
      total: sql<string>`coalesce(sum(${sales.totalAmount}), 0)::text`,
    }).from(sales).where(and(
      eq(sales.shopId, shopId),
      gte(sales.createdAt, start),
      lt(sales.createdAt, now),
    ));

    const [salesDetail, movements, currentStock] = await Promise.all([
      db.select({
        category: saleLines.categoryName,
        brand: saleLines.brandName,
        model: saleLines.modelName,
        quantity: sql<number>`sum(${saleLines.quantity})::int`,
        amount: sql<string>`coalesce(sum(${saleLines.lineTotal}), 0)::text`,
      }).from(saleLines)
        .innerJoin(sales, and(eq(sales.shopId, saleLines.shopId), eq(sales.id, saleLines.saleId)))
        .where(and(eq(sales.shopId, shopId), gte(sales.createdAt, start), lt(sales.createdAt, now)))
        .groupBy(saleLines.categoryName, saleLines.brandName, saleLines.modelName),
      db.select({
        stockItemId: stockMovements.stockItemId,
        added: sql<number>`coalesce(sum(case when ${stockMovements.quantityDelta} > 0 then ${stockMovements.quantityDelta} else 0 end), 0)::int`,
        delta: sql<number>`coalesce(sum(${stockMovements.quantityDelta}), 0)::int`,
      }).from(stockMovements).where(and(
        eq(stockMovements.shopId, shopId),
        gte(stockMovements.createdAt, start),
        lt(stockMovements.createdAt, now),
      )).groupBy(stockMovements.stockItemId),
      db.select({
        id: stockItems.id,
        quantity: stockItems.quantity,
        threshold: stockItems.lowStockThreshold,
        category: categories.name,
        brand: brands.name,
        model: deviceModels.name,
      }).from(stockItems)
        .innerJoin(categories, and(eq(categories.shopId, shopId), eq(categories.id, stockItems.categoryId)))
        .innerJoin(deviceModels, and(eq(deviceModels.shopId, shopId), eq(deviceModels.id, stockItems.modelId)))
        .innerJoin(brands, and(eq(brands.shopId, shopId), eq(brands.id, deviceModels.brandId)))
        .where(and(
          eq(stockItems.shopId, shopId),
          eq(stockItems.active, true),
          eq(categories.active, true),
          eq(deviceModels.active, true),
          eq(brands.active, true),
        )),
    ]);

    const movementMap = new Map(movements.map((item) => [item.stockItemId, item]));
    const stockState = currentStock.map((item) => {
      const movement = movementMap.get(item.id);
      return {
        ...item,
        startOfDay: item.quantity - (movement?.delta ?? 0),
        addedToday: movement?.added ?? 0,
      };
    });
    const urgentItems = stockState.filter((item) => item.quantity === 0 || item.quantity <= item.threshold);
    const payload = {
      reportDate,
      currency: shop.currency,
      generatedAt: now.toISOString(),
      salesCount: salesSummary?.count ?? 0,
      salesTotal: salesSummary?.total ?? "0",
      salesDetail,
      stock: stockState,
      urgentItems,
    };

    const reportDedupeKey = `report:${reportDate}`;
    await db.transaction(async (tx) => {
      await tx.insert(dailyReports).values({
        shopId,
        reportDate,
        payload,
        sentAt: null,
        scheduledAt: isCron ? now : null,
      }).onConflictDoUpdate({
        target: [dailyReports.shopId, dailyReports.reportDate],
        set: { payload, sentAt: null, createdAt: new Date(), ...(isCron ? { scheduledAt: now } : {}) },
      });
      await tx.insert(notificationOutbox).values({
        shopId,
        dedupeKey: reportDedupeKey,
        kind: "daily_report",
        payload: { message: formatReport(payload) },
      }).onConflictDoNothing();
    });

    let deliveryProcessingFailed = false;
    try {
      await drainTelegramOutbox(shopId, 10);
    } catch (error) {
      deliveryProcessingFailed = true;
      console.error("[telegram] could not process daily report notification", {
        shopId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    const [notification] = await db.select({
      status: notificationOutbox.status,
      lastError: notificationOutbox.lastError,
    })
      .from(notificationOutbox)
      .where(and(
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.dedupeKey, reportDedupeKey),
      )).limit(1);
    if (notification?.status === "sent") {
      await db.update(dailyReports).set({ sentAt: new Date() })
        .where(and(eq(dailyReports.shopId, shopId), eq(dailyReports.reportDate, reportDate)));
    }

    const [telegramSettings] = await db.select({ chatId: shopSettings.telegramChatId })
      .from(shopSettings).where(eq(shopSettings.shopId, shopId)).limit(1);
    return NextResponse.json({
      report: payload,
      telegramDelivery: {
        status: notification?.status ?? "pending",
        lastError: notification?.lastError
          ?? (deliveryProcessingFailed ? "Traitement impossible; consultez les journaux serveur." : null),
        botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        destinationConfigured: Boolean(telegramSettings?.chatId),
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

function formatReport(report: {
  reportDate: string;
  currency: string;
  salesCount: number;
  salesTotal: string;
  salesDetail: Array<{ category: string; brand: string; model: string; quantity: number; amount: string }>;
  stock: Array<{ category: string; brand: string; model: string; quantity: number; threshold: number; startOfDay: number; addedToday: number }>;
  urgentItems: Array<{ category: string; brand: string; model: string; quantity: number; threshold: number }>;
}) {
  const details = report.salesDetail.length
    ? report.salesDetail.map((line) => `• ${line.brand} ${line.model} — ${line.category}: ${line.quantity} (${line.amount} ${report.currency})`).join("\n")
    : "Aucune vente.";
  const urgent = report.urgentItems.length
    ? report.urgentItems.map((item) => `• ${item.brand} ${item.model} — ${item.category}: ${item.quantity} restant(s), seuil ${item.threshold}`).join("\n")
    : "Aucun article sous le seuil.";
  const stock = report.stock.length
    ? report.stock.map((item) => `• ${item.brand} ${item.model} — ${item.category}: départ ${item.startOfDay}, ajout +${item.addedToday}, restant ${item.quantity}`).join("\n")
    : "Aucune fiche active.";
  const message = [
    `📊 Rapport E-Links — ${report.reportDate}`,
    `Ventes : ${report.salesCount} | Total : ${report.salesTotal} ${report.currency}`,
    "",
    "Détail des ventes :",
    details,
    "",
    "Stock (départ · ajout · restant) :",
    stock,
    "",
    "Stocks faibles / épuisés :",
    urgent,
  ].join("\n");
  const characters = Array.from(message);
  return characters.length <= 3900
    ? message
    : `${characters.slice(0, 3850).join("")}\n\n… Rapport raccourci. Consultez le détail dans E-Links.`;
}
