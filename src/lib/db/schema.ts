import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const shops = pgTable("shops", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull().default("CDF"),
  timezone: varchar("timezone", { length: 80 }).notNull().default("Africa/Kinshasa"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 254 }).notNull().unique(),
  fullName: varchar("full_name", { length: 120 }).notNull(),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const shopMemberships = pgTable(
  "shop_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: varchar("role", { length: 16 }).$type<"admin" | "vendor">().notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("shop_memberships_shop_user_uq").on(table.shopId, table.userId),
    unique("shop_memberships_shop_user_role_uq").on(table.shopId, table.userId, table.role),
    check("shop_memberships_role_ck", sql`${table.role} in ('admin', 'vendor')`),
  ],
);

export const shopSettings = pgTable("shop_settings", {
  shopId: uuid("shop_id").primaryKey().references(() => shops.id, { onDelete: "cascade" }),
  pricesEnabled: boolean("prices_enabled").notNull().default(true),
  telegramChatId: varchar("telegram_chat_id", { length: 80 }),
  reportTime: varchar("report_time", { length: 5 }).notNull().default("20:00"),
  telegramSalesAlertsEnabled: boolean("telegram_sales_alerts_enabled").notNull().default(true),
  appPushAlertsEnabled: boolean("app_push_alerts_enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pendingSignups = pgTable("pending_signups", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 254 }).notNull().unique(),
  fullName: varchar("full_name", { length: 120 }).notNull(),
  shopName: varchar("shop_name", { length: 120 }).notNull(),
  passwordHash: text("password_hash").notNull(),
  currency: varchar("currency", { length: 3 }).notNull().default("CDF"),
  timezone: varchar("timezone", { length: 80 }).notNull().default("Africa/Kinshasa"),
  codeHash: varchar("code_hash", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  sendAvailableAt: timestamp("send_available_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("pending_signups_expires_at_idx").on(table.expiresAt),
  check("pending_signups_currency_ck", sql`${table.currency} in ('CDF', 'USD', 'EUR')`),
  check("pending_signups_attempts_ck", sql`${table.attempts} >= 0`),
]);

export const shopSubscriptions = pgTable("shop_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
  planName: varchar("plan_name", { length: 80 }).notNull(),
  status: varchar("status", { length: 16 })
    .$type<"trialing" | "active" | "past_due" | "suspended" | "cancelled">()
    .notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  graceDays: integer("grace_days").notNull().default(7),
  notes: varchar("notes", { length: 500 }),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("shop_subscriptions_shop_created_at_idx").on(table.shopId, table.createdAt),
  check("shop_subscriptions_status_ck", sql`${table.status} in ('trialing', 'active', 'past_due', 'suspended', 'cancelled')`),
  check("shop_subscriptions_grace_days_ck", sql`${table.graceDays} between 0 and 30`),
]);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("categories_shop_name_uq").on(table.shopId, table.name),
    uniqueIndex("categories_shop_id_uq").on(table.shopId, table.id),
  ],
);

export const brands = pgTable(
  "brands",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("brands_shop_name_uq").on(table.shopId, table.name),
    uniqueIndex("brands_shop_id_uq").on(table.shopId, table.id),
  ],
);

export const deviceModels = pgTable(
  "device_models",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("device_models_shop_brand_name_uq").on(table.shopId, table.brandId, table.name),
    uniqueIndex("device_models_shop_id_uq").on(table.shopId, table.id),
    foreignKey({
      columns: [table.shopId, table.brandId],
      foreignColumns: [brands.shopId, brands.id],
      name: "device_models_shop_brand_fk",
    }),
  ],
);

export const stockItems = pgTable(
  "stock_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").notNull(),
    modelId: uuid("model_id").notNull(),
    quantity: integer("quantity").notNull().default(0),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }),
    currency: varchar("currency", { length: 3 }).notNull().default("CDF"),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("stock_items_shop_category_model_uq").on(table.shopId, table.categoryId, table.modelId),
    uniqueIndex("stock_items_shop_id_uq").on(table.shopId, table.id),
    foreignKey({
      columns: [table.shopId, table.categoryId],
      foreignColumns: [categories.shopId, categories.id],
      name: "stock_items_shop_category_fk",
    }),
    foreignKey({
      columns: [table.shopId, table.modelId],
      foreignColumns: [deviceModels.shopId, deviceModels.id],
      name: "stock_items_shop_model_fk",
    }),
    check("stock_items_quantity_nonnegative_ck", sql`${table.quantity} >= 0`),
    check("stock_items_threshold_nonnegative_ck", sql`${table.lowStockThreshold} >= 0`),
    check("stock_items_price_nonnegative_ck", sql`${table.unitPrice} is null or ${table.unitPrice} >= 0`),
    check("stock_items_currency_ck", sql`${table.currency} in ('CDF', 'USD', 'EUR')`),
  ],
);

