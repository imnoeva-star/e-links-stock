import { and, eq } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getPublicOrigin, handleApiError } from "@/lib/api";
import { db } from "@/lib/db";
import { dailyReports, shopSettings, shops } from "@/lib/db/schema";
import { drainTelegramOutbox } from "@/lib/telegram";

export const runtime = "nodejs";

function isAuthorized(request: Request, secret: string) {
  const authorization = request.headers.get("authorization") ?? "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBuffer = Buffer.from(secret);
  const providedBuffer = Buffer.from(provided);
  return expectedBuffer.length === providedBuffer.length && timingSafeEqual(expectedBuffer, providedBuffer);
}

function localParts(date: Date, timezone: string) {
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

export async function POST(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret) return NextResponse.json({ error: "CRON_SECRET n'est pas configuré." }, { status: 503 });
    if (!isAuthorized(request, secret)) return NextResponse.json({ error: "Accès refusé." }, { status: 401 });

    const now = new Date();
    const shopsToCheck = await db.select({
      shopId: shops.id,
      timezone: shops.timezone,
      reportTime: shopSettings.reportTime,
    }).from(shops)
      .innerJoin(shopSettings, eq(shopSettings.shopId, shops.id))
      .where(eq(shops.active, true));

    const origin = getPublicOrigin(request);
    let reportsQueued = 0;
    for (const shop of shopsToCheck) {
      try {
        const local = localParts(now, shop.timezone);
        const [existingReport] = await db.select({ scheduledAt: dailyReports.scheduledAt })
          .from(dailyReports)
          .where(and(
            eq(dailyReports.shopId, shop.shopId),
            eq(dailyReports.reportDate, local.date),
          )).limit(1);
        if (local.time >= shop.reportTime && !existingReport?.scheduledAt) {
          const response = await fetch(`${origin}/api/reports/daily`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-e-links-cron": secret,
            },
            body: JSON.stringify({ shopId: shop.shopId }),
            signal: AbortSignal.timeout(25_000),
            cache: "no-store",
          });
          if (!response.ok) {
            console.error("[cron] scheduled daily report failed", { shopId: shop.shopId, status: response.status });
          } else {
            reportsQueued += 1;
          }
        }
        await drainTelegramOutbox(shop.shopId, 20);
      } catch (error) {
        console.error("Scheduled shop processing failed", {
          shopId: shop.shopId,
          error: error instanceof Error ? error.message : "Erreur inconnue.",
        });
      }
    }

    console.info("[cron] processing complete", { reportsQueued, shopsChecked: shopsToCheck.length });
    return NextResponse.json({ ok: true, reportsQueued, shopsChecked: shopsToCheck.length });
  } catch (error) {
    return handleApiError(error);
  }
}
