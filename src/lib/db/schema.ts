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
  currency: varchar("currency", { length: 3 }).notNull().default("XOF"),
  timezone: varchar("timezone", { length: 80 }).notNull().default("Africa/Abidjan"),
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
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("sales_shop_idempotency_uq").on(table.shopId, table.idempotencyKey),
    uniqueIndex("sales_shop_id_uq").on(table.shopId, table.id),
    index("sales_shop_created_at_idx").on(table.shopId, table.createdAt),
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
    stockItemId: uuid("stock_item_id").notNull(),
    categoryName: varchar("category_name", { length: 80 }).notNull(),
    brandName: varchar("brand_name", { length: 80 }).notNull(),
    modelName: varchar("model_name", { length: 100 }).notNull(),
    quantity: integer("quantity").notNull(),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }),
    lineTotal: numeric("line_total", { precision: 14, scale: 2 }),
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
  ],
);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    shopId: uuid("shop_id").notNull().references(() => shops.id, { onDelete: "cascade" }),
    stockItemId: uuid("stock_item_id").notNull(),
    saleLineId: uuid("sale_line_id"),
    type: varchar("type", { length: 16 }).$type<"opening" | "restock" | "sale" | "adjustment">().notNull(),
    quantityDelta: integer("quantity_delta").notNull(),
    quantityAfter: integer("quantity_after").notNull(),
    note: varchar("note", { length: 240 }),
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
