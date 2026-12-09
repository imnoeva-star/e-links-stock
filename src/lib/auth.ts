import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shopMemberships, shops, users } from "@/lib/db/schema";

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "e_links_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

export type Session = {
  userId: string;
  shopId: string;
  fullName: string;
  role: "admin" | "vendor";
};

function sessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  return secret;
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sign(value: string) {
  return createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

export async function createSession(userId: string, shopId: string) {
  const payload = Buffer.from(JSON.stringify({
    userId,
    shopId,
    expiresAt: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
  })).toString("base64url");
  const jar = await cookies();
  jar.set(SESSION_COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export function validateSessionConfiguration() {
  sessionSecret();
}

export async function clearSession() {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0, sameSite: "lax" });
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const separator = token.lastIndexOf(".");
  if (separator <= 0) return null;

  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  let claims: { userId: string; shopId: string; expiresAt: number };
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      userId: string;
      shopId: string;
      expiresAt: number;
    };
  } catch {
    return null;
  }

  if (
    typeof claims.userId !== "string" ||
    typeof claims.shopId !== "string" ||
    !Number.isInteger(claims.expiresAt) ||
    claims.expiresAt <= Math.floor(Date.now() / 1000)
  ) return null;

  const [membership] = await db
    .select({
      userId: users.id,
      fullName: users.fullName,
      shopId: shops.id,
      role: shopMemberships.role,
    })
    .from(shopMemberships)
    .innerJoin(users, eq(users.id, shopMemberships.userId))
    .innerJoin(shops, eq(shops.id, shopMemberships.shopId))
    .where(and(
      eq(shopMemberships.userId, claims.userId),
      eq(shopMemberships.shopId, claims.shopId),
      eq(shopMemberships.active, true),
      eq(users.active, true),
      eq(shops.active, true),
    ))
    .limit(1);

  if (!membership || (membership.role !== "admin" && membership.role !== "vendor")) return null;
  return { ...membership, role: membership.role };
}
