import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, isNull, lte, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  notificationOutbox,
  platformDailyReports,
  platformHealthState,
  platformIncidents,
  platformUsageDaily,
  shopSubscriptions,
  shops,
} from "@/lib/db/schema";
import { getSubscriptionAccess } from "@/lib/subscriptions";
import {
  getTelegramConfigurationIssues,
  isTelegramBotConfigured,
  resolvePlatformTelegramDestination,
  sendTelegramMessage,
  telegramApiFailure,
  TelegramApiError,
} from "@/lib/telegram";

export type PlatformActivityKind =
  | "logins"
  | "sales"
  | "restocks"
  | "catalogChanges"
  | "adminActions";

const GLOBAL_HEALTH_ID = "global";

function utcDateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function dateOffset(date: Date, days: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() - days);
  return result;
}

export async function recordPlatformActivity(shopId: string, kind: PlatformActivityKind) {
  const now = new Date();
  const increments = {
    logins: kind === "logins" ? 1 : 0,
    sales: kind === "sales" ? 1 : 0,
    restocks: kind === "restocks" ? 1 : 0,
    catalogChanges: kind === "catalogChanges" ? 1 : 0,
    adminActions: kind === "adminActions" ? 1 : 0,
  };
  try {
    await db.insert(platformUsageDaily).values({
      shopId,
      activityDate: utcDateKey(now),
      ...increments,
      lastActivityAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [platformUsageDaily.shopId, platformUsageDaily.activityDate],
      set: {
        logins: sql`${platformUsageDaily.logins} + ${increments.logins}`,
        sales: sql`${platformUsageDaily.sales} + ${increments.sales}`,
        restocks: sql`${platformUsageDaily.restocks} + ${increments.restocks}`,
        catalogChanges: sql`${platformUsageDaily.catalogChanges} + ${increments.catalogChanges}`,
        adminActions: sql`${platformUsageDaily.adminActions} + ${increments.adminActions}`,
        lastActivityAt: now,
        updatedAt: now,
      },
    });
  } catch (error) {
    console.error("[platform-monitoring] activity tracking failed", {
      shopId,
      kind,
      error: error instanceof Error ? error.message : "Erreur inconnue.",
    });
  }
}

export async function recordPlatformIncident(route: string, code: string, severity: "warning" | "critical") {
  const now = new Date();
  const normalizedRoute = route.startsWith("/api/") ? route.slice(0, 120) : "/api";
  const safeCode = code.replace(/[^A-Z0-9_]/g, "_").slice(0, 80) || "INTERNAL_SERVER_ERROR";
  const fingerprint = createHash("sha256").update(`${normalizedRoute}:${safeCode}`).digest("hex");

  try {
    const [incident] = await db.insert(platformIncidents).values({
      fingerprint,
      severity,
      code: safeCode,
      route: normalizedRoute,
      firstSeenAt: now,
      lastSeenAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: platformIncidents.fingerprint,
      set: {
        severity,
        occurrences: sql`${platformIncidents.occurrences} + 1`,
        status: sql`case when ${platformIncidents.status} = 'resolved' then 'open' else ${platformIncidents.status} end`,
        resolvedAt: null,
        lastSeenAt: now,
        updatedAt: now,
      },
    }).returning({ id: platformIncidents.id, occurrences: platformIncidents.occurrences });

    const { chatId } = resolvePlatformTelegramDestination();
    if (!chatId || !isTelegramBotConfigured()) return;

    const [notificationSlot] = await db.update(platformIncidents).set({ lastNotifiedAt: now })
      .where(and(
        eq(platformIncidents.id, incident.id),
        or(
          isNull(platformIncidents.lastNotifiedAt),
          lt(platformIncidents.lastNotifiedAt, new Date(now.getTime() - 30 * 60_000)),
        ),
      )).returning({ id: platformIncidents.id });
    if (!notificationSlot) return;

    const label = severity === "critical" ? "CRITIQUE" : "À SURVEILLER";
    await sendTelegramMessage(
      chatId,
      [
        `🚨 E-Links · Incident ${label}`,
        `Code : ${safeCode}`,
        `Route : ${normalizedRoute}`,
        `Occurrences : ${incident.occurrences}`,
        "Action : ouvrir le dashboard super-admin, diagnostiquer puis acquitter/résoudre l’incident.",
      ].join("\n"),
    );
  } catch (error) {
    console.error("[platform-monitoring] incident recording or alert failed", {
      route: normalizedRoute,
      code: safeCode,
      error: error instanceof Error ? error.message : "Erreur inconnue.",
    });
  }
}

