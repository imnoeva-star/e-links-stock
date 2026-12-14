import { randomInt } from "node:crypto";
import { desc, eq, gt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getPlatformSession, hashSignupCode } from "@/lib/auth";
import { EmailDeliveryError, sendSignupVerificationEmail } from "@/lib/email";
import { db } from "@/lib/db";
import { pendingSignups } from "@/lib/db/schema";
import { platformSignupResendSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const signups = await db.select({
      email: pendingSignups.email,
      fullName: pendingSignups.fullName,
      shopName: pendingSignups.shopName,
      expiresAt: pendingSignups.expiresAt,
      sendAvailableAt: pendingSignups.sendAvailableAt,
      attempts: pendingSignups.attempts,
      createdAt: pendingSignups.createdAt,
    }).from(pendingSignups)
      .where(gt(pendingSignups.expiresAt, new Date()))
      .orderBy(desc(pendingSignups.createdAt))
      .limit(100);
    return NextResponse.json({ signups });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const parsed = platformSignupResendSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Adresse e-mail invalide." }, { status: 422 });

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

    if (result === "missing") return NextResponse.json({ error: "Demande de création introuvable ou expirée." }, { status: 404 });
    if (result === "throttled") return NextResponse.json({ error: "Un code a déjà été renvoyé récemment. Patientez une minute." }, { status: 429 });
    try {
      await sendSignupVerificationEmail(email, code);
    } catch (error) {
      if (!(error instanceof EmailDeliveryError)) throw error;
      return NextResponse.json({ error: "Le code n’a pas pu être envoyé. Vérifiez la configuration Resend." }, { status: 503 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
