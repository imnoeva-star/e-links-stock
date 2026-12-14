import { asc, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getPlatformSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { shopMemberships, shopSubscriptions, shops, users } from "@/lib/db/schema";
import { getSubscriptionAccess, SUBSCRIPTION_GRACE_DAYS } from "@/lib/subscriptions";
import { platformSubscriptionUpdateSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });

    const [shopRows, owners, subscriptions] = await Promise.all([
      db.select({
        id: shops.id,
        name: shops.name,
        currency: shops.currency,
        timezone: shops.timezone,
        active: shops.active,
        createdAt: shops.createdAt,
      }).from(shops).orderBy(desc(shops.createdAt)),
      db.selectDistinctOn([shopMemberships.shopId], {
        shopId: shopMemberships.shopId,
        fullName: users.fullName,
        email: users.email,
      }).from(shopMemberships)
        .innerJoin(users, eq(users.id, shopMemberships.userId))
        .where(eq(shopMemberships.role, "admin"))
        .orderBy(shopMemberships.shopId, asc(shopMemberships.createdAt)),
      db.selectDistinctOn([shopSubscriptions.shopId], {
        id: shopSubscriptions.id,
        shopId: shopSubscriptions.shopId,
        planName: shopSubscriptions.planName,
        status: shopSubscriptions.status,
        startsAt: shopSubscriptions.startsAt,
        expiresAt: shopSubscriptions.expiresAt,
        graceDays: shopSubscriptions.graceDays,
        notes: shopSubscriptions.notes,
        createdAt: shopSubscriptions.createdAt,
      }).from(shopSubscriptions).orderBy(shopSubscriptions.shopId, desc(shopSubscriptions.createdAt)),
    ]);

    const ownerByShop = new Map<string, (typeof owners)[number]>();
    for (const owner of owners) if (!ownerByShop.has(owner.shopId)) ownerByShop.set(owner.shopId, owner);
    const subscriptionByShop = new Map<string, (typeof subscriptions)[number]>();
    for (const subscription of subscriptions) {
      if (!subscriptionByShop.has(subscription.shopId)) subscriptionByShop.set(subscription.shopId, subscription);
    }

    const result = shopRows.map((shop) => {
      const owner = ownerByShop.get(shop.id);
      const subscription = subscriptionByShop.get(shop.id);
      const access = subscription ? getSubscriptionAccess(subscription) : null;
      return {
        ...shop,
        ownerName: owner?.fullName ?? "Propriétaire indisponible",
        ownerEmail: owner?.email ?? "",
        subscription: subscription ? {
          ...subscription,
          effectiveStatus: shop.active ? access?.effectiveStatus ?? "expired" : "suspended",
          accessAllowed: shop.active && Boolean(access?.allowed),
          graceEndsAt: access?.graceEndsAt,
        } : null,
      };
    });

    return NextResponse.json({ shops: result });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getPlatformSession();
    if (!session) return NextResponse.json({ error: "Accès super-admin requis." }, { status: 403 });
    const parsed = platformSubscriptionUpdateSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Paramètres d’abonnement invalides.", details: parsed.error.flatten() }, { status: 422 });
    }

    const input = parsed.data;
    const [shop] = await db.select({ id: shops.id }).from(shops)
      .where(eq(shops.id, input.shopId)).limit(1);
    if (!shop) return NextResponse.json({ error: "Boutique introuvable." }, { status: 404 });

    await db.transaction(async (tx) => {
      await tx.insert(shopSubscriptions).values({
        shopId: input.shopId,
        planName: input.planName,
        status: input.status,
        startsAt: new Date(),
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        graceDays: SUBSCRIPTION_GRACE_DAYS,
        notes: input.notes || null,
        createdByUserId: session.userId,
      });
      if (input.status === "suspended") {
        await tx.update(shops).set({ active: false }).where(eq(shops.id, input.shopId));
      } else if (input.status === "trialing" || input.status === "active" || input.status === "past_due") {
        await tx.update(shops).set({ active: true }).where(eq(shops.id, input.shopId));
      }
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
