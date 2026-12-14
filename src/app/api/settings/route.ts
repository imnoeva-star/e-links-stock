import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { notificationOutbox, shopSettings, shops } from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { drainTelegramOutbox } from "@/lib/telegram";
import { settingsSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    const [shop] = await db.select({
      name: shops.name,
      currency: shops.currency,
      timezone: shops.timezone,
      pricesEnabled: shopSettings.pricesEnabled,
      telegramChatId: shopSettings.telegramChatId,
      reportTime: shopSettings.reportTime,
    }).from(shops)
      .innerJoin(shopSettings, eq(shopSettings.shopId, shops.id))
      .where(eq(shops.id, session.shopId))
      .limit(1);
    if (session.role !== "admin") {
      return NextResponse.json({
        settings: shop ? { ...shop, telegramChatId: null, reportTime: "20:00" } : null,
        telegramDelivery: null,
        telegramConfiguration: null,
      });
    }
    const [delivery] = await db.select({
      kind: notificationOutbox.kind,
      status: notificationOutbox.status,
      lastError: notificationOutbox.lastError,
      createdAt: notificationOutbox.createdAt,
      sentAt: notificationOutbox.sentAt,
    }).from(notificationOutbox)
      .where(eq(notificationOutbox.shopId, session.shopId))
      .orderBy(desc(notificationOutbox.createdAt))
      .limit(1);
    return NextResponse.json({
      settings: shop,
      telegramDelivery: delivery ?? null,
      telegramConfiguration: {
        botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        destinationConfigured: Boolean(shop?.telegramChatId),
      },
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Configuration réservée à l'Admin." }, { status: 403 });

    const parsed = settingsSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Paramètres invalides.", details: parsed.error.flatten() }, { status: 422 });
    const input = parsed.data;
    try {
      new Intl.DateTimeFormat("fr-FR", { timeZone: input.timezone });
    } catch {
      return NextResponse.json({ error: "Fuseau horaire inconnu." }, { status: 422 });
    }

    await db.transaction(async (tx) => {
      await tx.update(shops).set({
        currency: input.currency,
        timezone: input.timezone,
      }).where(eq(shops.id, session.shopId));
      await tx.update(shopSettings).set({
        pricesEnabled: input.pricesEnabled,
        telegramChatId: input.telegramChatId || null,
        reportTime: input.reportTime,
        updatedAt: new Date(),
      }).where(eq(shopSettings.shopId, session.shopId));
      await tx.update(notificationOutbox).set({
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date(),
        lastError: null,
      }).where(and(
        eq(notificationOutbox.shopId, session.shopId),
        eq(notificationOutbox.status, "failed"),
      ));
    });
    try {
      await drainTelegramOutbox(session.shopId, 5);
    } catch (error) {
      console.error("[telegram] outbox drain after settings update failed", {
        shopId: session.shopId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    await recordPlatformActivity(session.shopId, "adminActions");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
