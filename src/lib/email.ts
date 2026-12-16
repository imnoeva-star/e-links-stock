import { z } from "zod";

export class EmailDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

export type SignupEmailDeliveryMode = "direct" | "resend_test";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function getDeliveryTarget(email: string) {
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new EmailDeliveryError("L’envoi e-mail n’est pas configuré : EMAIL_FROM est absent sur Render.");
  const senderAddress = from.match(/<([^<>]+)>/)?.[1] ?? from;
  if (!senderAddress.toLowerCase().endsWith("@resend.dev")) {
    return { to: email, mode: "direct" as const, redirected: false };
  }

  const testRecipient = process.env.RESEND_TEST_TO_EMAIL?.trim();
  const adminRecipients = (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim());
  const to = [testRecipient, ...adminRecipients].find((address) =>
    Boolean(address) && z.string().email().safeParse(address).success,
  );
  if (!to) {
    console.error("[signup-email] sending skipped", { reason: "resend_test_recipient_missing" });
    throw new EmailDeliveryError(
      "Resend est en mode test avec onboarding@resend.dev. Configurez RESEND_TEST_TO_EMAIL ou une adresse valide dans PLATFORM_ADMIN_EMAILS sur Render.",
    );
  }

  return { to, mode: "resend_test" as const, redirected: to.toLowerCase() !== email.toLowerCase() };
}

export async function sendSignupVerificationEmail(email: string, code: string) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) {
    console.error("[signup-email] sending skipped", {
      reason: "missing_configuration",
      apiKeyConfigured: Boolean(apiKey),
      fromConfigured: Boolean(from),
    });
    throw new EmailDeliveryError(
      "L’envoi du code est indisponible : vérifiez RESEND_API_KEY et EMAIL_FROM dans les variables Render.",
    );
  }
  const target = getDeliveryTarget(email);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    console.info("[signup-email] sending through Resend", {
      mode: target.mode,
      redirected: target.redirected,
    });
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [target.to],
        subject: `Code E-Links ${code} pour ${email}`,
        text: [
          `Le code de confirmation E-Links pour le compte propriétaire ${email} est : ${code}.`,
          "Ce code expire dans 10 minutes.",
          ...(target.redirected
            ? ["Cet e-mail a été redirigé vers la boîte de réception administrateur car l’expéditeur Resend est en mode test."]
            : []),
        ].join("\n\n"),
        html: [
          `<p>Le code de confirmation E-Links pour le compte propriétaire <strong>${escapeHtml(email)}</strong> est :</p>`,
          `<p style="font-size:28px;font-weight:700;letter-spacing:8px">${code}</p>`,
          "<p>Ce code expire dans 10 minutes.</p>",
          ...(target.redirected
            ? ["<p>Cet e-mail a été redirigé vers la boîte de réception administrateur car l’expéditeur Resend est en mode test.</p>"]
            : []),
        ].join(""),
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const details = typeof result === "object" && result !== null
        ? result as { name?: unknown; statusCode?: unknown; message?: unknown }
        : {};
      const providerMessage = typeof details.message === "string"
        ? details.message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]").slice(0, 200)
        : undefined;
      console.error("Signup verification email rejected by Resend", {
        status: response.status,
        providerCode: typeof details.name === "string"
          ? details.name.slice(0, 80)
          : typeof details.statusCode === "number" ? details.statusCode : undefined,
        providerMessage,
      });
      throw new EmailDeliveryError(
        `Resend a refusé le code (HTTP ${response.status}). Vérifiez RESEND_API_KEY, EMAIL_FROM et la destination configurée dans Render.`,
      );
    }
    const emailId = typeof result === "object" && result !== null && "id" in result &&
      typeof result.id === "string" ? result.id.slice(0, 80) : undefined;
    if (!emailId) {
      console.error("[signup-email] Resend returned success without an email id", { mode: target.mode });
      throw new EmailDeliveryError("Resend n’a pas confirmé la prise en charge du code. Réessayez dans une minute.");
    }
    console.info("[signup-email] accepted by Resend", {
      emailId,
      mode: target.mode,
      redirected: target.redirected,
    });
    return { emailId, mode: target.mode, redirected: target.redirected };
  } catch (error) {
    if (error instanceof EmailDeliveryError) throw error;
    console.error("Signup verification email request failed", {
      reason: error instanceof Error ? error.name : "unknown",
    });
    throw new EmailDeliveryError("Impossible de joindre Resend pour envoyer le code. Réessayez dans une minute.");
  } finally {
    clearTimeout(timeout);
  }
}
