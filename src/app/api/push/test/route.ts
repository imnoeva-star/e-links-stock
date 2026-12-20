import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { sendTestPushNotification } from "@/lib/web-push";
import { pushUnsubscribeSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l’Admin." }, { status: 403 });

    const parsed = pushUnsubscribeSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Abonnement Web Push invalide." }, { status: 422 });

    const result = await sendTestPushNotification({
      shopId: session.shopId,
      userId: session.userId,
      endpoint: parsed.data.endpoint,
    });
    if (result.status === "sent") {
      return NextResponse.json({
        ok: true,
        message: "Le service push a accepté la notification test. Vérifiez aussi les réglages de notifications et le mode Ne pas déranger de l’appareil.",
      });
    }
    if (result.status === "not_configured") {
      return NextResponse.json({ error: "La configuration VAPID du serveur est absente ou invalide." }, { status: 503 });
    }
    if (result.status === "no_subscription") {
      return NextResponse.json({ error: "Cet appareil n’est plus abonné. Désactivez puis réactivez les notifications." }, { status: 404 });
    }
    return NextResponse.json({
      error: `Erreur du service push${result.statusCode ? ` (HTTP ${result.statusCode})` : ""} : ${result.error}`,
    }, { status: 502 });
  } catch (error) {
    return handleApiError(error, request);
  }
}
