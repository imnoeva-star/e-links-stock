import { and, eq, gte, lte, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  brands,
  categories,
  deviceModels,
  notificationOutbox,
  salesAlerts,
  saleLines,
  sales,
  shopSettings,
  stockItems,
  stockMovements,
  users,
} from "@/lib/db/schema";
import { saleSchema } from "@/lib/validation";
import { drainTelegramOutbox, formatSaleAlert } from "@/lib/telegram";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { sendSalePushNotification, type SalePushResult } from "@/lib/web-push";
import { formatDeviceName, normalizeDeviceModelName } from "@/lib/device-model";

export const runtime = "nodejs";

async function drainSaleNotifications(shopId: string, saleId: string) {
  const dedupeKey = `sale:${saleId}`;
  try {
    const [notification] = await db.select({ id: notificationOutbox.id })
      .from(notificationOutbox)
      .where(and(
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.dedupeKey, dedupeKey),
      )).limit(1);
    if (!notification) return;
    await drainTelegramOutbox(shopId, 1, dedupeKey);
  } catch (error) {
    console.error("[sales] could not deliver sale notification", {
      shopId,
      saleId,
      dedupeKey,
      error: error instanceof Error ? error.message : "Erreur inconnue.",
    });
  }
}

function isValidDateParameter(value: string | null) {
  if (value === null) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() > 0 &&
    date.toISOString().slice(0, 10) === value;
}

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    const url = new URL(request.url);
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    if (!isValidDateParameter(from) || !isValidDateParameter(to)) {
      return NextResponse.json({ error: "Période de recherche invalide." }, { status: 422 });
    }
    const start = from === null ? new Date(Date.now() - 7 * 86400000) : new Date(`${from}T00:00:00.000Z`);
    const end = to === null ? new Date() : new Date(`${to}T23:59:59.999Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return NextResponse.json({ error: "Période de recherche invalide." }, { status: 422 });
    }
    const filters = [
      eq(sales.shopId, session.shopId),
      gte(sales.createdAt, start),
      lte(sales.createdAt, end),
    ];
    if (session.role === "vendor") filters.push(eq(sales.sellerId, session.userId));

    const rows = await db.select({
      id: sales.id,
      createdAt: sales.createdAt,
      totalAmount: sales.totalAmount,
      currency: sales.currency,
      sellerName: users.fullName,
      lines: sql`json_agg(json_build_object(
        'category', ${saleLines.categoryName},
        'brand', ${saleLines.brandName},
        'model', ${saleLines.modelName},
        'quantity', ${saleLines.quantity},
        'unitPrice', ${saleLines.unitPrice},
        'lineTotal', ${saleLines.lineTotal},
        'currency', ${saleLines.currency}
      ))`,
    }).from(sales)
      .innerJoin(saleLines, and(eq(saleLines.shopId, sales.shopId), eq(saleLines.saleId, sales.id)))
      .innerJoin(users, eq(users.id, sales.sellerId))
      .where(and(...filters))
      .groupBy(sales.id, users.fullName)
      .orderBy(sql`${sales.createdAt} desc`)
      .limit(250);
    return NextResponse.json({ sales: rows });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });

    const parsed = saleSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Données de vente invalides.", details: parsed.error.flatten() }, { status: 422 });
    const { idempotencyKey, stockItemId, quantity } = parsed.data;

    const [existing] = await db.select({ id: sales.id }).from(sales)
      .where(and(eq(sales.shopId, session.shopId), eq(sales.idempotencyKey, idempotencyKey))).limit(1);
    if (existing) {
      await drainSaleNotifications(session.shopId, existing.id);
      const [alert] = await db.select({ id: salesAlerts.id }).from(salesAlerts)
        .where(and(eq(salesAlerts.shopId, session.shopId), eq(salesAlerts.saleId, existing.id))).limit(1);
      return NextResponse.json({ saleId: existing.id, alertId: alert?.id ?? null, duplicate: true });
    }

    const saleData = await db.transaction(async (tx) => {
      const [item] = await tx.select({
        id: stockItems.id,
        quantity: stockItems.quantity,
        unitPrice: stockItems.unitPrice,
        currency: stockItems.currency,
        threshold: stockItems.lowStockThreshold,
        categoryId: categories.id,
        categoryName: categories.name,
        modelName: deviceModels.name,
        brandName: brands.name,
      }).from(stockItems)
        .innerJoin(categories, and(eq(categories.shopId, session.shopId), eq(categories.id, stockItems.categoryId)))
        .innerJoin(deviceModels, and(eq(deviceModels.shopId, session.shopId), eq(deviceModels.id, stockItems.modelId)))
        .innerJoin(brands, and(eq(brands.shopId, session.shopId), eq(brands.id, deviceModels.brandId)))
        .where(and(
          eq(stockItems.id, stockItemId),
          eq(stockItems.shopId, session.shopId),
          eq(stockItems.active, true),
          eq(categories.active, true),
          eq(deviceModels.active, true),
          eq(brands.active, true),
        ))
        .for("update")
        .limit(1);
      if (!item) throw new Error("Article introuvable ou inactif dans cette boutique.");
      if (item.unitPrice === null) throw new Error("Prix unitaire manquant : attribuez un prix avant d’enregistrer la vente.");
      if (item.quantity < quantity) throw new Error(`Stock insuffisant : ${item.quantity} disponible(s).`);

      const [updatedStock] = await tx.update(stockItems).set({
        quantity: sql`${stockItems.quantity} - ${quantity}`,
        updatedAt: new Date(),
      }).where(and(
        eq(stockItems.id, stockItemId),
        eq(stockItems.shopId, session.shopId),
        gte(stockItems.quantity, quantity),
      )).returning({ quantity: stockItems.quantity });
      if (!updatedStock) throw new Error("Stock insuffisant : la quantité a changé, actualisez la page.");

      const lineCents = Math.round(Number(item.unitPrice) * 100) * quantity;
      const lineTotal = (lineCents / 100).toFixed(2);
      const modelName = normalizeDeviceModelName(item.brandName, item.modelName) || item.modelName;
      const [sale] = await tx.insert(sales).values({
        shopId: session.shopId,
        sellerId: session.userId,
        idempotencyKey,
        totalAmount: lineTotal,
        currency: item.currency,
      }).returning({ id: sales.id, createdAt: sales.createdAt });
      const [line] = await tx.insert(saleLines).values({
        shopId: session.shopId,
        saleId: sale.id,
        stockItemId,
        categoryName: item.categoryName,
        brandName: item.brandName,
        modelName,
        quantity,
        unitPrice: item.unitPrice,
        lineTotal,
        currency: item.currency,
      }).returning({ id: saleLines.id });
      const [alert] = await tx.insert(salesAlerts).values({
        shopId: session.shopId,
        saleId: sale.id,
        saleLineId: line.id,
        sellerName: session.fullName,
        categoryName: item.categoryName,
        brandName: item.brandName,
        modelName,
        quantity,
        amount: lineTotal,
        currency: item.currency,
        stockRemaining: updatedStock.quantity,
        createdAt: sale.createdAt,
      }).returning({ id: salesAlerts.id });
      await tx.insert(stockMovements).values({
        shopId: session.shopId,
        stockItemId,
        saleLineId: line.id,
        type: "sale",
        quantityDelta: -quantity,
        quantityAfter: updatedStock.quantity,
        createdBy: session.userId,
        categoryName: item.categoryName,
        brandName: item.brandName,
        modelName,
      });
      const [alertPreferences] = await tx.select({
        telegramSalesAlertsEnabled: shopSettings.telegramSalesAlertsEnabled,
      }).from(shopSettings).where(eq(shopSettings.shopId, session.shopId)).limit(1);
      if (alertPreferences?.telegramSalesAlertsEnabled !== false) {
        await tx.insert(notificationOutbox).values({
          shopId: session.shopId,
          dedupeKey: `sale:${sale.id}`,
          kind: "sale",
          payload: {
            message: formatSaleAlert({
              model: formatDeviceName(item.brandName, modelName),
              category: item.categoryName,
              quantity,
              amount: lineTotal,
              stockRemaining: updatedStock.quantity,
              threshold: item.threshold,
              currency: item.currency,
            }),
          },
        });
      }
      return {
        id: sale.id,
        amount: lineTotal,
        model: formatDeviceName(item.brandName, modelName),
        category: item.categoryName,
        quantity,
        currency: item.currency,
        alertId: alert.id,
        remaining: updatedStock.quantity,
        threshold: item.threshold,
      };
    });

    await drainSaleNotifications(session.shopId, saleData.id);
    let pushDelivery: SalePushResult = { status: "not_configured", sent: 0, failed: 0 };
    try {
      pushDelivery = await sendSalePushNotification({
        shopId: session.shopId,
        alertId: saleData.alertId,
        model: saleData.model,
        category: saleData.category,
        quantity: saleData.quantity,
        amount: saleData.amount,
        currency: saleData.currency,
      });
    } catch (error) {
      pushDelivery = { status: "failed", sent: 0, failed: 1 };
      console.error("[sales] could not send Web Push notification", {
        shopId: session.shopId,
        saleId: saleData.id,
        alertId: saleData.alertId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    try {
      await recordPlatformActivity(session.shopId, "sales");
    } catch (error) {
      console.error("[sales] could not record platform activity", {
        shopId: session.shopId,
        saleId: saleData.id,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    return NextResponse.json({
      saleId: saleData.id,
      alertId: saleData.alertId,
      stockRemaining: saleData.remaining,
      pushDelivery,
    }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && (
      error.message.startsWith("Stock insuffisant") ||
      error.message.startsWith("Article introuvable") ||
      error.message.startsWith("Prix unitaire manquant")
    )) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "Cette vente a déjà été enregistrée." }, { status: 409 });
    }
    return handleApiError(error, request);
  }
}
