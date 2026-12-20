import * as webPush from "web-push";
import type { PushSubscription as WebPushSubscription } from "web-push";
import { and, count, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { pushSubscriptions, salesAlerts, shopSettings } from "@/lib/db/schema";

type VapidConfig = { publicKey: string; privateKey: string; subject: string };
export type SalePushResult = {
  status: "sent" | "no_subscribers" | "not_configured" | "partial_failure" | "failed" | "disabled";
  sent: number;
  failed: number;
};
export type TestPushResult =
  | { status: "sent" }
  | { status: "not_configured" }
  | { status: "no_subscription" }
  | { status: "failed"; statusCode: number | null; error: string };

function getVapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!subject.startsWith("mailto:") && !subject.startsWith("https://")) return null;
  return { publicKey, privateKey, subject };
}

function pushStatusCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return null;
  return typeof error.statusCode === "number" ? error.statusCode : null;
}

function formatPushAmount(amount: string, currency: string) {
  const numericAmount = Number(amount);
  const formattedAmount = Number.isFinite(numericAmount)
    ? new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(numericAmount)
    : amount;
  const currencyLabel = currency === "USD" ? "$US" : currency === "EUR" ? "€" : currency;
  return `${formattedAmount} ${currencyLabel}`;
}

function shortenPushText(value: string, maxLength: number) {
  const trimmed = value.trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1).trimEnd()}…` : trimmed;
}

function buildPushData(alertId: string | null, unreadCount: number) {
  const url = new URL("/reports/sales-alerts", "https://e-links-stock.invalid");
  if (alertId) url.searchParams.set("alertId", alertId);
  return {
    url: `${url.pathname}${url.search}`,
    ...(alertId ? { alertId } : {}),
    unreadCount,
  };
}

export function getWebPushPublicConfig() {
  const config = getVapidConfig();
  return config ? { configured: true, publicKey: config.publicKey } : { configured: false, publicKey: null };
}

export async function sendSalePushNotification(input: {
  shopId: string;
  alertId: string;
  model: string;
  category: string;
  quantity: number;
  amount: string;
  currency: string;
}) : Promise<SalePushResult> {
  const [settings] = await db.select({ enabled: shopSettings.appPushAlertsEnabled })
    .from(shopSettings).where(eq(shopSettings.shopId, input.shopId)).limit(1);
  if (settings && !settings.enabled) return { status: "disabled", sent: 0, failed: 0 };

  const config = getVapidConfig();
  if (!config) return { status: "not_configured", sent: 0, failed: 0 };

  const subscribers = await db.select({
    userId: pushSubscriptions.userId,
    endpoint: pushSubscriptions.endpoint,
    p256dh: pushSubscriptions.p256dh,
    auth: pushSubscriptions.auth,
  }).from(pushSubscriptions).where(eq(pushSubscriptions.shopId, input.shopId));
  if (!subscribers.length) return { status: "no_subscribers", sent: 0, failed: 0 };

  const [unreadAlerts] = await db.select({ value: count() }).from(salesAlerts)
    .where(and(eq(salesAlerts.shopId, input.shopId), isNull(salesAlerts.readAt)));

  webPush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
  const payload = JSON.stringify({
    title: "Nouvelle vente",
    body: `${shortenPushText(input.model, 30)} · ${shortenPushText(input.category, 24)} ×${input.quantity} · ${formatPushAmount(input.amount, input.currency)}`,
    data: {
      ...buildPushData(input.alertId, unreadAlerts.value),
    },
  });

  const results = await Promise.all(subscribers.map(async (subscriber) => {
    const subscription: WebPushSubscription = {
      endpoint: subscriber.endpoint,
      expirationTime: null,
      keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
    };
    try {
      await webPush.sendNotification(subscription, payload);
      return "sent" as const;
    } catch (error) {
      const statusCode = pushStatusCode(error);
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(and(
          eq(pushSubscriptions.shopId, input.shopId),
          eq(pushSubscriptions.userId, subscriber.userId),
          eq(pushSubscriptions.endpoint, subscriber.endpoint),
        ));
        console.warn("[web-push] removed expired subscription", {
          shopId: input.shopId,
          statusCode,
        });
      } else {
        console.error("[web-push] sale notification delivery failed", {
          shopId: input.shopId,
          alertId: input.alertId,
          statusCode,
          error: error instanceof Error ? error.message : "Erreur inconnue.",
        });
      }
      return "failed" as const;
    }
  }));
  const sent = results.filter((result) => result === "sent").length;
  const failed = results.length - sent;
  return {
    status: sent === results.length ? "sent" : sent ? "partial_failure" : "failed",
    sent,
    failed,
  };
}

async function sendPushToSubscription(input: {
  shopId: string;
  userId: string;
  endpoint: string;
  title: string;
  body: string;
  alertId?: string;
}): Promise<TestPushResult> {
  const config = getVapidConfig();
  if (!config) return { status: "not_configured" };

  const [subscriber] = await db.select({
    p256dh: pushSubscriptions.p256dh,
    auth: pushSubscriptions.auth,
  }).from(pushSubscriptions).where(and(
    eq(pushSubscriptions.shopId, input.shopId),
    eq(pushSubscriptions.userId, input.userId),
    eq(pushSubscriptions.endpoint, input.endpoint),
  )).limit(1);
  if (!subscriber) return { status: "no_subscription" };

  const [unreadAlerts] = await db.select({ value: count() }).from(salesAlerts)
    .where(and(eq(salesAlerts.shopId, input.shopId), isNull(salesAlerts.readAt)));

  const subscription: WebPushSubscription = {
    endpoint: input.endpoint,
    expirationTime: null,
    keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
  };
  try {
    webPush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    await webPush.sendNotification(subscription, JSON.stringify({
      title: input.title,
      body: input.body,
      data: buildPushData(input.alertId ?? null, unreadAlerts.value),
    }));
    return { status: "sent" };
  } catch (error) {
    const statusCode = pushStatusCode(error);
    if (statusCode === 404 || statusCode === 410) {
      await db.delete(pushSubscriptions).where(and(
        eq(pushSubscriptions.shopId, input.shopId),
        eq(pushSubscriptions.userId, input.userId),
        eq(pushSubscriptions.endpoint, input.endpoint),
      ));
    }
    const message = error instanceof Error ? error.message : "Erreur inconnue du service push.";
    console.error("[web-push] notification delivery failed", {
      shopId: input.shopId,
      statusCode,
      error: message,
    });
    return { status: "failed", statusCode, error: message };
  }
}

export function sendTestPushNotification(input: {
  shopId: string;
  userId: string;
  endpoint: string;
}) {
  return sendPushToSubscription({
    ...input,
    title: "Notification test E-Links",
    body: "Les notifications push de cet appareil fonctionnent.",
  });
}

export async function sendSubscriptionConfirmation(input: {
  shopId: string;
  userId: string;
  endpoint: string;
}): Promise<TestPushResult | { status: "disabled" }> {
  const [settings] = await db.select({ enabled: shopSettings.appPushAlertsEnabled })
    .from(shopSettings).where(eq(shopSettings.shopId, input.shopId)).limit(1);
  if (settings && !settings.enabled) return { status: "disabled" };
  return sendPushToSubscription({
    ...input,
    title: "Alertes de vente activées",
    body: "Cet appareil recevra désormais les alertes de vente.",
  });
}
