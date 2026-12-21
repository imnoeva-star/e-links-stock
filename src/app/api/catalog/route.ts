import { and, asc, count, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { assertSameOrigin, handleApiError, readJson } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { deviceModelNameKey, normalizeDeviceModelName } from "@/lib/device-model";
import {
  brands,
  categories,
  deviceModels,
  saleLines,
  stockItems,
  stockMovements,
} from "@/lib/db/schema";
import { recordPlatformActivity } from "@/lib/platform-monitoring";
import {
  catalogCreateSchema,
  catalogDeleteSchema,
  catalogUpdateSchema,
} from "@/lib/validation";

export const runtime = "nodejs";

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    const shopId = session.shopId;

    const [categoryRows, brandRows, modelRows, stockRows] = await Promise.all([
      db.select().from(categories).where(eq(categories.shopId, shopId)).orderBy(asc(categories.name)),
      db.select().from(brands).where(eq(brands.shopId, shopId)).orderBy(asc(brands.name)),
      db.select({
        id: deviceModels.id,
        brandId: deviceModels.brandId,
        name: deviceModels.name,
        active: sql<boolean>`${deviceModels.active} and ${brands.active}`,
        brandName: brands.name,
      }).from(deviceModels)
        .innerJoin(brands, and(eq(brands.shopId, shopId), eq(brands.id, deviceModels.brandId)))
        .where(eq(deviceModels.shopId, shopId))
        .orderBy(asc(brands.name), asc(deviceModels.name)),
      db.select({
        id: stockItems.id,
        categoryId: stockItems.categoryId,
        modelId: stockItems.modelId,
        quantity: stockItems.quantity,
        unitPrice: stockItems.unitPrice,
        currency: stockItems.currency,
        lowStockThreshold: stockItems.lowStockThreshold,
        active: sql<boolean>`${stockItems.active} and ${categories.active} and ${deviceModels.active} and ${brands.active}`,
        categoryName: categories.name,
        brandName: brands.name,
        modelName: deviceModels.name,
      }).from(stockItems)
        .innerJoin(categories, and(eq(categories.shopId, shopId), eq(categories.id, stockItems.categoryId)))
        .innerJoin(deviceModels, and(eq(deviceModels.shopId, shopId), eq(deviceModels.id, stockItems.modelId)))
        .innerJoin(brands, and(eq(brands.shopId, shopId), eq(brands.id, deviceModels.brandId)))
        .where(eq(stockItems.shopId, shopId))
        .orderBy(asc(brands.name), asc(deviceModels.name), asc(categories.name)),
    ]);

    const models = modelRows.map((model) => ({
      ...model,
      name: normalizeDeviceModelName(model.brandName, model.name) || model.name,
    }));
    const stock = stockRows.map((item) => ({
      ...item,
      modelName: normalizeDeviceModelName(item.brandName, item.modelName) || item.modelName,
    }));
    return NextResponse.json({ categories: categoryRows, brands: brandRows, models, stock });
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'Admin." }, { status: 403 });

    const parsed = catalogCreateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Données de catalogue invalides.", details: parsed.error.flatten() }, { status: 422 });
    const input = parsed.data;
    const shopId = session.shopId;

    if (input.kind === "category") {
      const [created] = await db.insert(categories).values({ shopId, name: input.name }).returning();
      await recordPlatformActivity(shopId, "catalogChanges");
      return NextResponse.json({ item: created }, { status: 201 });
    }
    if (input.kind === "brand") {
      const [created] = await db.insert(brands).values({ shopId, name: input.name }).returning();
      await recordPlatformActivity(shopId, "catalogChanges");
      return NextResponse.json({ item: created }, { status: 201 });
    }
    if (input.kind === "model") {
      const result = await db.transaction(async (tx) => {
        const [brand] = await tx.select({ id: brands.id, name: brands.name }).from(brands)
          .where(and(eq(brands.id, input.brandId), eq(brands.shopId, shopId), eq(brands.active, true)))
          .for("update")
          .limit(1);
        if (!brand) return { error: "Marque introuvable ou inactive.", status: 422 as const };

        const name = normalizeDeviceModelName(brand.name, input.name);
        if (!name) return { error: `Saisissez uniquement le modèle, sans répéter « ${brand.name} ».`, status: 422 as const };
        const existingModels = await tx.select({ name: deviceModels.name }).from(deviceModels)
          .where(and(eq(deviceModels.shopId, shopId), eq(deviceModels.brandId, brand.id)));
        if (existingModels.some((model) => deviceModelNameKey(brand.name, model.name) === deviceModelNameKey(brand.name, name))) {
          return { error: `Ce modèle existe déjà pour ${brand.name}. Choisissez-le dans la liste ou indiquez un modèle différent.`, status: 409 as const };
        }

        const [created] = await tx.insert(deviceModels).values({
          shopId, brandId: brand.id, name,
        }).returning();
        return { item: created };
      });
      if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
      const created = result.item;
      await recordPlatformActivity(shopId, "catalogChanges");
      return NextResponse.json({ item: created }, { status: 201 });
    }

    const [category, model] = await Promise.all([
      db.select({ id: categories.id }).from(categories)
        .where(and(eq(categories.id, input.categoryId), eq(categories.shopId, shopId), eq(categories.active, true))).limit(1),
      db.select({ id: deviceModels.id }).from(deviceModels)
        .innerJoin(brands, and(eq(brands.shopId, shopId), eq(brands.id, deviceModels.brandId), eq(brands.active, true)))
        .where(and(eq(deviceModels.id, input.modelId), eq(deviceModels.shopId, shopId), eq(deviceModels.active, true))).limit(1),
    ]);
    if (!category[0] || !model[0]) {
      return NextResponse.json({ error: "La catégorie et le modèle doivent exister et être actifs dans cette boutique." }, { status: 422 });
    }

    const [created] = await db.transaction(async (tx) => {
      const [item] = await tx.insert(stockItems).values({
        shopId,
        categoryId: input.categoryId,
        modelId: input.modelId,
        quantity: input.quantity,
        unitPrice: String(input.unitPrice),
        currency: input.currency,
        lowStockThreshold: input.lowStockThreshold,
      }).returning();
      if (item.quantity > 0) {
        const [names] = await tx.select({
          categoryName: categories.name,
          brandName: brands.name,
          modelName: deviceModels.name,
        }).from(deviceModels)
          .innerJoin(brands, and(eq(brands.shopId, shopId), eq(brands.id, deviceModels.brandId)))
          .innerJoin(categories, and(eq(categories.shopId, shopId), eq(categories.id, input.categoryId)))
          .where(and(eq(deviceModels.shopId, shopId), eq(deviceModels.id, input.modelId)))
          .limit(1);
        await tx.insert(stockMovements).values({
          shopId,
          stockItemId: item.id,
          type: "opening",
          quantityDelta: item.quantity,
          quantityAfter: item.quantity,
          createdBy: session.userId,
          note: "Stock initial",
          categoryName: names.categoryName,
          brandName: names.brandName,
          modelName: names.modelName,
        });
      }
      return [item];
    });
    await recordPlatformActivity(shopId, "catalogChanges");
    return NextResponse.json({ item: created }, { status: 201 });
  } catch (error) {
    if (isUniqueViolation(error)) return NextResponse.json({ error: "Cet élément existe déjà dans la boutique." }, { status: 409 });
    return handleApiError(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'Admin." }, { status: 403 });
    const parsed = catalogUpdateSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Données de modification invalides.", details: parsed.error.flatten() }, { status: 422 });
    const input = parsed.data;
    const scope = session.shopId;
    let updated: unknown;

    if (input.kind === "category") {
      const [row] = await db.update(categories).set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      }).where(and(eq(categories.id, input.id), eq(categories.shopId, scope))).returning();
      updated = row;
    } else if (input.kind === "brand") {
      const [row] = await db.update(brands).set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
      }).where(and(eq(brands.id, input.id), eq(brands.shopId, scope))).returning();
      updated = row;
    } else if (input.kind === "model") {
      const result = await db.transaction(async (tx) => {
        const [current] = await tx.select({
          id: deviceModels.id,
          brandId: deviceModels.brandId,
          name: deviceModels.name,
        }).from(deviceModels).where(and(
          eq(deviceModels.id, input.id),
          eq(deviceModels.shopId, scope),
        )).for("update").limit(1);
        if (!current) return { error: "Modèle introuvable dans cette boutique.", status: 404 as const };

        const brandId = input.brandId ?? current.brandId;
        const [brand] = await tx.select({ id: brands.id, name: brands.name }).from(brands)
          .where(and(eq(brands.id, brandId), eq(brands.shopId, scope)))
          .for("update")
          .limit(1);
        if (!brand) return { error: "Marque introuvable dans cette boutique.", status: 422 as const };

        const shouldNormalizeName = input.name !== undefined || input.brandId !== undefined;
        const name = shouldNormalizeName
          ? normalizeDeviceModelName(brand.name, input.name ?? current.name)
          : current.name;
        if (!name) return { error: `Saisissez uniquement le modèle, sans répéter « ${brand.name} ».`, status: 422 as const };

        if (shouldNormalizeName) {
          const existingModels = await tx.select({
            id: deviceModels.id,
            name: deviceModels.name,
          }).from(deviceModels).where(and(
            eq(deviceModels.shopId, scope),
            eq(deviceModels.brandId, brand.id),
          ));
          if (existingModels.some((model) => model.id !== current.id &&
            deviceModelNameKey(brand.name, model.name) === deviceModelNameKey(brand.name, name))) {
            return { error: `Ce modèle existe déjà pour ${brand.name}. Choisissez-le dans la liste ou indiquez un modèle différent.`, status: 409 as const };
          }
        }

        const [row] = await tx.update(deviceModels).set({
          ...(input.brandId !== undefined ? { brandId: brand.id } : {}),
          ...(shouldNormalizeName ? { name } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        }).where(and(eq(deviceModels.id, current.id), eq(deviceModels.shopId, scope))).returning();
        return { item: row };
      });
      if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
      updated = result.item;
    } else {
      const result = await db.transaction(async (tx) => {
        const [current] = await tx.select({
          id: stockItems.id,
          categoryId: stockItems.categoryId,
          modelId: stockItems.modelId,
          quantity: stockItems.quantity,
          unitPrice: stockItems.unitPrice,
          active: stockItems.active,
        }).from(stockItems).where(and(
          eq(stockItems.id, input.id),
          eq(stockItems.shopId, scope),
        )).for("update").limit(1);
        if (!current) return { error: "Élément introuvable dans cette boutique.", status: 404 as const };
        if (current.unitPrice === null && input.unitPrice === undefined && (input.active ?? current.active)) {
          return { error: "Attribuez un prix unitaire avant d’enregistrer une fiche de stock active.", status: 422 as const };
        }

        const nextCategoryId = input.categoryId ?? current.categoryId;
        const nextModelId = input.modelId ?? current.modelId;
        const [category, model] = await Promise.all([
          tx.select({ id: categories.id, name: categories.name }).from(categories).where(and(
            eq(categories.id, nextCategoryId),
            eq(categories.shopId, scope),
          )).limit(1),
          tx.select({
            id: deviceModels.id,
            name: deviceModels.name,
            brandName: brands.name,
          }).from(deviceModels)
            .innerJoin(brands, and(eq(brands.shopId, scope), eq(brands.id, deviceModels.brandId)))
            .where(and(eq(deviceModels.id, nextModelId), eq(deviceModels.shopId, scope)))
            .limit(1),
        ]);
        if (!category[0] || !model[0]) {
          return { error: "Catégorie ou modèle invalide pour cette boutique.", status: 422 as const };
        }

        const nextQuantity = input.quantity ?? current.quantity;
        const [row] = await tx.update(stockItems).set({
          categoryId: nextCategoryId,
          modelId: nextModelId,
          quantity: nextQuantity,
          ...(input.unitPrice !== undefined ? { unitPrice: String(input.unitPrice) } : {}),
          ...(input.currency !== undefined ? { currency: input.currency } : {}),
          ...(input.lowStockThreshold !== undefined ? { lowStockThreshold: input.lowStockThreshold } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          updatedAt: new Date(),
        }).where(and(eq(stockItems.id, current.id), eq(stockItems.shopId, scope))).returning();

        const quantityDelta = nextQuantity - current.quantity;
        if (quantityDelta !== 0) {
          await tx.insert(stockMovements).values({
            shopId: scope,
            stockItemId: current.id,
            type: "adjustment",
            quantityDelta,
            quantityAfter: nextQuantity,
            createdBy: session.userId,
            note: "Correction de la fiche de stock",
            categoryName: category[0].name,
            brandName: model[0].brandName,
            modelName: model[0].name,
          });
        }
        return { item: row };
      });
      if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
      updated = result.item;
    }
    if (!updated) return NextResponse.json({ error: "Élément introuvable dans cette boutique." }, { status: 404 });
    await recordPlatformActivity(scope, "catalogChanges");
    return NextResponse.json({ item: updated });
  } catch (error) {
    if (isUniqueViolation(error)) return NextResponse.json({ error: "Un élément avec ce nom existe déjà." }, { status: 409 });
    return handleApiError(error, request);
  }
}

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    if (session.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'Admin." }, { status: 403 });
    const parsed = catalogDeleteSchema.safeParse(await readJson(request));
    if (!parsed.success) return NextResponse.json({ error: "Élément à désactiver invalide." }, { status: 422 });
    const { kind, id } = parsed.data;
    const scope = session.shopId;
    if (parsed.data.hard) {
      const deleted = await db.transaction(async (tx) => {
        if (kind === "stock") {
          const [item] = await tx.select({ id: stockItems.id }).from(stockItems)
            .where(and(eq(stockItems.shopId, scope), eq(stockItems.id, id)))
            .for("update")
            .limit(1);
          if (!item) return "missing";

          await tx.update(saleLines).set({ stockItemId: null })
            .where(and(eq(saleLines.shopId, scope), eq(saleLines.stockItemId, id)));
          await tx.update(stockMovements).set({ stockItemId: null })
            .where(and(eq(stockMovements.shopId, scope), eq(stockMovements.stockItemId, id)));
        }

        let references = 0;
        if (kind === "category") {
          const [result] = await tx.select({ value: count() }).from(stockItems)
            .where(and(eq(stockItems.shopId, scope), eq(stockItems.categoryId, id)));
          references = result.value;
        } else if (kind === "brand") {
          const [result] = await tx.select({ value: count() }).from(deviceModels)
            .where(and(eq(deviceModels.shopId, scope), eq(deviceModels.brandId, id)));
          references = result.value;
        } else if (kind === "model") {
          const [result] = await tx.select({ value: count() }).from(stockItems)
            .where(and(eq(stockItems.shopId, scope), eq(stockItems.modelId, id)));
          references = result.value;
        } else if (kind !== "stock") {
          const [movementCount] = await tx.select({ value: count() }).from(stockMovements)
            .where(and(eq(stockMovements.shopId, scope), eq(stockMovements.stockItemId, id)));
          const [saleCount] = await tx.select({ value: count() }).from(saleLines)
            .where(and(eq(saleLines.shopId, scope), eq(saleLines.stockItemId, id)));
          references = movementCount.value + saleCount.value;
        }
        if (references > 0) return "referenced";
        const table = kind === "category" ? categories
          : kind === "brand" ? brands
          : kind === "model" ? deviceModels : stockItems;
        const [deletedRow] = await tx.delete(table)
          .where(and(eq(table.id, id), eq(table.shopId, scope)))
          .returning({ id: table.id });
        return deletedRow ? "deleted" : "missing";
      });
      if (deleted === "referenced") {
        return NextResponse.json({ error: "Cet élément est utilisé dans l’historique ou le stock. Désactivez-le pour préserver les données." }, { status: 409 });
      }
      if (deleted === "missing") return NextResponse.json({ error: "Élément introuvable dans cette boutique." }, { status: 404 });
      await recordPlatformActivity(scope, "catalogChanges");
      return NextResponse.json({ ok: true, deleted: true, historyPreserved: kind === "stock" });
    }

    const table = kind === "category" ? categories
      : kind === "brand" ? brands
      : kind === "model" ? deviceModels : stockItems;
    const [updated] = await db.update(table).set({ active: false })
      .where(and(eq(table.id, id), eq(table.shopId, scope))).returning({ id: table.id });
    if (!updated) return NextResponse.json({ error: "Élément introuvable dans cette boutique." }, { status: 404 });
    await recordPlatformActivity(scope, "catalogChanges");
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23503") {
      return NextResponse.json({ error: "Cet élément est maintenant utilisé. Désactivez-le pour préserver l’historique." }, { status: 409 });
    }
    return handleApiError(error, request);
  }
}
