import { count, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { shops } from "@/lib/db/schema";

export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await getSession();
    if (session) return NextResponse.json({ session, setupRequired: false });
    const [{ value }] = await db.select({ value: count() }).from(shops).where(eq(shops.active, true));
    return NextResponse.json({ session: null, setupRequired: value === 0 });
  } catch (error) {
    return handleApiError(error);
  }
}