export async function updatePlatformCronHealth(now: Date, success: boolean, failureCode?: string) {
  await db.insert(platformHealthState).values({
    id: GLOBAL_HEALTH_ID,
    lastCronAt: now,
    lastSuccessfulAt: success ? now : null,
    lastFailureAt: success ? null : now,
    lastFailureCode: success ? null : (failureCode ?? "CRON_PROCESSING_FAILED").slice(0, 80),
    updatedAt: now,
  }).onConflictDoUpdate({
    target: platformHealthState.id,
    set: {
      lastCronAt: now,
      ...(success
        ? { lastSuccessfulAt: now, lastFailureCode: null }
        : { lastFailureAt: now, lastFailureCode: (failureCode ?? "CRON_PROCESSING_FAILED").slice(0, 80) }),
      updatedAt: now,
    },
  });
}

export async function getPlatformMonitoringOverview(days = 30) {
  const now = new Date();
  const startDate = utcDateKey(dateOffset(now, days - 1));
  const [shopRows, shopActivityRows, activityRows, subscriptions, incidents, healthRows, reports, outboxStats] = await Promise.all([
    db.select({
      id: shops.id,
      name: shops.name,
      active: shops.active,
      createdAt: shops.createdAt,
    }).from(shops).orderBy(asc(shops.name)),
    db.select({
      shopId: platformUsageDaily.shopId,
      shopName: shops.name,
      logins: sql<number>`coalesce(sum(${platformUsageDaily.logins}), 0)::int`,
      sales: sql<number>`coalesce(sum(${platformUsageDaily.sales}), 0)::int`,
      restocks: sql<number>`coalesce(sum(${platformUsageDaily.restocks}), 0)::int`,
      catalogChanges: sql<number>`coalesce(sum(${platformUsageDaily.catalogChanges}), 0)::int`,
      adminActions: sql<number>`coalesce(sum(${platformUsageDaily.adminActions}), 0)::int`,
      lastActivityAt: sql<Date>`max(${platformUsageDaily.lastActivityAt})`,
    }).from(platformUsageDaily)
      .innerJoin(shops, eq(shops.id, platformUsageDaily.shopId))
      .where(gte(platformUsageDaily.activityDate, startDate))
      .groupBy(platformUsageDaily.shopId, shops.name),
    db.select({
      date: platformUsageDaily.activityDate,
      logins: sql<number>`coalesce(sum(${platformUsageDaily.logins}), 0)::int`,
      sales: sql<number>`coalesce(sum(${platformUsageDaily.sales}), 0)::int`,
      restocks: sql<number>`coalesce(sum(${platformUsageDaily.restocks}), 0)::int`,
    }).from(platformUsageDaily)
      .where(gte(platformUsageDaily.activityDate, startDate))
      .groupBy(platformUsageDaily.activityDate)
      .orderBy(asc(platformUsageDaily.activityDate)),
    db.selectDistinctOn([shopSubscriptions.shopId], {
      shopId: shopSubscriptions.shopId,
      planName: shopSubscriptions.planName,
      status: shopSubscriptions.status,
      startsAt: shopSubscriptions.startsAt,
      expiresAt: shopSubscriptions.expiresAt,
      graceDays: shopSubscriptions.graceDays,
      createdAt: shopSubscriptions.createdAt,
    }).from(shopSubscriptions)
      .orderBy(shopSubscriptions.shopId, desc(shopSubscriptions.createdAt)),
    db.select({
      id: platformIncidents.id,
      severity: platformIncidents.severity,
      code: platformIncidents.code,
      route: platformIncidents.route,
      status: platformIncidents.status,
      occurrences: platformIncidents.occurrences,
      firstSeenAt: platformIncidents.firstSeenAt,
      lastSeenAt: platformIncidents.lastSeenAt,
      lastNotifiedAt: platformIncidents.lastNotifiedAt,
    }).from(platformIncidents)
      .where(sql`${platformIncidents.status} != 'resolved'`)
      .orderBy(desc(platformIncidents.lastSeenAt))
      .limit(50),
    db.select().from(platformHealthState).where(eq(platformHealthState.id, GLOBAL_HEALTH_ID)).limit(1),
    db.select({
      reportDate: platformDailyReports.reportDate,
      deliveryStatus: platformDailyReports.deliveryStatus,
      deliveryError: platformDailyReports.deliveryError,
      attempts: platformDailyReports.attempts,
      sentAt: platformDailyReports.sentAt,
      createdAt: platformDailyReports.createdAt,
    }).from(platformDailyReports).orderBy(desc(platformDailyReports.reportDate)).limit(1),
    db.select({
      status: notificationOutbox.status,
      count: sql<number>`count(*)::int`,
    }).from(notificationOutbox)
      .where(sql`${notificationOutbox.status} in ('pending', 'failed')`)
      .groupBy(notificationOutbox.status),
  ]);

  const usageByShop = new Map(shopActivityRows.map((row) => [row.shopId, row]));
  const subscriptionByShop = new Map(subscriptions.map((subscription) => [subscription.shopId, subscription]));
  const shopsWithActivity = shopRows.map((shop) => {
    const usage = usageByShop.get(shop.id);
    const subscription = subscriptionByShop.get(shop.id);
    const access = subscription ? getSubscriptionAccess(subscription) : null;
    return {
      ...shop,
      logins: usage?.logins ?? 0,
      sales: usage?.sales ?? 0,
      restocks: usage?.restocks ?? 0,
      catalogChanges: usage?.catalogChanges ?? 0,
      adminActions: usage?.adminActions ?? 0,
      totalActions: usage
        ? usage.logins + usage.sales + usage.restocks + usage.catalogChanges + usage.adminActions
        : 0,
      lastActivityAt: usage?.lastActivityAt ?? null,
      planName: subscription?.planName ?? "Aucun abonnement",
      effectiveStatus: shop.active ? access?.effectiveStatus ?? "expired" : "suspended",
      accessAllowed: shop.active && Boolean(access?.allowed),
    };
  });

  const activeCutoff = new Date(now.getTime() - 7 * 86400_000);
  const activityTotals = shopsWithActivity.reduce((totals, shop) => ({
    logins: totals.logins + shop.logins,
    sales: totals.sales + shop.sales,
    restocks: totals.restocks + shop.restocks,
    catalogChanges: totals.catalogChanges + shop.catalogChanges,
    adminActions: totals.adminActions + shop.adminActions,
  }), { logins: 0, sales: 0, restocks: 0, catalogChanges: 0, adminActions: 0 });
  const subscriptionCounts = subscriptions.reduce((totals, subscription) => {
    const access = getSubscriptionAccess(subscription);
    const status = access.effectiveStatus;
    if (status === "trialing") totals.trialing += 1;
    else if (access.allowed) totals.active += 1;
    else if (status === "past_due" || status === "grace") totals.pastDue += 1;
    else totals.blocked += 1;
    return totals;
  }, { trialing: 0, active: 0, pastDue: 0, blocked: 0 });
  const outbox = { pending: 0, failed: 0 };
  for (const row of outboxStats) {
    if (row.status === "pending") outbox.pending = row.count;
    if (row.status === "failed") outbox.failed = row.count;
  }
  const latestHealth = healthRows[0] ?? null;
  const lastCronAt = latestHealth?.lastCronAt ?? null;
  const lastSuccessfulAt = latestHealth?.lastSuccessfulAt ?? null;
  const lastFailureAt = latestHealth?.lastFailureAt ?? null;
  const failureIsCurrent = Boolean(lastFailureAt && (!lastSuccessfulAt || lastFailureAt > lastSuccessfulAt));

  return {
    generatedAt: now.toISOString(),
    periodDays: days,
    metrics: {
      totalShops: shopRows.length,
      accessibleShops: shopsWithActivity.filter((shop) => shop.active && shop.accessAllowed).length,
      activeShops: shopsWithActivity.filter((shop) => shop.lastActivityAt && shop.lastActivityAt >= activeCutoff).length,
      inactiveShops: shopsWithActivity.filter((shop) => !shop.lastActivityAt || shop.lastActivityAt < activeCutoff).length,
      openIncidents: incidents.length,
      criticalIncidents: incidents.filter((incident) => incident.severity === "critical").length,
      ...activityTotals,
      failedShopNotifications: outbox.failed,
      pendingShopNotifications: outbox.pending,
      ...subscriptionCounts,
    },
    activity: activityRows,
    topShops: [...shopsWithActivity].sort((a, b) => b.totalActions - a.totalActions).slice(0, 10),
    inactiveShops: shopsWithActivity
      .filter((shop) => !shop.lastActivityAt || shop.lastActivityAt < activeCutoff)
      .sort((a, b) => (a.lastActivityAt?.getTime() ?? 0) - (b.lastActivityAt?.getTime() ?? 0))
      .slice(0, 10),
    incidents,
    health: {
      database: "ok" as const,
      lastCronAt,
      lastSuccessfulAt,
      lastFailureAt,
      lastFailureCode: latestHealth?.lastFailureCode ?? null,
      schedulerHealthy: Boolean(lastCronAt && lastSuccessfulAt && !failureIsCurrent &&
        now.getTime() - lastCronAt.getTime() < 15 * 60_000 &&
        now.getTime() - lastSuccessfulAt.getTime() < 15 * 60_000),
    },
    telegram: {
      botConfigured: isTelegramBotConfigured(),
      destinationConfigured: Boolean(resolvePlatformTelegramDestination().chatId),
      destinationSource: resolvePlatformTelegramDestination().source,
      reportTime: process.env.PLATFORM_REPORT_TIME?.trim() || "20:00",
      timezone: process.env.PLATFORM_REPORT_TIMEZONE?.trim() || "Africa/Kinshasa",
      lastReport: reports[0] ?? null,
    },
  };
}

