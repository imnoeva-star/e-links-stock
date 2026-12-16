import { randomInt } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { hashPassword, hashSignupCode, validateSessionConfiguration } from "@/lib/auth";
import { EmailDeliveryError, sendSignupVerificationEmail } from "@/lib/email";
import { db } from "@/lib/db";
import { pendingSignups, users } from "@/lib/db/schema";
import { signupSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = signupSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Vérifiez les informations saisies.", details: parsed.error.flatten() }, { status: 422 });
    }

    const apiKeyConfigured = Boolean(process.env.RESEND_API_KEY?.trim());
    const fromConfigured = Boolean(process.env.EMAIL_FROM?.trim());
    if (!apiKeyConfigured || !fromConfigured) {
      console.error("[signup] email sending skipped", {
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

    const input = parsed.data;
    try {
      new Intl.DateTimeFormat("fr-FR", { timeZone: input.timezone });
    } catch {
      return NextResponse.json({ error: "Fuseau horaire inconnu." }, { status: 422 });
    }

    validateSessionConfiguration();
    const passwordHash = await hashPassword(input.password);
    const code = randomInt(0, 1000000).toString().padStart(6, "0");
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.email}, 72840271))`);

      const [existingUser] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.email, input.email)).limit(1);
      if (existingUser) return "registered";

      const [pending] = await tx.select({
        id: pendingSignups.id,
        sendAvailableAt: pendingSignups.sendAvailableAt,
      }).from(pendingSignups).where(eq(pendingSignups.email, input.email)).limit(1);
      if (pending && pending.sendAvailableAt > now) return "throttled";

      const values = {
        email: input.email,
        fullName: input.fullName,
        shopName: input.shopName,
        passwordHash,
        currency: input.currency,
        timezone: input.timezone,
        codeHash: hashSignupCode(input.email, code),
        expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        sendAvailableAt: new Date(now.getTime() + 60 * 1000),
        attempts: 0,
        createdAt: now,
      };
      if (pending) {
        await tx.update(pendingSignups).set(values).where(eq(pendingSignups.id, pending.id));
      } else {
        await tx.insert(pendingSignups).values(values);
      }
      return "sent";
    });

    if (result === "registered") {
      console.info("[signup] email sending skipped", { reason: "email_already_registered" });
      return NextResponse.json({ error: "Cette adresse e-mail possède déjà un compte. Connectez-vous plutôt." }, { status: 409 });
    }
    if (result === "throttled") {
      console.info("[signup] email sending skipped", { reason: "signup_throttled" });
      return NextResponse.json({ error: "Un code vient d’être envoyé. Attendez une minute avant de demander un nouvel envoi." }, { status: 429 });
    }

    try {
      const delivery = await sendSignupVerificationEmail(input.email, code);
      return NextResponse.json({
        verificationRequired: true,
        deliveryMode: delivery.mode,
      }, { status: 202 });
    } catch (error) {
      if (!(error instanceof EmailDeliveryError)) throw error;
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
  } catch (error) {
    return handleApiError(error, request);
  }
}
