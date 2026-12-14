import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    await db.execute(sql`select 1`);
    return NextResponse.json({ status: "ok" });
  } catch (error) {
    return handleApiError(error, request);
  }
}
