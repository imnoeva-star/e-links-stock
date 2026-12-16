import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getPlatformSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { platformIncidents } from "@/lib/db/schema";
import {
  getPlatformMonitoringOverview,
  notifyPlatformIncidentAction,
  processPlatformDailyReport,
  sendPlatformDailyReportTest,
} from "@/lib/platform-monitoring";
import {
  platformIncidentUpdateSchema,
  platformMonitoringActionSchema,
} from "@/lib/validation";

export const runtime = "nodejs";

function getPeriodDays(request: Request) {
  const period = new URL(request.url).searchParams.get("period") ?? "30";
  if (period !== "7" && period !== "30" && period !== "90") return null;
  return Number(period);
}

export async function GET(request: Request) {
  try {
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const days = getPeriodDays(request);
    if (!days) return NextResponse.json({ error: "Période d’analyse invalide." }, { status: 422 });
    const monitoring = await getPlatformMonitoringOverview(days);
    return NextResponse.json(monitoring);
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const parsed = platformMonitoringActionSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Action de surveillance invalide." }, { status: 422 });
    if (parsed.data.action === "send_test_report") {
      const result = await sendPlatformDailyReportTest();
      return NextResponse.json(result, {
        status: result.telegram.ok ? 200 : result.configurationIssues.length ? 503 : 502,
      });
    }
    const report = await processPlatformDailyReport(new Date(), true);
    return NextResponse.json({ report });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const parsed = platformIncidentUpdateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Modification d’incident invalide." }, { status: 422 });

    const now = new Date();
    const [incident] = await db.update(platformIncidents).set({
      status: parsed.data.status,
      resolvedAt: parsed.data.status === "resolved" ? now : null,
      updatedAt: now,
    }).where(eq(platformIncidents.id, parsed.data.incidentId)).returning({
      code: platformIncidents.code,
      route: platformIncidents.route,
      status: platformIncidents.status,
    });
    if (!incident) return NextResponse.json({ error: "Incident introuvable." }, { status: 404 });

    let telegramNotified = false;
    let telegramError: string | null = null;
    try {
      telegramNotified = await notifyPlatformIncidentAction({
        code: incident.code,
        route: incident.route,
        status: parsed.data.status,
        actor: "Dashboard super-admin",
      });
    } catch (error) {
      telegramError = error instanceof Error ? error.message : "Notification Telegram non envoyée.";
      console.error("[platform-monitoring] incident action notification failed", {
        incidentId: parsed.data.incidentId,
        error: telegramError,
      });
    }

    return NextResponse.json({ incident, telegramNotified, telegramError });
  } catch (error) {
    return handleApiError(error, request);
  }
}