export const sales = pgTable(
  "sales",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    sellerId: uuid("seller_id").notNull().references(() => users.id),
    idempotencyKey: varchar("idempotency_key", { length: 80 }).notNull(),
    totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    currency: varchar("currency", { length: 3 }).notNull().default("CDF"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("sales_shop_idempotency_uq").on(table.shopId, table.idempotencyKey),
    uniqueIndex("sales_shop_id_uq").on(table.shopId, table.id),
    index("sales_shop_created_at_idx").on(table.shopId, table.createdAt),
    check("sales_currency_ck", sql`${table.currency} in ('CDF', 'USD', 'EUR')`),
    foreignKey({
      columns: [table.shopId, table.sellerId],
      foreignColumns: [shopMemberships.shopId, shopMemberships.userId],
      name: "sales_shop_seller_fk",
    }),
  ],
);

export const saleLines = pgTable(
  "sale_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id").notNull(),
    stockItemId: uuid("stock_item_id"),
    categoryName: varchar("category_name", { length: 80 }).notNull(),
    brandName: varchar("brand_name", { length: 80 }).notNull(),
    modelName: varchar("model_name", { length: 100 }).notNull(),
    quantity: integer("quantity").notNull(),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }),
    lineTotal: numeric("line_total", { precision: 14, scale: 2 }),
    currency: varchar("currency", { length: 3 }).notNull().default("CDF"),
  },
  (table) => [
    uniqueIndex("sale_lines_shop_id_uq").on(table.shopId, table.id),
    foreignKey({
      columns: [table.shopId, table.saleId],
      foreignColumns: [sales.shopId, sales.id],
      name: "sale_lines_shop_sale_fk",
    }),
    foreignKey({
      columns: [table.shopId, table.stockItemId],
      foreignColumns: [stockItems.shopId, stockItems.id],
      name: "sale_lines_shop_stock_fk",
    }),
    check("sale_lines_quantity_positive_ck", sql`${table.quantity} > 0`),
    check("sale_lines_currency_ck", sql`${table.currency} in ('CDF', 'USD', 'EUR')`),
  ],
);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    stockItemId: uuid("stock_item_id"),
    saleLineId: uuid("sale_line_id"),
    type: varchar("type", { length: 16 }).$type<"opening" | "restock" | "sale" | "adjustment">().notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    quantityAfter: integer("quantity_after").notNull(),
    note: varchar("note", { length: 240 }),
    categoryName: varchar("category_name", { length: 80 }),
    brandName: varchar("brand_name", { length: 80 }),
    modelName: varchar("model_name", { length: 100 }),
    createdBy: uuid("created_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("stock_movements_shop_created_at_idx").on(table.shopId, table.createdAt),
    foreignKey({
      columns: [table.shopId, table.stockItemId],
      foreignColumns: [stockItems.shopId, stockItems.id],
      name: "stock_movements_shop_stock_fk",
    }),
    foreignKey({
      columns: [table.shopId, table.createdBy],
      foreignColumns: [shopMemberships.shopId, shopMemberships.userId],
      name: "stock_movements_shop_creator_fk",
    }),
    foreignKey({
      columns: [table.shopId, table.saleLineId],
      foreignColumns: [saleLines.shopId, saleLines.id],
      name: "stock_movements_shop_sale_line_fk",
    }),
    check("stock_movements_after_nonnegative_ck", sql`${table.quantityAfter} >= 0`),
  ],
);

export const salesAlerts = pgTable(
  "sales_alerts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    saleId: uuid("sale_id").notNull(),
    saleLineId: uuid("sale_line_id").notNull(),
    sellerName: varchar("seller_name", { length: 120 }).notNull(),
    categoryName: varchar("category_name", { length: 80 }).notNull(),
    brandName: varchar("brand_name", { length: 80 }).notNull(),
    modelName: varchar("model_name", { length: 100 }).notNull(),
    quantity: integer("quantity").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    currency: varchar("currency", { length: 3 }).notNull(),
    stockRemaining: integer("stock_remaining"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("sales_alerts_shop_line_uq").on(table.shopId, table.saleLineId),
    index("sales_alerts_shop_created_idx").on(table.shopId, table.createdAt),
    index("sales_alerts_shop_read_idx").on(table.shopId, table.readAt),
    foreignKey({
      columns: [table.shopId, table.saleId],
      foreignColumns: [sales.shopId, sales.id],
      name: "sales_alerts_shop_sale_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.shopId, table.saleLineId],
      foreignColumns: [saleLines.shopId, saleLines.id],
      name: "sales_alerts_shop_sale_line_fk",
    }).onDelete("cascade"),
    check("sales_alerts_quantity_positive_ck", sql`${table.quantity} > 0`),
    check("sales_alerts_currency_ck", sql`${table.currency} in ('CDF', 'USD', 'EUR')`),
  ],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    endpoint: varchar("endpoint", { length: 2048 }).notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("push_subscriptions_shop_user_endpoint_uq").on(table.shopId, table.userId, table.endpoint),
    index("push_subscriptions_shop_idx").on(table.shopId),
    foreignKey({
      columns: [table.shopId, table.userId],
      foreignColumns: [shopMemberships.shopId, shopMemberships.userId],
      name: "push_subscriptions_shop_user_fk",
    }).onDelete("cascade"),
  ],
);

