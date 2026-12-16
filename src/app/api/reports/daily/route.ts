import { and, eq, inArray, like, sql } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { dailyReports, notificationOutbox, shopSettings, shops } from "@/lib/db/schema";
import { buildDailyShopReport, type DailyShopReportPayload } from "@/lib/reports";
import { drainTelegramOutbox } from "@/lib/telegram";
import { localDateKey } from "@/lib/time";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Rapports réservés à l'Admin." }, { status: 403 });
    const liveReport = await buildDailyShopReport(session.shopId);
    if (!liveReport) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });
    const [report] = await db.select({
      reportDate: dailyReports.reportDate,
      sentAt: dailyReports.sentAt,
      scheduledAt: dailyReports.scheduledAt,
    }).from(dailyReports)
      .where(eq(dailyReports.shopId, session.shopId))
      .orderBy(sql`${dailyReports.reportDate} desc`)
      .limit(1);
    const reportParts = report ? await db.select({
      status: notificationOutbox.status,
      lastError: notificationOutbox.lastError,
      createdAt: notificationOutbox.createdAt,
      sentAt: notificationOutbox.sentAt,
    }).from(notificationOutbox)
      .where(and(
        eq(notificationOutbox.shopId, session.shopId),
        eq(notificationOutbox.kind, "daily_report"),
        like(notificationOutbox.dedupeKey, `report:${report.reportDate}:part:%`),
      ))
      .orderBy(sql`${notificationOutbox.createdAt} desc`) : [];
    const [legacyDelivery] = report && reportParts.length === 0 ? await db.select({
      status: notificationOutbox.status,
      lastError: notificationOutbox.lastError,
      createdAt: notificationOutbox.createdAt,
      sentAt: notificationOutbox.sentAt,
    }).from(notificationOutbox)
      .where(and(
        eq(notificationOutbox.shopId, session.shopId),
        eq(notificationOutbox.kind, "daily_report"),
        eq(notificationOutbox.dedupeKey, `report:${report.reportDate}`),
      )).limit(1) : [];
    const failedPart = reportParts.find((part) => part.status === "failed");
    const delivery = reportParts.length ? {
      status: reportParts.every((part) => part.status === "sent")
        ? "sent"
        : failedPart ? "failed" : "pending",
      lastError: failedPart?.lastError ?? null,
      createdAt: reportParts[0].createdAt,
      sentAt: reportParts.every((part) => part.status === "sent")
        ? reportParts.reduce<Date | null>((latest, part) =>
          part.sentAt && (!latest || part.sentAt > latest) ? part.sentAt : latest, null)
        : null,
    } : legacyDelivery ?? (report ? {
      status: report.sentAt ? "sent" : "pending",
      lastError: null,
      createdAt: report.scheduledAt,
      sentAt: report.sentAt,
    } : null);
    return NextResponse.json({
      telegramDelivery: delivery ?? (report ? {
        status: report.sentAt ? "sent" : "pending",
        lastError: null,
        createdAt: report.scheduledAt,
        sentAt: report.sentAt,
      } : null),
      report: liveReport.payload,
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      return NextResponse.json({ error: "CRON_SECRET n’est pas configuré." }, { status: 503 });
    }
    const providedSecret = request.headers.get("x-e-links-cron") ?? "";
    if (
      Buffer.byteLength(cronSecret) !== Buffer.byteLength(providedSecret) ||
      !timingSafeEqual(Buffer.from(cronSecret), Buffer.from(providedSecret))
    ) {
      return NextResponse.json({ error: "Génération réservée à l’ordonnanceur." }, { status: 401 });
    }
    const body = await readJson(request) as { shopId?: unknown };
    if (typeof body.shopId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.shopId)) {
      return NextResponse.json({ error: "Boutique de rapport invalide." }, { status: 422 });
    }
    const shopId = body.shopId;

    const now = new Date();
    const [schedule] = await db.select({
      timezone: shops.timezone,
      reportTime: shopSettings.reportTime,
    }).from(shops)
      .innerJoin(shopSettings, eq(shopSettings.shopId, shops.id))
      .where(and(eq(shops.id, shopId), eq(shops.active, true)))
      .limit(1);
    if (!schedule) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });
    const localNow = new Intl.DateTimeFormat("en-GB", {
      timeZone: schedule.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now);
    if (localNow < schedule.reportTime) {
      return NextResponse.json({ error: "L’heure programmée du rapport n’est pas encore atteinte." }, { status: 409 });
    }
    const reportDate = localDateKey(now, schedule.timezone);
    const [existingReport] = await db.select({ scheduledAt: dailyReports.scheduledAt })
      .from(dailyReports)
      .where(and(eq(dailyReports.shopId, shopId), eq(dailyReports.reportDate, reportDate)))
      .limit(1);
    if (existingReport?.scheduledAt) {
      return NextResponse.json({ alreadyScheduled: true, reportDate });
    }

    const generated = await buildDailyShopReport(shopId, now);
    if (!generated) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });
    const { shop, payload } = generated;

    const messages = formatReport(payload);
    const reportDedupeKeys = messages.map((_, index) => `report:${reportDate}:part:${index + 1}`);
    await db.transaction(async (tx) => {
      await tx.insert(dailyReports).values({
        shopId,
        reportDate,
        payload,
        sentAt: null,
        scheduledAt: now,
      }).onConflictDoUpdate({
        target: [dailyReports.shopId, dailyReports.reportDate],
        set: { payload, sentAt: null, scheduledAt: now, createdAt: now },
      });
      await tx.insert(notificationOutbox).values(messages.map((message, index) => ({
        shopId,
        dedupeKey: reportDedupeKeys[index],
        kind: "daily_report",
        payload: { message },
      }))).onConflictDoNothing();
    });

    let deliveryProcessingFailed = false;
    for (const [index, dedupeKey] of reportDedupeKeys.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1100));
      try {
        await drainTelegramOutbox(shopId, 1, dedupeKey);
      } catch (error) {
        deliveryProcessingFailed = true;
        console.error("[telegram] could not process daily report part", {
          shopId,
          reportDate,
          part: index + 1,
          error: error instanceof Error ? error.message : "Erreur inconnue.",
        });
      }
    }

    let notifications: Array<{
      status: string;
      lastError: string | null;
      sentAt: Date | null;
      createdAt: Date;
    }> = [];
    try {
      notifications = await db.select({
        status: notificationOutbox.status,
        lastError: notificationOutbox.lastError,
        sentAt: notificationOutbox.sentAt,
        createdAt: notificationOutbox.createdAt,
      })
        .from(notificationOutbox)
        .where(and(
          eq(notificationOutbox.shopId, shopId),
          inArray(notificationOutbox.dedupeKey, reportDedupeKeys),
        ));
    } catch (error) {
      deliveryProcessingFailed = true;
      console.error("[telegram] could not read daily report delivery status", {
        shopId,
        error: error instanceof Error ? error.message : "Erreur inconnue.",
      });
    }
    const allPartsSent = notifications.length === reportDedupeKeys.length &&
      notifications.every((notification) => notification.status === "sent");
    const failedNotification = notifications.find((notification) => notification.status === "failed");
    const sentAt = allPartsSent
      ? notifications.reduce<Date | null>((latest, notification) =>
        notification.sentAt && (!latest || notification.sentAt > latest) ? notification.sentAt : latest, null)
      : null;
    if (allPartsSent && sentAt) {
      try {
        await db.update(dailyReports).set({ sentAt })
          .where(and(eq(dailyReports.shopId, shopId), eq(dailyReports.reportDate, reportDate)));
      } catch (error) {
        console.error("[reports] could not update sent timestamp", {
          shopId,
          reportDate,
          error: error instanceof Error ? error.message : "Erreur inconnue.",
        });
      }
    }

    return NextResponse.json({
      report: payload,
      telegramDelivery: {
        status: allPartsSent ? "sent" : failedNotification ? "failed" : deliveryProcessingFailed ? "retrying" : "pending",
        lastError: failedNotification?.lastError
          ?? (deliveryProcessingFailed ? "Traitement impossible; consultez les journaux serveur." : null),
        botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        destinationConfigured: Boolean(shop.telegramChatId),
        sentAt,
      },
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}

function formatReport(report: DailyShopReportPayload) {
  const details = report.salesDetail.length
    ? report.salesDetail.map((line) => `• ${line.brand} ${line.model} — ${line.category}: ${line.quantity} (${line.amount} ${line.currency})`).join("\n")
    : "Aucune vente.";
  const totals = report.currencyTotals?.length
    ? report.currencyTotals.map((item) => `${item.salesTotal} ${item.currency}`).join(" · ")
    : `${report.salesTotal} ${report.currency}`;
  const urgent = report.urgentItems.length
    ? report.urgentItems.map((item) => `• ${item.brand} ${item.model} — ${item.category}: ${item.quantity} restant(s), seuil ${item.threshold}`).join("\n")
    : "Aucun article sous le seuil.";
  const stock = report.stock.length
    ? report.stock.map((item) => `• ${item.brand} ${item.model} — ${item.category}: départ ${item.startOfDay}, ajout +${item.addedToday}, restant ${item.quantity}`).join("\n")
    : "Aucune fiche active.";
  const activities = report.stockActivities.length
  ? report.stockActivities.map((activity) => {
    const label = activity.type === "restock"
      ? "Réapprovisionnement"
      : activity.type === "opening" ? "Stock initial" : "Ajustement";
    const item = [activity.brand, activity.model].filter(Boolean).join(" ");
    const detail = item
      ? `${item}${activity.category ? ` — ${activity.category}` : ""}`
      : "Article supprimé ou non associé";
    const delta = activity.quantityDelta > 0 ? `+${activity.quantityDelta}` : String(activity.quantityDelta);
    return `• ${label} · ${detail} : ${delta} unité(s) (${activity.eventCount} opération(s))`;
  }).join("\n")
  : "Aucun mouvement hors ventes.";
  const lines = [
    `📊 Rapport E-Links — ${report.reportDate}`,
    `Ventes : ${report.salesCount} | Total : ${totals}`,
    "",
    "Détail des ventes :",
    details,
    "",
    "Autres mouvements de stock :",
    activities,
    "",
    "Stock (départ · ajout · restant) :",
    stock,
    "",
    "Stocks faibles / épuisés :",
    urgent,
  ];
  const reportLines = lines.flatMap((line) => line.split("\n"));
  const messages: string[] = [];
  let current = "";
  for (const line of reportLines) {
    const next = current ? `${current}\n${line}` : line;
    if (current && next.length > 3900) {
      messages.push(current);
      current = `📊 Rapport E-Links — ${report.reportDate} (suite)\n${line}`;
    } else {
      current = next;
    }
  }
  if (current) messages.push(current);
  return messages;
}
