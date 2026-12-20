import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { pushSubscriptions } from "@/lib/db/schema";
import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/validation";
import { getWebPushPublicConfig, sendSubscriptionConfirmation } from "@/lib/web-push";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });
    const config = getWebPushPublicConfig();
    return NextResponse.json({
      ...config,
      vapidSubjectConfigured: Boolean(process.env.VAPID_SUBJECT?.trim()),
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });
    if (!getWebPushPublicConfig().configured) {
      return NextResponse.json({ error: "Web Push n’est pas encore configuré sur le serveur." }, { status: 503 });
    }

    const parsed = pushSubscriptionSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Abonnement Web Push invalide." }, { status: 422 });
    const { endpoint, keys } = parsed.data;
    const [created] = await db.insert(pushSubscriptions).values({
      shopId: session.shopId,
      userId: session.userId,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      updatedAt: new Date(),
    }).onConflictDoNothing().returning({ id: pushSubscriptions.id });
    if (!created) {
      await db.update(pushSubscriptions).set({
        p256dh: keys.p256dh,
        auth: keys.auth,
        updatedAt: new Date(),
      }).where(and(
        eq(pushSubscriptions.shopId, session.shopId),
        eq(pushSubscriptions.userId, session.userId),
        eq(pushSubscriptions.endpoint, endpoint),
      ));
      return NextResponse.json({ subscribed: true });
    }

    const confirmation = await sendSubscriptionConfirmation({
      shopId: session.shopId,
      userId: session.userId,
      endpoint,
    });
    return NextResponse.json({
      subscribed: true,
      confirmationNotification: confirmation.status,
      ...(confirmation.status === "failed" ? { warning: confirmation.error } : {}),
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });

    const parsed = pushUnsubscribeSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Abonnement Web Push invalide." }, { status: 422 });
    await db.delete(pushSubscriptions).where(and(
      eq(pushSubscriptions.shopId, session.shopId),
      eq(pushSubscriptions.userId, session.userId),
      eq(pushSubscriptions.endpoint, parsed.data.endpoint),
    ));
    return NextResponse.json({ subscribed: false });
  } catch (error) {
    return handleApiError(error, request);
  }
}
