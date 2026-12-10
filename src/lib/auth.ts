import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shopMemberships, shopSubscriptions, shops, users } from "@/lib/db/schema";
import { getSubscriptionAccess } from "@/lib/subscriptions";

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "e_links_session";
const PLATFORM_SESSION_COOKIE = "e_links_platform_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

export type Session = {
  userId: string;
  shopId: string;
  fullName: string;
  email: string;
  role: "admin" | "vendor";
};

export type PlatformSession = {
  userId: string;
  fullName: string;
  email: string;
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

export function hashSignupCode(email: string, code: string) {
  return createHmac("sha256", sessionSecret()).update(`${email}:${code}`).digest("hex");
}

export function verifySignupCode(email: string, code: string, storedHash: string) {
  if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const expected = Buffer.from(storedHash, "hex");
  const actual = Buffer.from(hashSignupCode(email, code), "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sign(value: string) {
  return createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

function platformAdminEmails() {
  return new Set((process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean));
}

export function isPlatformAdminEmail(email: string) {
  return platformAdminEmails().has(email.toLowerCase());
}

function createSignedToken(payload: Record<string, unknown>) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded)}`;
}

function readSignedToken(token: string | undefined) {
  if (!token) return null;
  const separator = token.lastIndexOf(".");
  if (separator <= 0) return null;
  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      userId?: unknown;
      shopId?: unknown;
      expiresAt?: unknown;
    };
    if (
      typeof claims.userId !== "string" ||
      !Number.isInteger(claims.expiresAt) ||
      Number(claims.expiresAt) <= Math.floor(Date.now() / 1000)
    ) return null;
    return claims;
  } catch {
    return null;
  }
}

export async function createSession(userId: string, shopId: string) {
  const token = createSignedToken({
    userId,
    shopId,
    expiresAt: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
  });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function createPlatformSession(userId: string) {
  const token = createSignedToken({
    userId,
    expiresAt: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
  });
  const jar = await cookies();
  jar.set(PLATFORM_SESSION_COOKIE, token, {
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
  await clearTenantSession();
  await clearPlatformSession();
}

export async function clearTenantSession() {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0, sameSite: "lax" });
}

export async function clearPlatformSession() {
  const jar = await cookies();
  jar.set(PLATFORM_SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0, sameSite: "lax" });
}

export async function getSession(): Promise<Session | null> {
  const claims = readSignedToken((await cookies()).get(SESSION_COOKIE)?.value);
  if (!claims || typeof claims.userId !== "string" || typeof claims.shopId !== "string") return null;

  const [membership] = await db
    .select({
      userId: users.id,
      fullName: users.fullName,
      email: users.email,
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
  const [subscription] = await db.select({
    status: shopSubscriptions.status,
    startsAt: shopSubscriptions.startsAt,
    expiresAt: shopSubscriptions.expiresAt,
    graceDays: shopSubscriptions.graceDays,
  }).from(shopSubscriptions)
    .where(eq(shopSubscriptions.shopId, membership.shopId))
    .orderBy(desc(shopSubscriptions.createdAt))
    .limit(1);
  if (!subscription || !getSubscriptionAccess(subscription).allowed) return null;
  return { ...membership, role: membership.role };
}

export async function getPlatformSession(): Promise<PlatformSession | null> {
  const claims = readSignedToken((await cookies()).get(PLATFORM_SESSION_COOKIE)?.value);
  if (!claims || typeof claims.userId !== "string") return null;
  const [user] = await db.select({
    userId: users.id,
    fullName: users.fullName,
    email: users.email,
  }).from(users).where(and(eq(users.id, claims.userId), eq(users.active, true))).limit(1);
  if (!user || !isPlatformAdminEmail(user.email)) return null;
  return user;
}
