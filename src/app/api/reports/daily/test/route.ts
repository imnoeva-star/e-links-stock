import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { buildDailyShopReport, formatDailyShopReport } from "@/lib/reports";
import {
  getTelegramConfigurationIssues,
  sendTelegramMessage,
  telegramApiFailure,
  TelegramApiError,
} from "@/lib/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") {
      return NextResponse.json({ error: "Test réservé à l'Admin de la boutique." }, { status: 403 });
    }

    const generated = await buildDailyShopReport(session.shopId);
    if (!generated) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });

    const chatId = generated.shop.telegramChatId?.trim();
    const configurationIssues = getTelegramConfigurationIssues({
      kind: "shop",
      chatId,
    });
    if (configurationIssues.length || !chatId) {
      const telegram = {
        ok: false as const,
        error_code: null,
        description: configurationIssues.map((issue) =>
          `${issue.code}: ${issue.message} Source: ${issue.source}.`,
        ).join(" "),
      };
      return NextResponse.json({
        reportDate: generated.reportDate,
        telegram,
        configurationIssues,
      }, { status: 503 });
    }

    const messages = formatDailyShopReport(generated.payload);
    const results = [];
    for (const [index, message] of messages.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1100));
      try {
        results.push(await sendTelegramMessage(chatId, message));
      } catch (error) {
        const telegram = telegramApiFailure(error);
        console.error("[telegram] shop report test failed", {
          shopId: session.shopId,
          reportDate: generated.reportDate,
          part: index + 1,
          error: telegram.description,
        });
        return NextResponse.json({
          reportDate: generated.reportDate,
          telegram,
          failedPart: index + 1,
          sentParts: results.length,
          configurationIssues,
        }, { status: error instanceof TelegramApiError ? error.statusCode : 502 });
      }
    }

    return NextResponse.json({
      reportDate: generated.reportDate,
      telegram: { ok: true, results },
      configurationIssues,
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