function formatPlatformReport(overview: Awaited<ReturnType<typeof getPlatformMonitoringOverview>>, reportDate: string) {
  const { metrics } = overview;
  const top = overview.topShops.filter((shop) => shop.totalActions > 0).slice(0, 5);
  const incidentLines = overview.incidents.slice(0, 5).map((incident) =>
    `• ${incident.severity.toUpperCase()} ${incident.code} · ${incident.route} · ${incident.occurrences} occurrence(s)`,
  );
  const inactive = overview.inactiveShops.slice(0, 5).map((shop) => `• ${shop.name} — vérifier l’activité et contacter le gérant`);
  const actions = [
    !overview.telegram.botConfigured ? "TELEGRAM_BOT_TOKEN est absent ou vide dans Render." : null,
    !overview.telegram.destinationConfigured
      ? "Configurer PLATFORM_TELEGRAM_CHAT_ID ou la destination de secours TELEGRAM_CHAT_ID dans Render."
      : null,
    metrics.criticalIncidents > 0 ? `Traiter ${metrics.criticalIncidents} incident(s) critique(s) dans le dashboard.` : null,
    metrics.failedShopNotifications > 0 ? `Vérifier ${metrics.failedShopNotifications} notification(s) boutique en échec.` : null,
    inactive.length > 0 ? `${metrics.inactiveShops} boutique(s) sans activité récente : effectuer un suivi.` : null,
  ].filter((item): item is string => item !== null);
  const body = [
    `📊 E-Links · Bilan plateforme du ${reportDate}`,
    `Boutiques : ${metrics.totalShops} · accès actif : ${metrics.accessibleShops} · actives sur 7 j : ${metrics.activeShops}`,
    `Abonnements : ${metrics.trialing} essai(s) · ${metrics.pastDue} à renouveler · ${metrics.blocked} bloqué(s)`,
    "",
    `Activité enregistrée · ${overview.periodDays} derniers jours :`,
    `Connexions ${metrics.logins} · ventes ${metrics.sales} · réapprovisionnements ${metrics.restocks}`,
    `Catalogue ${metrics.catalogChanges} · actions Admin ${metrics.adminActions}`,
    "",
    "Boutiques les plus actives :",
    top.length ? top.map((shop, index) => `${index + 1}. ${shop.name} — ${shop.totalActions} action(s), ${shop.sales} vente(s)`).join("\n") : "Aucune activité mesurée sur la période.",
    "",
    "Incidents ouverts :",
    incidentLines.length ? incidentLines.join("\n") : "Aucun incident ouvert.",
    "",
    "Actions recommandées :",
    actions.length ? actions.join("\n") : "Aucune action urgente détectée.",
    ...(inactive.length ? ["", "Boutiques à suivre :", inactive.join("\n")] : []),
    "",
    `Ordonnanceur : ${overview.health.schedulerHealthy ? "OK" : "À vérifier"} · dernier passage : ${overview.health.lastCronAt?.toISOString() ?? "jamais"}`,
  ];
  const message = body.join("\n");
  return Array.from(message).length <= 3900
    ? message
    : `${Array.from(message).slice(0, 3850).join("")}\n\n… Bilan raccourci. Consultez le dashboard super-admin.`;
}

