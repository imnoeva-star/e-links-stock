import { NextResponse } from "next/server";
import { recordPlatformIncident } from "@/lib/platform-monitoring";

export function apiError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new Error("Le corps de la requête doit être un JSON valide.");
  }
}

export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const requestHost = forwardedHost
      ? new URL(`${originUrl.protocol}//${forwardedHost}`).host
      : requestUrl.host;
    if (originUrl.host !== requestHost) {
      throw new Error("Origine de requête invalide.");
    }
  } catch {
    throw new Error("Origine de requête invalide.");
  }
}

export function getPublicOrigin(request: Request) {
  const renderUrl = process.env.RENDER_EXTERNAL_URL;
  if (renderUrl) return new URL(renderUrl).origin;

  const requestUrl = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (!forwardedHost) return requestUrl.origin;

  const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwardedProtocol || requestUrl.protocol.slice(0, -1);
  return new URL(`${protocol}://${forwardedHost}`).origin;
}

export async function handleApiError(error: unknown, request?: Request) {
  let responseStatus = 500;
  let incidentCode = "API_INTERNAL_ERROR";
  let isExpectedClientError = false;
  if (error instanceof Error) {
    if (error.message.includes("DATABASE_URL") || error.message.includes("SESSION_SECRET")) {
      console.error(error.message);
      responseStatus = 503;
      incidentCode = "SERVER_CONFIGURATION_MISSING";
      await recordPlatformIncident(request ? new URL(request.url).pathname : "/api", incidentCode, "critical");
      return apiError("Le serveur n'est pas encore configuré. Vérifiez ses variables d'environnement.", responseStatus);
    }
    if (error.message.includes("Origine de requête invalide")) return apiError(error.message, 403);
    if (error.message.includes("JSON valide")) return apiError(error.message, 400);
    isExpectedClientError = error.message.includes("Stock insuffisant") ||
      error.message.includes("Article introuvable");
    if (typeof error === "object" && "code" in error && typeof error.code === "string" && /^\d{5}$/.test(error.code)) {
      incidentCode = "DATABASE_ERROR";
    }
    console.error(error);
  } else {
    console.error("Unexpected API error", error);
  }
  if (!isExpectedClientError) {
    await recordPlatformIncident(request ? new URL(request.url).pathname : "/api", incidentCode, "critical");
  }
  return apiError("Une erreur interne est survenue.", responseStatus);
}
