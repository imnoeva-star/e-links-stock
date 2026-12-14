import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api";
import { getPlatformSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    return NextResponse.json({ platformSession: await getPlatformSession() });
  } catch (error) {
    return handleApiError(error, request);
  }
}