export async function sendPlatformDailyReportTest(now = new Date()) {
  const local = getLocalDateTime(now, process.env.PLATFORM_REPORT_TIMEZONE?.trim() || "Africa/Kinshasa");
  const destination = resolvePlatformTelegramDestination();
  const chatId = destination.chatId;
  const configurationIssues = getTelegramConfigurationIssues({ kind: "platform" });
  if (configurationIssues.length || !chatId) {
    return {
      reportDate: local.date,
      telegram: {
        ok: false as const,
        error_code: null,
        description: configurationIssues.map((issue) =>
          `${issue.code}: ${issue.message} Source: ${issue.source}.`,
        ).join(" ") || "PLATFORM_CHAT_ID_MISSING: destination Telegram absente.",
      },
      configurationIssues,
    };
  }

  const overview = await getPlatformMonitoringOverview(7);
  const message = formatPlatformReport(overview, local.date);
  try {
    const telegram = await sendTelegramMessage(chatId, message);
    return { reportDate: local.date, telegram, configurationIssues };
  } catch (error) {
    return { reportDate: local.date, telegram: telegramApiFailure(error), configurationIssues };
  }
}

function getLocalDateTime(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    time: `${value("hour")}:${value("minute")}`,
  };
}

export async function processPlatformDailyReport(now = new Date(), force = false) {
  const reportTime = process.env.PLATFORM_REPORT_TIME?.trim() || "20:00";
  const timezone = process.env.PLATFORM_REPORT_TIMEZONE?.trim() || "Africa/Kinshasa";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(reportTime)) {
    throw new Error("PLATFORM_REPORT_TIME doit être au format HH:mm.");
  }
  const local = getLocalDateTime(now, timezone);
  const due = force || local.time >= reportTime;
  console.info("[platform-monitoring] report schedule checked", {
    timezone,
    localDate: local.date,
    localTime: local.time,
    configuredTime: reportTime,
    due,
    force,
  });
  if (!due) return { status: "not_due" as const };

  const [existing] = await db.select().from(platformDailyReports)
    .where(eq(platformDailyReports.reportDate, local.date)).limit(1);
  if (!force && existing?.deliveryStatus === "sent") return { status: "already_sent" as const };
  if (!force && existing?.attempts >= 8) return { status: "retry_exhausted" as const };
  if (!force && existing?.deliveryStatus === "failed") return { status: "retry_exhausted" as const };
  if (!force && existing?.deliveryStatus === "pending" && existing.nextAttemptAt > now) {
    const claimLeaseMs = 2 * 60_000;
    if (existing.nextAttemptAt.getTime() <= now.getTime() + claimLeaseMs) {
      return { status: "retry_wait" as const, reportDate: local.date };
    }
    const [resetRetry] = await db.update(platformDailyReports).set({ nextAttemptAt: now })
      .where(and(
        eq(platformDailyReports.id, existing.id),
        eq(platformDailyReports.deliveryStatus, "pending"),
        eq(platformDailyReports.nextAttemptAt, existing.nextAttemptAt),
      )).returning({ id: platformDailyReports.id });
    if (!resetRetry) return { status: "in_progress" as const, reportDate: local.date };
  }

  const overview = await getPlatformMonitoringOverview(7);
  const reportDate = local.date;
  const payload = { message: formatPlatformReport(overview, reportDate), generatedAt: now.toISOString() };
  const [report] = force
    ? await db.insert(platformDailyReports).values({
      reportDate,
      payload,
      deliveryStatus: "pending",
      deliveryError: null,
      attempts: 0,
      nextAttemptAt: now,
      sentAt: null,
      createdAt: now,
    }).onConflictDoUpdate({
      target: platformDailyReports.reportDate,
      set: {
        payload,
        deliveryStatus: "pending",
        deliveryError: null,
        attempts: 0,
        nextAttemptAt: now,
        sentAt: null,
        createdAt: now,
      },
    }).returning()
    : existing
      ? await db.update(platformDailyReports).set({ payload })
        .where(and(
          eq(platformDailyReports.id, existing.id),
          eq(platformDailyReports.deliveryStatus, "pending"),
        )).returning()
      : await db.insert(platformDailyReports).values({
        reportDate,
        payload,
        deliveryStatus: "pending",
        nextAttemptAt: now,
        createdAt: now,
      }).onConflictDoNothing({ target: platformDailyReports.reportDate }).returning();

  const [reportToSend] = report
    ? [report]
    : await db.select().from(platformDailyReports).where(eq(platformDailyReports.reportDate, local.date)).limit(1);
  if (!reportToSend) throw new Error("Le rapport plateforme n’a pas pu être enregistré.");

  const { chatId } = resolvePlatformTelegramDestination();
  const configurationIssues = getTelegramConfigurationIssues({ kind: "platform" });
  if (configurationIssues.length || !chatId) {
    const errorText = configurationIssues.map((issue) =>
      `${issue.code}: ${issue.message} Source: ${issue.source}.`,
    ).join(" ") || "PLATFORM_CHAT_ID_MISSING: destination Telegram absente.";
    await db.update(platformDailyReports).set({
      deliveryStatus: "pending",
      deliveryError: errorText,
      nextAttemptAt: new Date(now.getTime() + 4 * 60_000),
    }).where(and(
      eq(platformDailyReports.id, reportToSend.id),
      eq(platformDailyReports.deliveryStatus, "pending"),
    ));
    console.warn("[platform-monitoring] daily report waiting for Telegram configuration", {
      reportDate: local.date,
      configurationIssues,
    });
    return {
      status: "retry_pending" as const,
      reportDate: local.date,
      attempt: reportToSend.attempts,
      error: errorText,
      telegram: { ok: false as const, error_code: null, description: errorText },
      configurationIssues,
    };
  }

  const [claimedReport] = await db.update(platformDailyReports).set({
    nextAttemptAt: new Date(now.getTime() + 2 * 60_000),
  }).where(and(
    eq(platformDailyReports.id, reportToSend.id),
    eq(platformDailyReports.deliveryStatus, "pending"),
    lte(platformDailyReports.nextAttemptAt, now),
  )).returning({ id: platformDailyReports.id });
  if (!claimedReport) return { status: "in_progress" as const, reportDate };

  const attempt = reportToSend.attempts + 1;
  try {
    const message = reportToSend.payload.message;
    if (typeof message !== "string") throw new Error("Le contenu du rapport plateforme est invalide.");
    const telegram = await sendTelegramMessage(chatId, message);
    await db.update(platformDailyReports).set({
      deliveryStatus: "sent",
      deliveryError: null,
      attempts: attempt,
      sentAt: now,
      nextAttemptAt: now,
    }).where(eq(platformDailyReports.id, reportToSend.id));
    await db.insert(platformHealthState).values({
      id: GLOBAL_HEALTH_ID,
      lastReportAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: platformHealthState.id,
      set: { lastReportAt: now, updatedAt: now },
    });
    console.info("[platform-monitoring] daily report sent", { reportDate, attempt });
    return { status: "sent" as const, reportDate, attempt, telegram };
  } catch (error) {
    const errorText = error instanceof Error ? error.message.slice(0, 300) : "Erreur d’envoi inconnue.";
    const failed = attempt >= 8;
    const retryAfterSeconds = error instanceof TelegramApiError
      ? error.retryAfterSeconds
      : null;
    const retryDelayMs = retryAfterSeconds === null ? 4 * 60_000 : retryAfterSeconds * 1000;
    await db.update(platformDailyReports).set({
      deliveryStatus: failed ? "failed" : "pending",
      deliveryError: errorText,
      attempts: attempt,
      nextAttemptAt: new Date(now.getTime() + retryDelayMs),
    }).where(eq(platformDailyReports.id, reportToSend.id));
    console.error("[platform-monitoring] daily report delivery failed", { reportDate, attempt, error: errorText });
    return {
      status: failed ? "failed" as const : "retry_pending" as const,
      reportDate,
      attempt,
      error: errorText,
      telegram: telegramApiFailure(error),
      configurationIssues,
    };
  }
}

export async function notifyPlatformIncidentAction(input: {
  code: string;
  route: string;
  status: "acknowledged" | "resolved";
  actor: string;
}) {
  const { chatId } = resolvePlatformTelegramDestination();
  if (!chatId || !isTelegramBotConfigured()) return false;
  const action = input.status === "resolved" ? "résolu" : "acquitté";
  await sendTelegramMessage(
    chatId,
    `✅ E-Links · Incident ${action}\nCode : ${input.code}\nRoute : ${input.route}\nAction par : ${input.actor}`,
  );
  return true;
}
