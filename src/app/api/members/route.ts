import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession, hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { shopMemberships, users } from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import { memberCreateSchema, memberUpdateSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'Admin." }, { status: 403 });
    const members = await db.select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      role: shopMemberships.role,
      active: shopMemberships.active,
    }).from(shopMemberships)
      .innerJoin(users, eq(users.id, shopMemberships.userId))
      .where(eq(shopMemberships.shopId, session.shopId));
    return NextResponse.json({ members });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Gestion des comptes réservée à l'Admin." }, { status: 403 });
    const parsed = memberCreateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Informations du compte invalides.", details: parsed.error.flatten() }, { status: 422 });

    const input = parsed.data;
    const passwordHash = await hashPassword(input.password);
    const member = await db.transaction(async (tx) => {
      const [existing] = await tx.select({
        id: users.id,
        fullName: users.fullName,
        email: users.email,
      }).from(users).where(eq(users.email, input.email)).limit(1);
      const user = existing ?? (await tx.insert(users).values({
        email: input.email,
        fullName: input.fullName,
        passwordHash,
      }).returning({ id: users.id, fullName: users.fullName, email: users.email }))[0];
      const [existingMembership] = await tx.select({ id: shopMemberships.id }).from(shopMemberships)
        .where(and(eq(shopMemberships.shopId, session.shopId), eq(shopMemberships.userId, user.id)))
        .limit(1);
      if (existingMembership) return null;
      await tx.insert(shopMemberships).values({
        shopId: session.shopId,
        userId: user.id,
        role: input.role,
      });
      return { ...user, role: input.role, active: true };
    });
    if (!member) return NextResponse.json({ error: "Cette adresse e-mail est déjà utilisée." }, { status: 409 });
    await recordPlatformActivity(session.shopId, "adminActions");
    return NextResponse.json({ member }, { status: 201 });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Gestion des comptes réservée à l'Admin." }, { status: 403 });
    const parsed = memberUpdateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Modification du compte invalide." }, { status: 422 });
    const input = parsed.data;
    if (input.userId === session.userId && input.active === false) {
      return NextResponse.json({ error: "Vous ne pouvez pas désactiver votre propre compte." }, { status: 409 });
    }
    const changes: { active?: boolean; role?: "admin" | "vendor" } = {};
    if (typeof input.active === "boolean") changes.active = input.active;
    if (input.role) changes.role = input.role;
    const updated = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${session.shopId}, 0))`);
      const [current] = await tx.select({
        role: shopMemberships.role,
        active: shopMemberships.active,
      }).from(shopMemberships).where(and(
        eq(shopMemberships.shopId, session.shopId),
        eq(shopMemberships.userId, input.userId),
      )).limit(1);
      if (!current) return "missing";
      const removesAdmin = current.role === "admin" &&
        ((input.active === false && current.active) || input.role === "vendor");
      if (removesAdmin) {
        const admins = await tx.select({ userId: shopMemberships.userId }).from(shopMemberships)
          .where(and(
            eq(shopMemberships.shopId, session.shopId),
            eq(shopMemberships.role, "admin"),
            eq(shopMemberships.active, true),
          ));
        if (admins.length <= 1) return "last-admin";
      }
      await tx.update(shopMemberships).set(changes).where(and(
        eq(shopMemberships.shopId, session.shopId),
        eq(shopMemberships.userId, input.userId),
      ));
      return "updated";
    });
    if (updated === "missing") return NextResponse.json({ error: "Compte introuvable dans cette boutique." }, { status: 404 });
    if (updated === "last-admin") return NextResponse.json({ error: "La boutique doit conserver au moins un Admin actif." }, { status: 409 });
    await recordPlatformActivity(session.shopId, "adminActions");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
