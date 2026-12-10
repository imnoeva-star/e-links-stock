export class EmailDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

export async function sendSignupVerificationEmail(email: string, code: string) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) {
    throw new EmailDeliveryError("RESEND_API_KEY and EMAIL_FROM must be configured.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Votre code de confirmation E-Links",
        text: `Votre code de confirmation E-Links est ${code}. Il expire dans 10 minutes.`,
        html: `<p>Votre code de confirmation E-Links est :</p><p style="font-size:28px;font-weight:700;letter-spacing:8px">${code}</p><p>Ce code expire dans 10 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.</p>`,
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) {
      console.error("Signup verification email rejected by Resend", { status: response.status });
      throw new EmailDeliveryError("Resend rejected the verification email.");
    }
  } catch (error) {
    if (error instanceof EmailDeliveryError) throw error;
    console.error("Signup verification email request failed", {
      reason: error instanceof Error ? error.name : "unknown",
    });
    throw new EmailDeliveryError("Unable to deliver the verification email.");
  } finally {
    clearTimeout(timeout);
  }
}
