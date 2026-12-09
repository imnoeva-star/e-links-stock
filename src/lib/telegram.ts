import { and, eq, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dailyReports, notificationOutbox, shopSettings } from "@/lib/db/schema";

export type SaleAlert = {
  model: string;
  category: string;
  quantity: number;
  amount: string | null;
  stockRemaining: number;
  threshold: number;
  currency: string;
};

export function formatSaleAlert(alert: SaleAlert) {
  let stockSignal = "";
  if (alert.stockRemaining === 0) stockSignal = "\n🚨 ARTICLE ÉPUISÉ";
  else if (alert.stockRemaining <= alert.threshold) stockSignal = "\n⚠️ Seuil d'alerte atteint";
  const amountText = alert.amount === null ? "" : `\nMontant : ${alert.amount} ${alert.currency}`;
  const message = [
    "🧾 Nouvelle vente E-Links",
    `Modèle : ${alert.model}`,
    `Accessoire : ${alert.category}`,
    `Quantité vendue : ${alert.quantity}`,
    `Stock restant : ${alert.stockRemaining}`,
    `${amountText}${stockSignal}`,
  ].filter(Boolean).join("\n");

  return message;
}

export async function drainTelegramOutbox(shopId: string, limit = 10) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;

  const settings = await db.select({ chatId: shopSettings.telegramChatId })
    .from(shopSettings).where(eq(shopSettings.shopId, shopId)).limit(1);
  const chatId = settings[0]?.chatId;
  if (!chatId) return;

  await db.update(notificationOutbox).set({ status: "pending" })
    .where(and(
      eq(notificationOutbox.shopId, shopId),
      eq(notificationOutbox.status, "sending"),
      lte(notificationOutbox.nextAttemptAt, new Date(Date.now() - 15 * 60_000)),
    ));

  const pending = await db.select().from(notificationOutbox)
    .where(and(
      eq(notificationOutbox.shopId, shopId),
      eq(notificationOutbox.status, "pending"),
      lte(notificationOutbox.nextAttemptAt, new Date()),
    ))
    .orderBy(notificationOutbox.createdAt)
    .limit(limit);

  for (const message of pending) {
    const [claimed] = await db.update(notificationOutbox).set({ status: "sending" })
      .where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "pending"),
        lte(notificationOutbox.nextAttemptAt, new Date()),
      ))
      .returning({ id: notificationOutbox.id });
    if (!claimed) continue;

    try {
      const payload = message.payload as { message?: unknown };
      if (typeof payload.message !== "string") throw new Error("Contenu de notification invalide.");

      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: payload.message }),
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Telegram a répondu HTTP ${response.status}.`);

      await db.update(notificationOutbox).set({
        status: "sent",
        sentAt: new Date(),
        lastError: null,
      }).where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "sending"),
      ));
      if (message.kind === "daily_report") {
        const reportDate = message.dedupeKey.split(":")[1];
        if (reportDate) {
          await db.update(dailyReports).set({ sentAt: new Date() })
            .where(and(
              eq(dailyReports.shopId, shopId),
              eq(dailyReports.reportDate, reportDate),
            ));
        }
      }
    } catch (error) {
      const attempts = message.attempts + 1;
      const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 6));
      const errorText = error instanceof Error ? error.message.slice(0, 500) : "Erreur d'envoi inconnue.";
      console.error("Telegram notification delivery failed", { outboxId: message.id, error: errorText });
      await db.update(notificationOutbox).set({
        status: attempts >= 8 ? "failed" : "pending",
        attempts,
        nextAttemptAt: new Date(Date.now() + delayMinutes * 60_000),
        lastError: errorText,
      }).where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "sending"),
      ));
    }
  }
}
