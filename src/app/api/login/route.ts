import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { clearPlatformSession, createSession, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { shopMemberships, shopSubscriptions, shops, users } from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { getSubscriptionAccess } from "@/lib/subscriptions";
import { loginSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = loginSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Adresse e-mail ou mot de passe invalide." }, { status: 422 });

    const input = parsed.data;
    const memberships = await db
      .select({
        userId: users.id,
        fullName: users.fullName,
        passwordHash: users.passwordHash,
        shopId: shops.id,
        shopName: shops.name,
        role: shopMemberships.role,
      })
      .from(users)
      .innerJoin(shopMemberships, eq(shopMemberships.userId, users.id))
      .innerJoin(shops, eq(shops.id, shopMemberships.shopId))
      .where(and(
        eq(users.email, input.email),
        eq(users.active, true),
        eq(shopMemberships.active, true),
        eq(shops.active, true),
      ));

    const membership = input.shopId
      ? memberships.find((item) => item.shopId === input.shopId)
      : memberships.length === 1 ? memberships[0] : undefined;
    const account = memberships[0];
    if (!account || !(await verifyPassword(input.password, account.passwordHash))) {
      return NextResponse.json({ error: "Adresse e-mail, mot de passe ou boutique invalide." }, { status: 401 });
    }
    if (!input.shopId && memberships.length > 1) {
      return NextResponse.json({
        chooseShop: true,
        shops: memberships.map(({ shopId, shopName }) => ({ shopId, name: shopName })),
      });
    }
    if (!membership) return NextResponse.json({ error: "Boutique invalide pour ce compte." }, { status: 401 });

    const [subscription] = await db.select({
      status: shopSubscriptions.status,
      startsAt: shopSubscriptions.startsAt,
      expiresAt: shopSubscriptions.expiresAt,
      graceDays: shopSubscriptions.graceDays,
    }).from(shopSubscriptions)
      .where(eq(shopSubscriptions.shopId, membership.shopId))
      .orderBy(desc(shopSubscriptions.createdAt))
      .limit(1);
    if (!subscription || !getSubscriptionAccess(subscription).allowed) {
      return NextResponse.json({
        error: "L’abonnement de cette boutique a expiré ou a été suspendu. Contactez E-Links pour rétablir l’accès.",
      }, { status: 402 });
    }

    await clearPlatformSession();
    await createSession(membership.userId, membership.shopId);
    await recordPlatformActivity(membership.shopId, "logins");
    return NextResponse.json({
      session: { userId: membership.userId, shopId: membership.shopId, fullName: membership.fullName, role: membership.role },
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