export const notificationOutbox = pgTable("notification_outbox", {
  id: uuid("id").defaultRandom().primaryKey(),
  shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
  dedupeKey: varchar("dedupe_key", { length: 120 }).notNull(),
  kind: varchar("kind", { length: 32 }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("notification_outbox_shop_dedupe_uq").on(table.shopId, table.dedupeKey),
  index("notification_outbox_pending_idx").on(table.shopId, table.status, table.nextAttemptAt),
]);

export const dailyReports = pgTable("daily_reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
  reportDate: varchar("report_date", { length: 10 }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [unique("daily_reports_shop_date_uq").on(table.shopId, table.reportDate)]);

export const platformDailyReports = pgTable("platform_daily_reports", {
  id: uuid("id").defaultRandom().primaryKey(),
  reportDate: varchar("report_date", { length: 10 }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  deliveryStatus: varchar("delivery_status", { length: 16 })
    .$type<"sent" | "failed" | "pending">().notNull(),
  deliveryError: varchar("delivery_error", { length: 300 }),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("platform_daily_reports_report_date_unique").on(table.reportDate),
  check("platform_daily_reports_delivery_status_ck", sql`${table.deliveryStatus} in ('sent', 'failed', 'pending')`),
  check("platform_daily_reports_attempts_ck", sql`${table.attempts} >= 0`),
]);

export const platformHealthState = pgTable("platform_health_state", {
  id: varchar("id", { length: 32 }).primaryKey(),
  lastCronAt: timestamp("last_cron_at", { withTimezone: true }),
  lastSuccessfulAt: timestamp("last_successful_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  lastFailureCode: varchar("last_failure_code", { length: 80 }),
  lastReportAt: timestamp("last_report_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const platformIncidents = pgTable("platform_incidents", {
  id: uuid("id").defaultRandom().primaryKey(),
  fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
  severity: varchar("severity", { length: 16 }).$type<"warning" | "critical">().notNull(),
  code: varchar("code", { length: 80 }).notNull(),
  route: varchar("route", { length: 120 }).notNull(),
  status: varchar("status", { length: 16 }).$type<"open" | "acknowledged" | "resolved">().notNull().default("open"),
  occurrences: integer("occurrences").notNull().default(1),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastNotifiedAt: timestamp("last_notified_at", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("platform_incidents_fingerprint_unique").on(table.fingerprint),
  index("platform_incidents_status_last_seen_idx").on(table.status, table.lastSeenAt),
  check("platform_incidents_severity_ck", sql`${table.severity} in ('warning', 'critical')`),
  check("platform_incidents_status_ck", sql`${table.status} in ('open', 'acknowledged', 'resolved')`),
  check("platform_incidents_occurrences_ck", sql`${table.occurrences} > 0`),
]);

export const platformUsageDaily = pgTable("platform_usage_daily", {
  id: uuid("id").defaultRandom().primaryKey(),
  shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
  activityDate: varchar("activity_date", { length: 10 }).notNull(),
  logins: integer("logins").notNull().default(0),
  sales: integer("sales").notNull().default(0),
  restocks: integer("restocks").notNull().default(0),
  catalogChanges: integer("catalog_changes").notNull().default(0),
  adminActions: integer("admin_actions").notNull().default(0),
  lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("platform_usage_daily_shop_date_uq").on(table.shopId, table.activityDate),
  index("platform_usage_daily_date_idx").on(table.activityDate),
  check("platform_usage_daily_counts_ck", sql`
    ${table.logins} >= 0 and
    ${table.sales} >= 0 and
    ${table.restocks} >= 0 and
    ${table.catalogChanges} >= 0 and
    ${table.adminActions} >= 0
  `),
]);
