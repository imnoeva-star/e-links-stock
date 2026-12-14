import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { clearPlatformSession, createSession, verifySignupCode, validateSessionConfiguration } from "@/lib/auth";
import { db } from "@/lib/db";
import { pendingSignups, shopMemberships, shopSettings, shopSubscriptions, shops, users } from "@/lib/db/schema";
import { SUBSCRIPTION_GRACE_DAYS, SUBSCRIPTION_TRIAL_DAYS } from "@/lib/subscriptions";
import { signupVerificationSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = signupVerificationSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Saisissez l’adresse e-mail et le code à six chiffres." }, { status: 422 });
    }
    validateSessionConfiguration();
    const { email, code } = parsed.data;
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${email}, 72840271))`);
      const [pending] = await tx.select().from(pendingSignups)
        .where(eq(pendingSignups.email, email)).limit(1);
      if (!pending) return { error: "Aucune demande en attente pour cette adresse. Recommencez l’inscription." };
      if (pending.expiresAt <= new Date()) {
        await tx.delete(pendingSignups).where(eq(pendingSignups.id, pending.id));
        return { error: "Ce code a expiré. Demandez un nouveau code." };
      }
      if (pending.attempts >= 5) {
        return { error: "Trop de tentatives. Demandez un nouveau code après une minute." };
      }
      if (!verifySignupCode(email, code, pending.codeHash)) {
        await tx.update(pendingSignups)
          .set({ attempts: pending.attempts + 1 })
          .where(eq(pendingSignups.id, pending.id));
        return { error: "Code incorrect." };
      }

      const [existingUser] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.email, email)).limit(1);
      if (existingUser) {
        await tx.delete(pendingSignups).where(eq(pendingSignups.id, pending.id));
        return { error: "Cette adresse e-mail possède déjà un compte. Connectez-vous plutôt." };
      }

      const [shop] = await tx.insert(shops).values({
        name: pending.shopName,
        currency: pending.currency,
        timezone: pending.timezone,
      }).returning({ id: shops.id });
      const [user] = await tx.insert(users).values({
        email: pending.email,
        fullName: pending.fullName,
        passwordHash: pending.passwordHash,
      }).returning({ id: users.id });
      await tx.insert(shopMemberships).values({ shopId: shop.id, userId: user.id, role: "admin" });
      await tx.insert(shopSettings).values({ shopId: shop.id });
      await tx.insert(shopSubscriptions).values({
        shopId: shop.id,
        planName: "Essai gratuit",
        status: "trialing",
        startsAt: new Date(),
        expiresAt: new Date(Date.now() + SUBSCRIPTION_TRIAL_DAYS * 86400000),
        graceDays: SUBSCRIPTION_GRACE_DAYS,
        notes: "Essai offert à la création du compte.",
        createdByUserId: user.id,
      });
      await tx.delete(pendingSignups).where(eq(pendingSignups.id, pending.id));
      return { userId: user.id, shopId: shop.id };
    });

    if ("error" in result) return NextResponse.json({ error: result.error }, { status: 422 });
    await clearPlatformSession();
    await createSession(result.userId, result.shopId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
