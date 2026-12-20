import { and, count, desc, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { salesAlerts } from "@/lib/db/schema";
import { salesAlertReadSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });

    const unreadFilter = and(eq(salesAlerts.shopId, session.shopId), isNull(salesAlerts.readAt));
    const [unreadResult] = await db.select({ value: count() }).from(salesAlerts).where(unreadFilter);
    if (new URL(request.url).searchParams.get("summary") === "1") {
      return NextResponse.json({ unreadCount: unreadResult.value });
    }

    const alerts = await db.select({
      id: salesAlerts.id,
      saleId: salesAlerts.saleId,
      sellerName: salesAlerts.sellerName,
      categoryName: salesAlerts.categoryName,
      brandName: salesAlerts.brandName,
      modelName: salesAlerts.modelName,
      quantity: salesAlerts.quantity,
      amount: salesAlerts.amount,
      currency: salesAlerts.currency,
      stockRemaining: salesAlerts.stockRemaining,
      readAt: salesAlerts.readAt,
      createdAt: salesAlerts.createdAt,
    }).from(salesAlerts)
      .where(eq(salesAlerts.shopId, session.shopId))
      .orderBy(desc(salesAlerts.createdAt))
      .limit(500);
    return NextResponse.json({ alerts, unreadCount: unreadResult.value });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });

    const parsed = salesAlertReadSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Demande de lecture invalide.", details: parsed.error.flatten() }, { status: 422 });
    }

    const readAt = new Date();
    const updated = await db.update(salesAlerts).set({ readAt })
      .where(and(
        eq(salesAlerts.shopId, session.shopId),
        isNull(salesAlerts.readAt),
        ...(parsed.data.alertId ? [eq(salesAlerts.id, parsed.data.alertId)] : []),
      ))
      .returning({ id: salesAlerts.id });
    const [unreadResult] = await db.select({ value: count() }).from(salesAlerts)
      .where(and(eq(salesAlerts.shopId, session.shopId), isNull(salesAlerts.readAt)));
    return NextResponse.json({
      markedRead: updated.length,
      unreadCount: unreadResult.value,
      readAt: updated.length ? readAt.toISOString() : null,
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
