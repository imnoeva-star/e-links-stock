import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { notificationOutbox, shopSettings, shops } from "@/lib/db/schema";
import { drainTelegramOutbox, getTelegramBot, TelegramApiError } from "@/lib/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Configuration réservée à l'Admin." }, { status: 403 });

    const [destination] = await db.select({
      name: shops.name,
      chatId: shopSettings.telegramChatId,
    }).from(shops)
      .innerJoin(shopSettings, eq(shopSettings.shopId, shops.id))
      .where(and(eq(shops.id, session.shopId), eq(shops.active, true)))
      .limit(1);
    if (!destination) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });
    if (!destination.chatId) {
      return NextResponse.json({ error: "Aucun Chat ID Telegram n'est enregistré pour cette boutique." }, { status: 422 });
    }

    const bot = await getTelegramBot();
    const dedupeKey = `telegram-test:${randomUUID()}`;
    await db.insert(notificationOutbox).values({
      shopId: session.shopId,
      dedupeKey,
      kind: "telegram_test",
      payload: { message: [
      "🧪 Test Telegram — E-Links Gestion de stock",
      `La connexion de la boutique « ${destination.name} » fonctionne.`,
      "Aucune vente ni donnée de stock n'a été modifiée.",
      ].join("\n") },
    });
    await drainTelegramOutbox(session.shopId, 1, dedupeKey);
    const [delivery] = await db.select({
      status: notificationOutbox.status,
      lastError: notificationOutbox.lastError,
      sentAt: notificationOutbox.sentAt,
    }).from(notificationOutbox)
      .where(and(
        eq(notificationOutbox.shopId, session.shopId),
        eq(notificationOutbox.dedupeKey, dedupeKey),
      )).limit(1);
    if (delivery?.status !== "sent") {
      return NextResponse.json({
        error: delivery?.lastError ?? "Le message est en attente d’envoi.",
        delivery,
      }, { status: 502 });
    }
    console.info("[telegram] test message sent", { shopId: session.shopId, botUsername: bot.username ?? "unknown" });
    return NextResponse.json({ ok: true, botUsername: bot.username ?? null, delivery });
  } catch (error) {
    if (error instanceof TelegramApiError) {
      console.error("[telegram] test message failed", { error: error.message });
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return handleApiError(error, request);
  }
}
