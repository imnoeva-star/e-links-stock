import { and, eq, inArray, lte } from "drizzle-orm";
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
    readonly telegramDescription: string = message,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

export type TelegramConfigurationIssue = {
  code: "TELEGRAM_BOT_TOKEN_MISSING" | "SHOP_CHAT_ID_MISSING" | "PLATFORM_CHAT_ID_MISSING";
  message: string;
  source: string;
};

export type TelegramApiSuccess = { ok: true; result: unknown };
export type TelegramApiFailure = { ok: false; error_code: number | null; description: string };
export type TelegramOutboxDrainResult = {
  processed: number;
  sent: number;
  failed: number;
  pending: number;
  configurationIssues: TelegramConfigurationIssue[];
};

export function isTelegramBotConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}

export function resolvePlatformTelegramDestination() {
  const platformChatId = process.env.PLATFORM_TELEGRAM_CHAT_ID?.trim();
  if (platformChatId) {
    return { chatId: platformChatId, source: "PLATFORM_TELEGRAM_CHAT_ID" as const };
  }
  const fallbackChatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (fallbackChatId) {
    return { chatId: fallbackChatId, source: "TELEGRAM_CHAT_ID" as const };
  }
  return { chatId: null, source: null };
}

export function getTelegramConfigurationIssues(
  destination: { kind: "shop"; chatId: string | null | undefined } | { kind: "platform" },
): TelegramConfigurationIssue[] {
  const issues: TelegramConfigurationIssue[] = [];
  if (!isTelegramBotConfigured()) {
    issues.push({
      code: "TELEGRAM_BOT_TOKEN_MISSING",
      message: "TELEGRAM_BOT_TOKEN est absent ou vide.",
      source: "Render: TELEGRAM_BOT_TOKEN",
    });
  }
  if (destination.kind === "shop" && !destination.chatId?.trim()) {
    issues.push({
      code: "SHOP_CHAT_ID_MISSING",
      message: "Le Chat ID Telegram de la boutique est absent.",
      source: "Base de données: shop_settings.telegram_chat_id",
    });
  }
  if (destination.kind === "platform" && !resolvePlatformTelegramDestination().chatId) {
    issues.push({
      code: "PLATFORM_CHAT_ID_MISSING",
      message: "La destination Telegram du rapport plateforme est absente.",
      source: "Render: PLATFORM_TELEGRAM_CHAT_ID, puis TELEGRAM_CHAT_ID",
    });
  }
  return issues;
}

