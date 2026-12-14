import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { clearTenantSession, createPlatformSession, isPlatformAdminEmail, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { loginSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const parsed = loginSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      return NextResponse.json({ error: "Adresse e-mail ou mot de passe invalide." }, { status: 422 });
    }

    const { email, password } = parsed.data;
    if (!isPlatformAdminEmail(email)) {
      return NextResponse.json({ error: "Accès plateforme refusé." }, { status: 401 });
    }
    const [user] = await db.select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
    }).from(users).where(and(eq(users.email, email), eq(users.active, true))).limit(1);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return NextResponse.json({ error: "Adresse e-mail ou mot de passe invalide." }, { status: 401 });
    }

    await clearTenantSession();
    await createPlatformSession(user.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, request);
  }
}
