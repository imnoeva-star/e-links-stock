import { count, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { createSession, hashPassword, validateSessionConfiguration } from "@/lib/auth";
import { db } from "@/lib/db";
import { shopMemberships, shopSettings, shops, users } from "@/lib/db/schema";
import { setupSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET() {
  try {
    const [{ value }] = await db.select({ value: count() }).from(shops);
    return NextResponse.json({ setupRequired: value === 0 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = setupSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Vérifiez les informations saisies.", details: parsed.error.flatten() }, { status: 422 });
    }

    const input = parsed.data;
    try {
      new Intl.DateTimeFormat("fr-FR", { timeZone: input.timezone });
    } catch {
      return NextResponse.json({ error: "Fuseau horaire inconnu." }, { status: 422 });
    }
    validateSessionConfiguration();
    const passwordHash = await hashPassword(input.password);
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(72840271)`);
      const [{ value }] = await tx.select({ value: count() }).from(shops);
      if (value > 0) return null;

      const [shop] = await tx.insert(shops).values({
        name: input.shopName,
        currency: input.currency,
        timezone: input.timezone,
      }).returning({ id: shops.id });
      const [user] = await tx.insert(users).values({
        email: input.email,
        fullName: input.fullName,
        passwordHash,
      }).returning({ id: users.id });
      await tx.insert(shopMemberships).values({ shopId: shop.id, userId: user.id, role: "admin" });
      await tx.insert(shopSettings).values({ shopId: shop.id });
      return { shopId: shop.id, userId: user.id };
    });

    if (!result) return NextResponse.json({ error: "La configuration initiale est déjà terminée." }, { status: 409 });
    await createSession(result.userId, result.shopId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
