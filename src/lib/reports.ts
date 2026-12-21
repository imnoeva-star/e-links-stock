import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  brands,
  categories,
  deviceModels,
  saleLines,
  sales,
  shopSettings,
  shops,
  stockItems,
  stockMovements,
} from "@/lib/db/schema";
import { localDateKey, localDayStart } from "@/lib/time";

type CurrencyTotal = { currency: string; salesCount: number; salesTotal: string };
type SalesDetail = {
  category: string;
  brand: string;
  model: string;
  currency: string;
  quantity: number;
  amount: string;
};
type StockReportItem = {
  id: string;
  quantity: number;
  threshold: number;
  category: string;
  brand: string;
  model: string;
  startOfDay: number;
  addedToday: number;
};
type StockActivity = {
  type: "opening" | "restock" | "adjustment";
  category: string | null;
  brand: string | null;
  model: string | null;
  quantityDelta: number;
  eventCount: number;
};

export type DailyShopReportPayload = {
  reportDate: string;
  currency: string;
  generatedAt: string;
  salesCount: number;
  salesTotal: string;
  currencyTotals: CurrencyTotal[];
  salesDetail: SalesDetail[];
  stockActivities: StockActivity[];
  stock: StockReportItem[];
  urgentItems: Array<Pick<StockReportItem, "category" | "brand" | "model" | "quantity" | "threshold">>;
};

export async function buildDailyShopReport(shopId: string, now = new Date()) {
  const [shop] = await db.select({
    currency: shops.currency,
    timezone: shops.timezone,
    telegramChatId: shopSettings.telegramChatId,
  }).from(shops)
    .innerJoin(shopSettings, eq(shopSettings.shopId, shops.id))
    .where(and(eq(shops.id, shopId), eq(shops.active, true)))
    .limit(1);
  if (!shop) return null;

  const reportDate = localDateKey(now, shop.timezone);
  const start = localDayStart(reportDate, shop.timezone);
  const salesSummary = await db.select({
    currency: sales.currency,
    salesCount: sql<number>`count(${sales.id})::int`,
    salesTotal: sql<string>`coalesce(sum(${sales.totalAmount}), 0)::text`,
  }).from(sales).where(and(
    eq(sales.shopId, shopId),
    gte(sales.createdAt, start),
    lt(sales.createdAt, now),
  )).groupBy(sales.currency);

  const [salesDetail, movements, stockActivities, currentStock] = await Promise.all([
    db.select({
      category: saleLines.categoryName,
      brand: saleLines.brandName,
      model: saleLines.modelName,
      currency: saleLines.currency,
      quantity: sql<number>`sum(${saleLines.quantity})::int`,
      amount: sql<string>`coalesce(sum(${saleLines.lineTotal}), 0)::text`,
    }).from(saleLines)
      .innerJoin(sales, and(eq(sales.shopId, saleLines.shopId), eq(sales.id, saleLines.saleId)))
      .where(and(eq(sales.shopId, shopId), gte(sales.createdAt, start), lt(sales.createdAt, now)))
      .groupBy(saleLines.categoryName, saleLines.brandName, saleLines.modelName, saleLines.currency),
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
      type: stockMovements.type,
      category: sql<string | null>`coalesce(${stockMovements.categoryName}, ${categories.name})`,
      brand: sql<string | null>`coalesce(${stockMovements.brandName}, ${brands.name})`,
      model: sql<string | null>`coalesce(${stockMovements.modelName}, ${deviceModels.name})`,
      quantityDelta: sql<number>`coalesce(sum(${stockMovements.quantityDelta}), 0)::int`,
      eventCount: sql<number>`count(*)::int`,
    }).from(stockMovements)
      .leftJoin(stockItems, and(
        eq(stockItems.shopId, stockMovements.shopId),
        eq(stockItems.id, stockMovements.stockItemId),
      ))
      .leftJoin(categories, and(
        eq(categories.shopId, stockItems.shopId),
        eq(categories.id, stockItems.categoryId),
      ))
      .leftJoin(deviceModels, and(
        eq(deviceModels.shopId, stockItems.shopId),
        eq(deviceModels.id, stockItems.modelId),
      ))
      .leftJoin(brands, and(
        eq(brands.shopId, deviceModels.shopId),
        eq(brands.id, deviceModels.brandId),
      ))
      .where(and(
        eq(stockMovements.shopId, shopId),
        gte(stockMovements.createdAt, start),
        lt(stockMovements.createdAt, now),
        sql`${stockMovements.type} <> 'sale'`,
      ))
      .groupBy(
        stockMovements.type,
        sql`coalesce(${stockMovements.categoryName}, ${categories.name})`,
        sql`coalesce(${stockMovements.brandName}, ${brands.name})`,
        sql`coalesce(${stockMovements.modelName}, ${deviceModels.name})`,
      ),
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
  const stock = currentStock.map((item) => {
    const movement = movementMap.get(item.id);
    return {
      ...item,
      startOfDay: item.quantity - (movement?.delta ?? 0),
      addedToday: movement?.added ?? 0,
    };
  });
  const urgentItems = stock.filter((item) => item.quantity === 0 || item.quantity <= item.threshold)
    .map(({ category, brand, model, quantity, threshold }) => ({ category, brand, model, quantity, threshold }));
  const currencyTotals = salesSummary.map((item) => ({
    currency: item.currency,
    salesCount: item.salesCount,
    salesTotal: item.salesTotal,
  }));
  const payload: DailyShopReportPayload = {
    reportDate,
    currency: shop.currency,
    generatedAt: now.toISOString(),
    salesCount: currencyTotals.reduce((sum, item) => sum + item.salesCount, 0),
    salesTotal: currencyTotals.length === 1 ? currencyTotals[0].salesTotal : "0",
    currencyTotals,
    salesDetail,
    stockActivities: stockActivities.filter((activity): activity is StockActivity =>
      activity.type === "opening" || activity.type === "restock" || activity.type === "adjustment"),
    stock,
    urgentItems,
  };
  return { shop, reportDate, payload };
}

