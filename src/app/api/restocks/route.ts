import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  brands,
  categories,
  deviceModels,
  stockItems,
  stockMovements,
} from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { restockSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Réapprovisionnement réservé à l'Admin." }, { status: 403 });

    const parsed = restockSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Données de réapprovisionnement invalides." }, { status: 422 });
    const { stockItemId, quantity, note } = parsed.data;

    const result = await db.transaction(async (tx) => {
      const [item] = await tx.select({
        id: stockItems.id,
        quantity: stockItems.quantity,
        unitPrice: stockItems.unitPrice,
        currency: stockItems.currency,
        threshold: stockItems.lowStockThreshold,
        category: categories.name,
        brand: brands.name,
        model: deviceModels.name,
      }).from(stockItems)
        .innerJoin(categories, and(
          eq(categories.shopId, session.shopId),
          eq(categories.id, stockItems.categoryId),
          eq(categories.active, true),
        ))
        .innerJoin(deviceModels, and(
          eq(deviceModels.shopId, session.shopId),
          eq(deviceModels.id, stockItems.modelId),
          eq(deviceModels.active, true),
        ))
        .innerJoin(brands, and(
          eq(brands.shopId, session.shopId),
          eq(brands.id, deviceModels.brandId),
          eq(brands.active, true),
        ))
        .where(and(
          eq(stockItems.id, stockItemId),
          eq(stockItems.shopId, session.shopId),
          eq(stockItems.active, true),
        ))
        .for("update")
        .limit(1);
      if (!item) return { status: "missing" as const };
      if (item.unitPrice === null) return { status: "price_missing" as const };

      const [updated] = await tx.update(stockItems).set({
        quantity: sql`${stockItems.quantity} + ${quantity}`,
        updatedAt: new Date(),
      }).where(and(
        eq(stockItems.id, stockItemId),
        eq(stockItems.shopId, session.shopId),
        eq(stockItems.active, true),
      )).returning({ id: stockItems.id, quantity: stockItems.quantity });
      if (!updated) return { status: "missing" as const };

      await tx.insert(stockMovements).values({
        shopId: session.shopId,
        stockItemId,
        type: "restock",
        quantityDelta: quantity,
        quantityAfter: updated.quantity,
        createdBy: session.userId,
        note: note || null,
        categoryName: item.category,
        brandName: item.brand,
        modelName: item.model,
      });
      return { status: "ok" as const, stockItemId: updated.id, quantity: updated.quantity };
    });

    if (result.status === "missing") return NextResponse.json({ error: "Article introuvable ou inactif dans cette boutique." }, { status: 404 });
    if (result.status === "price_missing") {
      return NextResponse.json({ error: "Attribuez un prix unitaire à cet article avant de le réapprovisionner." }, { status: 409 });
    }
    try {
      await recordPlatformActivity(session.shopId, "restocks");
    } catch (error) {
      console.error("[restocks] could not record platform activity", {
        shopId: session.shopId,
        stockItemId: result.stockItemId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    return NextResponse.json({ stockItemId: result.stockItemId, quantity: result.quantity });
  } catch (error) {
    return handleApiError(error, request);
  }
}
