import { count } from "drizzle-orm";
import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api";
import { db } from "@/lib/db";
import { shops } from "@/lib/db/schema";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const [{ value }] = await db.select({ value: count() }).from(shops);
    return NextResponse.json({ setupRequired: value === 0 });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST() {
  return NextResponse.json({
    error: "La création se fait désormais avec un code de confirmation. Utilisez l’inscription E-Links.",
  }, { status: 410 });
}
