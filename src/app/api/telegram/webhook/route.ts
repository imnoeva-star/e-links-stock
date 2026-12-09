import { NextResponse } from "next/server";
import { sendTelegramMessage, verifyTelegramWebhookSecret } from "@/lib/telegram";

export const runtime = "nodejs";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) {
    console.warn("[telegram] webhook rejected", { reason: "bot_token_missing" });
    return NextResponse.json({ error: "Bot Telegram non configuré." }, { status: 503 });
  }
  if (!verifyTelegramWebhookSecret(request.headers.get("x-telegram-bot-api-secret-token"))) {
    console.warn("[telegram] webhook rejected", { reason: "invalid_secret" });
    return NextResponse.json({ error: "Accès refusé." }, { status: 401 });
  }

  const update: unknown = await request.json().catch(() => null);
  if (!isRecord(update) || !isRecord(update.message)) {
    return NextResponse.json({ ok: true });
  }

  const message = update.message;
  const chat = message.chat;
  if (!isRecord(chat) || typeof chat.id !== "number" || !Number.isSafeInteger(chat.id)) {
    console.warn("[telegram] webhook update ignored", { reason: "invalid_chat_id" });
    return NextResponse.json({ ok: true });
  }

  const text = typeof message.text === "string" ? message.text.trim() : "";
  const command = text.split(/\s+/, 1)[0]?.split("@", 1)[0]?.toLowerCase();
  if (command !== "/start" && command !== "/help") {
    return NextResponse.json({ ok: true });
  }

  const chatId = String(chat.id);
  const reply = [
    "👋 E-Links Gestion de stock",
    "",
    `Chat ID de cette conversation : ${chatId}`,
    "",
    "Pour lier ce chat à votre boutique :",
    "1. Copiez ce Chat ID.",
    "2. Dans E-Links > Paramètres, collez-le dans « Chat ID Telegram » et enregistrez.",
    "3. Cliquez sur « Tester Telegram » pour vérifier la connexion.",
    "",
    "Les alertes de vente et les rapports seront envoyés dans ce chat.",
  ].join("\n");

  try {
    await sendTelegramMessage(chatId, reply);
    console.info("[telegram] start command answered", {
      chatType: typeof chat.type === "string" ? chat.type : "unknown",
    });
  } catch (error) {
    console.error("[telegram] start command reply failed", {
      error: error instanceof Error ? error.message : "Erreur inconnue.",
    });
  }
  return NextResponse.json({ ok: true });
}
