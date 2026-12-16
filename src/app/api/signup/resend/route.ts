import { randomInt } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { hashSignupCode } from "@/lib/auth";
import { EmailDeliveryError, sendSignupVerificationEmail } from "@/lib/email";
import { db } from "@/lib/db";
import { pendingSignups } from "@/lib/db/schema";
import { signupResendSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = signupResendSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Adresse e-mail invalide." }, { status: 422 });
    }

    const apiKeyConfigured = Boolean(process.env.RESEND_API_KEY?.trim());
    const fromConfigured = Boolean(process.env.EMAIL_FROM?.trim());
    if (!apiKeyConfigured || !fromConfigured) {
      console.error("[signup-resend] sending skipped", {
        reason: "missing_configuration",
        apiKeyConfigured,
        fromConfigured,
      });
      const missing = [
        ...(!apiKeyConfigured ? ["RESEND_API_KEY"] : []),
        ...(!fromConfigured ? ["EMAIL_FROM"] : []),
      ];
      return NextResponse.json({
        error: `Envoi bloqué : configurez ${missing.join(" et ")} dans les variables Render.`,
      }, { status: 503 });
    }

    const email = parsed.data.email;
    const code = randomInt(0, 1000000).toString().padStart(6, "0");
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${email}, 72840271))`);

      const [pending] = await tx.select({
        id: pendingSignups.id,
        sendAvailableAt: pendingSignups.sendAvailableAt,
      }).from(pendingSignups).where(eq(pendingSignups.email, email)).limit(1);
      if (!pending) return "missing";
      if (pending.sendAvailableAt > now) return "throttled";

      await tx.update(pendingSignups).set({
        codeHash: hashSignupCode(email, code),
        expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        sendAvailableAt: new Date(now.getTime() + 60 * 1000),
        attempts: 0,
      }).where(eq(pendingSignups.id, pending.id));
      return "sent";
    });

    if (result === "missing") {
      console.info("[signup-resend] sending skipped", { reason: "pending_signup_not_found" });
      return NextResponse.json({ error: "Demande de création introuvable ou expirée. Recommencez l’inscription." }, { status: 404 });
    }
    if (result === "throttled") {
      console.info("[signup-resend] sending skipped", { reason: "resend_throttled" });
      return NextResponse.json({ error: "Attendez une minute avant de demander un nouveau code." }, { status: 429 });
    }

    try {
      const delivery = await sendSignupVerificationEmail(email, code);
      return NextResponse.json({ ok: true, deliveryMode: delivery.mode });
    } catch (error) {
      if (!(error instanceof EmailDeliveryError)) throw error;
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
  } catch (error) {
    return handleApiError(error, request);
  }
}