export function formatDailyShopReport(report: DailyShopReportPayload) {
  const details = report.salesDetail.length
    ? report.salesDetail.map((line) => `• ${line.brand} ${line.model} — ${line.category}: ${line.quantity} (${line.amount} ${line.currency})`).join("\n")
    : "Aucune vente.";
  const totals = report.currencyTotals.length
    ? report.currencyTotals.map((item) => `${item.salesTotal} ${item.currency}`).join(" · ")
    : `${report.salesTotal} ${report.currency}`;
  const urgent = report.urgentItems.length
    ? report.urgentItems.map((item) => `• ${item.brand} ${item.model} — ${item.category}: ${item.quantity} restant(s), seuil ${item.threshold}`).join("\n")
    : "Aucun article sous le seuil.";
  const stock = report.stock.length
    ? report.stock.map((item) => `• ${item.brand} ${item.model} — ${item.category}: départ ${item.startOfDay}, ajout +${item.addedToday}, restant ${item.quantity}`).join("\n")
    : "Aucune fiche active.";
  const activities = report.stockActivities.length
    ? report.stockActivities.map((activity) => {
      const label = activity.type === "restock"
        ? "Réapprovisionnement"
        : activity.type === "opening" ? "Stock initial" : "Ajustement";
      const item = [activity.brand, activity.model].filter(Boolean).join(" ");
      const detail = item
        ? `${item}${activity.category ? ` — ${activity.category}` : ""}`
        : "Article supprimé ou non associé";
      const delta = activity.quantityDelta > 0 ? `+${activity.quantityDelta}` : String(activity.quantityDelta);
      return `• ${label} · ${detail} : ${delta} unité(s) (${activity.eventCount} opération(s))`;
    }).join("\n")
    : "Aucun mouvement hors ventes.";
  const lines = [
    `📊 Rapport E-Links — ${report.reportDate}`,
    `Ventes : ${report.salesCount} | Total : ${totals}`,
    "",
    "Détail des ventes :",
    details,
    "",
    "Autres mouvements de stock :",
    activities,
    "",
    "Stock (départ · ajout · restant) :",
    stock,
    "",
    "Stocks faibles / épuisés :",
    urgent,
  ];
  const reportLines = lines.flatMap((line) => line.split("\n"));
  const messages: string[] = [];
  let current = "";
  for (const line of reportLines) {
    const next = current ? `${current}\n${line}` : line;
    if (current && next.length > 3900) {
      messages.push(current);
      current = `📊 Rapport E-Links — ${report.reportDate} (suite)\n${line}`;
    } else {
      current = next;
    }
  }
  if (current) messages.push(current);
  return messages;
}

export { localDateKey, localDayStart };
