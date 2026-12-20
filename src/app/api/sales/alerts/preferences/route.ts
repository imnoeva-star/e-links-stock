import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { notificationOutbox, shopSettings } from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { salesAlertPreferencesSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Configuration réservée à l’Admin." }, { status: 403 });

    const parsed = salesAlertPreferencesSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Préférences d’alerte invalides.", details: parsed.error.flatten() }, { status: 422 });
    }

    const preferences = parsed.data;
    const [updated] = await db.transaction(async (tx) => {
      const result = await tx.update(shopSettings).set({
        ...preferences,
        updatedAt: new Date(),
      }).where(eq(shopSettings.shopId, session.shopId)).returning({
        telegramSalesAlertsEnabled: shopSettings.telegramSalesAlertsEnabled,
        appPushAlertsEnabled: shopSettings.appPushAlertsEnabled,
      });

      if (!preferences.telegramSalesAlertsEnabled) {
        await tx.delete(notificationOutbox).where(and(
          eq(notificationOutbox.shopId, session.shopId),
          eq(notificationOutbox.kind, "sale"),
          inArray(notificationOutbox.status, ["pending", "sending", "failed"]),
        ));
      }

      return result;
    });

    if (!updated) return NextResponse.json({ error: "Paramètres de la boutique introuvables." }, { status: 404 });
    await recordPlatformActivity(session.shopId, "adminActions");
    return NextResponse.json(updated);
  } catch (error) {
    return handleApiError(error, request);
  }
}
