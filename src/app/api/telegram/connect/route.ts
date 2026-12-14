import { NextResponse } from "next/server";
import { assertSameOrigin, getPublicOrigin, handleApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { configureTelegramWebhook, getTelegramBot, TelegramApiError } from "@/lib/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Configuration réservée à l'Admin." }, { status: 403 });

    const publicOrigin = new URL(getPublicOrigin(request));
    if (publicOrigin.protocol !== "https:") {
      return NextResponse.json({ error: "Une URL publique HTTPS est nécessaire pour activer le bot Telegram." }, { status: 503 });
    }

    const bot = await getTelegramBot();
    if (!bot.username || !/^[A-Za-z0-9_]{5,32}$/.test(bot.username)) {
      return NextResponse.json({ error: "Le compte Telegram n'a pas de nom de bot valide." }, { status: 502 });
    }

    const webhookUrl = new URL("/api/telegram/webhook", publicOrigin).toString();
    await configureTelegramWebhook(webhookUrl);
    console.info("[telegram] webhook registered", { host: publicOrigin.host, botUsername: bot.username });

    return NextResponse.json({
      botUsername: bot.username,
      link: `https://t.me/${bot.username}?start=connect`,
    });
  } catch (error) {
    if (error instanceof TelegramApiError) {
      console.error("[telegram] webhook registration failed", { error: error.message });
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return handleApiError(error, request);
  }
}
