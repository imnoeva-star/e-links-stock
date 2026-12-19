import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  dailyReports,
  notificationOutbox,
  salesAlerts,
  saleLines,
  sales,
  shopMemberships,
  stockMovements,
  users,
} from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { historyResetSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") {
      return NextResponse.json({ error: "Réinitialisation réservée à l’Admin." }, { status: 403 });
    }

    const parsed = historyResetSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Saisissez le mot de passe de votre compte Admin." }, { status: 422 });
    }
    const [account] = await db.select({ passwordHash: users.passwordHash })
      .from(users)
      .innerJoin(shopMemberships, and(
        eq(shopMemberships.userId, users.id),
        eq(shopMemberships.shopId, session.shopId),
        eq(shopMemberships.role, "admin"),
        eq(shopMemberships.active, true),
      ))
      .where(and(eq(users.id, session.userId), eq(users.active, true)))
      .limit(1);
    if (!account || !(await verifyPassword(parsed.data.password, account.passwordHash))) {
      return NextResponse.json({ error: "Mot de passe incorrect. Aucune donnée n’a été modifiée." }, { status: 401 });
    }

    await db.transaction(async (tx) => {
      await tx.delete(stockMovements).where(eq(stockMovements.shopId, session.shopId));
      await tx.delete(salesAlerts).where(eq(salesAlerts.shopId, session.shopId));
      await tx.delete(saleLines).where(eq(saleLines.shopId, session.shopId));
      await tx.delete(sales).where(eq(sales.shopId, session.shopId));
      await tx.delete(dailyReports).where(eq(dailyReports.shopId, session.shopId));
      await tx.delete(notificationOutbox).where(eq(notificationOutbox.shopId, session.shopId));
    });

    try {
      await recordPlatformActivity(session.shopId, "adminActions");
    } catch (error) {
      console.error("[settings] could not record history reset activity", {
        shopId: session.shopId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
