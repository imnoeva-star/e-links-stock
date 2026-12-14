import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { stockItems, stockMovements } from "@/lib/db/schema";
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

    const item = await db.transaction(async (tx) => {
      const [updated] = await tx.update(stockItems).set({
        quantity: sql`${stockItems.quantity} + ${quantity}`,
        updatedAt: new Date(),
      }).where(and(
        eq(stockItems.id, stockItemId),
        eq(stockItems.shopId, session.shopId),
        eq(stockItems.active, true),
      )).returning({ id: stockItems.id, quantity: stockItems.quantity });
      if (!updated) return null;

      await tx.insert(stockMovements).values({
        shopId: session.shopId,
        stockItemId,
        type: "restock",
        quantityDelta: quantity,
        quantityAfter: updated.quantity,
        createdBy: session.userId,
        note: note || null,
      });
      return updated;
    });

    if (!item) return NextResponse.json({ error: "Article introuvable ou inactif dans cette boutique." }, { status: 404 });
    await recordPlatformActivity(session.shopId, "restocks");
    return NextResponse.json({ stockItemId: item.id, quantity: item.quantity });
  } catch (error) {
    return handleApiError(error, request);
  }
}