export function telegramApiFailure(error: unknown): TelegramApiFailure {
  if (error instanceof TelegramApiError) {
    return {
      ok: false,
      error_code: error.telegramErrorCode,
      description: error.telegramDescription,
    };
  }
  return {
    ok: false,
    error_code: null,
    description: error instanceof Error ? error.message : "Erreur Telegram inconnue.",
  };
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
    throw new TelegramApiError(
      "TELEGRAM_BOT_TOKEN est absent ou vide.",
      503,
      null,
      null,
      "TELEGRAM_BOT_TOKEN est absent ou vide dans les variables d’environnement Render.",
    );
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
    const description = `Réponse Telegram invalide (HTTP ${response.status}).`;
    throw new TelegramApiError(description, 502, null, null, description);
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
      ? result.description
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
      description,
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

export async function sendTelegramMessage(chatId: string, text: string): Promise<TelegramApiSuccess> {
  const result = await callTelegramApi("sendMessage", { chat_id: chatId, text });
  return { ok: true as const, result };
}

export async function drainTelegramOutbox(shopId: string, limit = 10, dedupeKey?: string): Promise<TelegramOutboxDrainResult> {
  await db.delete(notificationOutbox).where(and(
    eq(notificationOutbox.shopId, shopId),
    eq(notificationOutbox.kind, "event_report"),
  ));
  const settings = await db.select({
    chatId: shopSettings.telegramChatId,
    salesAlertsEnabled: shopSettings.telegramSalesAlertsEnabled,
  })
    .from(shopSettings).where(eq(shopSettings.shopId, shopId)).limit(1);
  const chatId = settings[0]?.chatId;
  const salesAlertsEnabled = settings[0]?.salesAlertsEnabled ?? true;

  await db.update(notificationOutbox).set({ status: "pending" })
    .where(and(
      eq(notificationOutbox.shopId, shopId),
      eq(notificationOutbox.status, "sending"),
      lte(notificationOutbox.nextAttemptAt, new Date(Date.now() - 2 * 60_000)),
    ));

  if (!salesAlertsEnabled) {
    await db.delete(notificationOutbox).where(and(
      eq(notificationOutbox.shopId, shopId),
      eq(notificationOutbox.kind, "sale"),
      inArray(notificationOutbox.status, ["pending", "sending", "failed"]),
    ));
  }

  const configurationIssues = getTelegramConfigurationIssues({ kind: "shop", chatId });
  if (configurationIssues.length || !chatId) {
    const error = configurationIssues.map((issue) => `${issue.code}: ${issue.message} (${issue.source})`).join(" ");
    const skipped = await db.update(notificationOutbox).set({ lastError: error })
      .where(and(
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "pending"),
      )).returning({ id: notificationOutbox.id });
    console.warn("[telegram] outbox skipped", { shopId, configurationIssues });
    return { processed: 0, sent: 0, failed: 0, pending: skipped.length, configurationIssues };
  }

  const pending = await db.select().from(notificationOutbox)
    .where(and(
      eq(notificationOutbox.shopId, shopId),
      eq(notificationOutbox.status, "pending"),
      lte(notificationOutbox.nextAttemptAt, new Date()),
      ...(dedupeKey ? [eq(notificationOutbox.dedupeKey, dedupeKey)] : []),
    ))
    .orderBy(notificationOutbox.createdAt)
    .limit(limit);

  let processed = 0;
  let sent = 0;
  let failed = 0;
  let retryPending = 0;
  for (const message of pending) {
    if (message.kind === "sale" && !salesAlertsEnabled) {
      await db.delete(notificationOutbox).where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "pending"),
      ));
      continue;
    }
    const [claimed] = await db.update(notificationOutbox).set({ status: "sending" })
      .where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "pending"),
        lte(notificationOutbox.nextAttemptAt, new Date()),
      ))
      .returning({ id: notificationOutbox.id });
    if (!claimed) continue;
    processed += 1;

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
      sent += 1;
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
      const errorText = error instanceof Error ? error.message.slice(0, 500) : "Erreur d'envoi inconnue.";
      const errorCode = error instanceof TelegramApiError ? error.telegramErrorCode : null;
      const permanentFailure = errorCode !== null && errorCode >= 400 && errorCode < 500 && errorCode !== 429;
      const retryAfterSeconds = error instanceof TelegramApiError ? error.retryAfterSeconds : null;
      const retryDelayMs = retryAfterSeconds === null
        ? 4 * 60_000
        : retryAfterSeconds * 1000;
      console.error("[telegram] delivery failed", {
        shopId,
        outboxId: message.id,
        kind: message.kind,
        attempt: attempts,
        status: permanentFailure ? "failed" : "retry_pending",
        error: errorText,
        retryAfterSeconds,
      });
      await db.update(notificationOutbox).set({
        status: permanentFailure ? "failed" : "pending",
        attempts,
        nextAttemptAt: new Date(Date.now() + retryDelayMs),
        lastError: errorText,
      }).where(and(
        eq(notificationOutbox.id, message.id),
        eq(notificationOutbox.shopId, shopId),
        eq(notificationOutbox.status, "sending"),
      ));
      if (permanentFailure) {
        failed += 1;
      } else {
        retryPending += 1;
      }
    }
  }
  return {
    processed,
    sent,
    failed,
    pending: retryPending,
    configurationIssues: [],
  };
}
