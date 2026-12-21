import { z } from "zod";

const uuid = z.string().uuid();
const password = z.string().min(10).max(128);
const name = z.string().trim().min(1).max(120);
const modelName = z.string().trim().min(1).max(100);
const currency = z.string().trim().transform((value) => value.toUpperCase()).pipe(z.enum(["USD", "CDF", "EUR"]));
const definedPrice = z.number().finite().min(0).max(9999999999);

export const setupSchema = z.object({
  shopName: name,
  fullName: name,
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password,
  currency: currency.default("CDF"),
  timezone: z.string().trim().min(1).max(80).default("Africa/Kinshasa"),
});

export const signupSchema = setupSchema;

export const signupResendSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
});

export const signupVerificationSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  code: z.string().regex(/^\d{6}$/),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
  shopId: uuid.optional(),
});

export const platformSubscriptionUpdateSchema = z.object({
  shopId: uuid,
  planName: z.string().trim().min(1).max(80),
  status: z.enum(["trialing", "active", "past_due", "suspended", "cancelled"]),
  expiresAt: z.string().datetime().nullable(),
  notes: z.string().trim().max(500).optional(),
});

export const platformSignupResendSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
});

export const platformMonitoringActionSchema = z.object({
  action: z.enum(["send_report", "send_test_report"]),
});

export const platformIncidentUpdateSchema = z.object({
  incidentId: uuid,
  status: z.enum(["acknowledged", "resolved"]),
});

export const catalogCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("category"), name }),
  z.object({ kind: z.literal("brand"), name }),
  z.object({ kind: z.literal("model"), brandId: uuid, name: modelName }),
  z.object({
    kind: z.literal("stock"),
    categoryId: uuid,
    modelId: uuid,
    quantity: z.number().int().min(0).max(10000000).default(0),
    unitPrice: definedPrice,
    currency,
    lowStockThreshold: z.number().int().min(0).max(10000000).default(0),
  }),
]);

export const catalogUpdateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("category"), id: uuid, name: name.optional(), active: z.boolean().optional() }),
  z.object({ kind: z.literal("brand"), id: uuid, name: name.optional(), active: z.boolean().optional() }),
  z.object({ kind: z.literal("model"), id: uuid, brandId: uuid.optional(), name: modelName.optional(), active: z.boolean().optional() }),
  z.object({
    kind: z.literal("stock"),
    id: uuid,
    categoryId: uuid.optional(),
    modelId: uuid.optional(),
    quantity: z.number().int().min(0).max(10000000).optional(),
    unitPrice: definedPrice.optional(),
    currency: currency.optional(),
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

const pushEndpoint = z.string().url().max(2048).refine((value) => new URL(value).protocol === "https:");

export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpoint,
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(256),
  }),
});

export const pushUnsubscribeSchema = z.object({ endpoint: pushEndpoint });

export const restockSchema = z.object({
  stockItemId: uuid,
  quantity: z.number().int().min(1).max(10000000),
  note: z.string().trim().max(240).optional(),
});

export const settingsSchema = z.object({
  pricesEnabled: z.literal(true),
  telegramChatId: z.union([
    z.string().trim().regex(/^(?:-?\d{5,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/),
    z.literal(""),
  ]),
  timezone: z.string().trim().min(1).max(80),
  currency,
});

export const salesAlertPreferencesSchema = z.object({
  telegramSalesAlertsEnabled: z.boolean(),
  appPushAlertsEnabled: z.boolean(),
}).strict();

export const salesAlertReadSchema = z.object({
  alertId: uuid.optional(),
}).strict();

export const historyResetSchema = z.object({
  password: z.string().min(1).max(128),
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
