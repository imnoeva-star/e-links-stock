import { and, eq, lte } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { dailyReports, notificationOutbox, shopSettings } from "@/lib/db/schema";

type TelegramMethod = "getMe" | "sendMessage" | "setWebhook";

type TelegramBot = {
  id: number;
  is_bot: boolean;
  username?: string;
};

function getSafeNetworkErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  if ("code" in error && typeof error.code === "string" && /^[A-Z0-9_]+$/.test(error.code)) {
    return error.code;
  }
  if ("cause" in error) return getSafeNetworkErrorCode(error.cause);
  return undefined;
}

export class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly statusCode = 502,
    readonly telegramErrorCode: number | null = null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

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

function getBotToken() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new TelegramApiError("TELEGRAM_BOT_TOKEN n'est pas configuré sur Render.", 503);
  }
  return token;
}

async function callTelegramApi<T>(method: TelegramMethod, body?: Record<string, unknown>): Promise<T> {
  const token = getBotToken();
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
  } catch (error) {
    const errorName = error instanceof Error && /^[A-Za-z]+$/.test(error.name) ? error.name : "UnknownError";
    console.error("[telegram] API transport failure", {
      method,
      errorName,
      causeCode: getSafeNetworkErrorCode(error) ?? null,
      timeoutMs: 8000,
    });
    throw new TelegramApiError("Connexion à l'API Telegram impossible.");
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object") {
    throw new TelegramApiError(`Réponse Telegram invalide (HTTP ${response.status}).`);
  }

  const result = payload as {
    ok?: unknown;
    result?: unknown;
    description?: unknown;
    error_code?: unknown;
    parameters?: unknown;
  };
  const errorCode = typeof result.error_code === "number" ? result.error_code : null;
  if (!response.ok || result.ok !== true) {
    const description = typeof result.description === "string"
      ? result.description.slice(0, 300)
      : "la requête a été refusée.";
    const parameters = typeof result.parameters === "object" && result.parameters !== null
      ? result.parameters as { retry_after?: unknown }
      : null;
    const retryAfterSeconds = typeof parameters?.retry_after === "number" &&
      Number.isInteger(parameters.retry_after) &&
      parameters.retry_after > 0
      ? parameters.retry_after
      : null;
    throw new TelegramApiError(
      `Telegram ${method} a échoué (HTTP ${response.status}) : ${description}`,
      502,
      errorCode,
      retryAfterSeconds,
    );
  }
  return result.result as T;
}

export function getTelegramWebhookSecret() {
  return createHmac("sha256", getBotToken()).update("e-links-telegram-webhook-v1").digest("hex");
}

export function verifyTelegramWebhookSecret(provided: string | null) {
  if (!provided) return false;
  let expected: string;
  try {
    expected = getTelegramWebhookSecret();
  } catch {
    return false;
  }
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return expectedBuffer.length === providedBuffer.length && timingSafeEqual(expectedBuffer, providedBuffer);
}

export async function getTelegramBot() {
  return callTelegramApi<TelegramBot>("getMe");
}

export async function configureTelegramWebhook(url: string) {
  return callTelegramApi<boolean>("setWebhook", {
    url,
    secret_token: getTelegramWebhookSecret(),
    allowed_updates: ["message"],
  });
}

export async function sendTelegramMessage(chatId: string, text: string) {
  return callTelegramApi("sendMessage", { chat_id: chatId, text });
}

export async function drainTelegramOutbox(shopId: string, limit = 10, dedupeKey?: string) {
  await db.delete(notificationOutbox).where(and(
    eq(notificationOutbox.shopId, shopId),
    eq(notificationOutbox.kind, "event_report"),
  ));
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) {
    console.warn("[telegram] outbox skipped", { shopId, reason: "bot_token_missing" });
    return;
  }

  const settings = await db.select({ chatId: shopSettings.telegramChatId })
    .from(shopSettings).where(eq(shopSettings.shopId, shopId)).limit(1);
  const chatId = settings[0]?.chatId;
  if (!chatId) {
    console.warn("[telegram] outbox skipped", { shopId, reason: "chat_id_missing" });
    return;
  }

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
      ...(dedupeKey ? [eq(notificationOutbox.dedupeKey, dedupeKey)] : []),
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

      await sendTelegramMessage(chatId, payload.message);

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
      console.info("[telegram] delivery succeeded", {
        shopId,
        outboxId: message.id,
        kind: message.kind,
      });
    } catch (error) {
      const attempts = message.attempts + 1;
      const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 6));
      const errorText = error instanceof Error ? error.message.slice(0, 500) : "Erreur d'envoi inconnue.";
      const errorCode = error instanceof TelegramApiError ? error.telegramErrorCode : null;
      const permanentFailure = errorCode !== null && errorCode >= 400 && errorCode < 500 && errorCode !== 429;
      const failed = permanentFailure;
      const retryAfterSeconds = error instanceof TelegramApiError ? error.retryAfterSeconds : null;
      const retryDelayMs = retryAfterSeconds === null
        ? delayMinutes * 60_000
        : retryAfterSeconds * 1000;
      console.error("[telegram] delivery failed", {
        shopId,
        outboxId: message.id,
        kind: message.kind,
        attempt: attempts,
        status: failed ? "failed" : "retry_pending",
        error: errorText,
        retryAfterSeconds,
      });
      await db.update(notificationOutbox).set({
        status: failed ? "failed" : "pending",
        attempts,
        nextAttemptAt: new Date(Date.now() + retryDelayMs),
        lastError: errorText,
      }).where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "sending"),
      ));
    }
  }
}
