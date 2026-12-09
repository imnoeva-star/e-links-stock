import { z } from "zod";

const uuid = z.string().uuid();
const password = z.string().min(10).max(128);
const name = z.string().trim().min(1).max(120);
const optionalPrice = z.union([
  z.number().finite().min(0).max(9999999999),
  z.null(),
]).optional();

export const setupSchema = z.object({
  shopName: name,
  fullName: name,
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password,
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).default("XOF"),
  timezone: z.string().trim().min(1).max(80).default("Africa/Abidjan"),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
  shopId: uuid.optional(),
});

export const catalogCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("category"), name }),
  z.object({ kind: z.literal("brand"), name }),
  z.object({ kind: z.literal("model"), brandId: uuid, name }),
  z.object({
    kind: z.literal("stock"),
    categoryId: uuid,
    modelId: uuid,
    quantity: z.number().int().min(0).max(10000000).default(0),
    unitPrice: optionalPrice,
    lowStockThreshold: z.number().int().min(0).max(10000000).default(0),
  }),
]);

export const catalogUpdateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("category"), id: uuid, name: name.optional(), active: z.boolean().optional() }),
  z.object({ kind: z.literal("brand"), id: uuid, name: name.optional(), active: z.boolean().optional() }),
  z.object({ kind: z.literal("model"), id: uuid, brandId: uuid.optional(), name: name.optional(), active: z.boolean().optional() }),
  z.object({
    kind: z.literal("stock"),
    id: uuid,
    categoryId: uuid.optional(),
    modelId: uuid.optional(),
    unitPrice: optionalPrice,
    lowStockThreshold: z.number().int().min(0).max(10000000).optional(),
    active: z.boolean().optional(),
  }),
]);

export const catalogDeleteSchema = z.object({
  kind: z.enum(["category", "brand", "model", "stock"]),
  id: uuid,
  hard: z.boolean().optional().default(false),
});

export const saleSchema = z.object({
  idempotencyKey: z.string().uuid(),
  stockItemId: uuid,
  quantity: z.number().int().min(1).max(1000000),
});

export const restockSchema = z.object({
  stockItemId: uuid,
  quantity: z.number().int().min(1).max(10000000),
  note: z.string().trim().max(240).optional(),
});

export const settingsSchema = z.object({
  pricesEnabled: z.boolean(),
  telegramChatId: z.union([
    z.string().trim().regex(/^(?:-?\d{5,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/),
    z.literal(""),
  ]),
  reportTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().trim().min(1).max(80),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()),
});

export const memberCreateSchema = z.object({
  fullName: name,
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password,
  role: z.enum(["admin", "vendor"]),
});

export const memberUpdateSchema = z.object({
  userId: uuid,
  active: z.boolean().optional(),
  role: z.enum(["admin", "vendor"]).optional(),
}).refine((value) => value.active !== undefined || value.role !== undefined);
