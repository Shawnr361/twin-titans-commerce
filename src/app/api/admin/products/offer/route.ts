import { NextResponse } from 'next/server';
import { z } from 'zod';
import { UnauthorizedError, requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { readAddOns, type AddOn } from '@/lib/dropship/addons';
import { sourceCostToBase } from '@/lib/fx';
import { toMinor } from '@/lib/money';
import { auditMargin } from '@/lib/pricing';
import { getPricingRules, getStoreSettings } from '@/lib/settings';
import { captureFromApi } from '@/lib/suppliers/aliexpress-fetch';
import { freightFor, shippingOnLine } from '@/lib/suppliers/aliexpress-freight';

export const dynamic = 'force-dynamic';

/**
 * Set up one product as an OFFER: which listing it is bought from, what is
 * bundled with it, what it costs, what it is priced at, and what the page says.
 *
 * One route rather than five because these are one decision. A supplier swapped
 * without its SKUs orders the wrong item; a bundle added without its cost sells
 * at a loss; copy promising oil that is not in the bundle is a broken promise.
 * All of it is written in a single transaction or not at all.
 *
 * DRY RUN BY DEFAULT. Nothing is written unless {"apply": true}. The handle is
 * never touched: it is the URL that ads and shared links point at.
 */
const schema = z.object({
  productId: z.string().optional(),
  handle: z.string().optional(),
  title: z.string().min(5).max(120).optional(),
  descriptionHtml: z.string().min(50).optional(),
  seoTitle: z.string().max(120).optional(),
  seoDescription: z.string().max(200).optional(),
  /** Variant ids, first shown first. The first is what the page opens on. */
  order: z.array(z.string()).optional(),
  images: z.array(z.string().url()).min(1).max(20).optional(),
  /** Buy the main item from this AliExpress listing, with a SKU per variant. */
  supplier: z
    .object({ externalId: z.string().regex(/^\d+$/), skus: z.record(z.string(), z.string()) })
    .optional(),
  addOns: z
    .array(
      z.object({
        externalId: z.string().regex(/^\d+$/),
        skuId: z.string().min(1),
        label: z.string().min(3).max(120),
      })
    )
    .max(3)
    .optional(),
  /** One price for every variant, minor units of the base currency. */
  priceMinor: z.number().int().positive().optional(),
  /** Country the stored cost is worked out for. */
  country: z.string().length(2).default('NG'),
  /** Just show what a listing sells: SKUs, options, prices, delivery. */
  inspect: z.string().regex(/^\d+$/).optional(),
  apply: z.boolean().optional(),
});

const urlOf = (id: string) => `https://www.aliexpress.com/item/${id}.html`;

async function listing(externalId: string) {
  const { capture, problems } = await captureFromApi(externalId, urlOf(externalId));
  if (!capture) throw new Error(problems.join(' '));
  return capture;
}
type Listing = Awaited<ReturnType<typeof listing>>;

/** Item at the billed price, plus real delivery, in base currency. */
async function landed(cap: Listing, externalId: string, skuId: string, country: string, base: string) {
  const v = cap.variants.find((x) => String(x.skuId) === skuId);
  if (!v) throw new Error(`Listing ${externalId} has no SKU ${skuId}.`);
  const item = v.promoPrice && v.promoPrice > 0 ? v.promoPrice : v.price;
  if (!item) throw new Error(`Listing ${externalId} quotes no price for ${skuId}.`);
  const shipping = shippingOnLine(await freightFor(externalId, skuId, country), item);
  if (shipping === null) throw new Error(`No delivery quote to ${country} for ${externalId}.`);
  const { baseMinor, converted } = await sourceCostToBase(
    toMinor(item + shipping, cap.currency),
    cap.currency,
    base
  );
  if (!converted) throw new Error(`No exchange rate for ${cap.currency}.`);
  return { variant: v, item, shipping, costMinor: baseMinor };
}

async function supplierRow(cap: Listing) {
  const name = cap.supplierName?.trim() || 'ALIEXPRESS supplier';
  const found = await prisma.supplier.findFirst({ where: { name, platform: 'ALIEXPRESS' } });
  return (
    found ??
    prisma.supplier.create({
      data: { name, platform: 'ALIEXPRESS', storeUrl: cap.supplierStoreUrl },
    })
  );
}

export async function POST(request: Request) {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
    }
    throw err;
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message }, { status: 400 });
  }
  const input = parsed.data;

  try {
    if (input.inspect) {
      const cap = await listing(input.inspect);
      const first = cap.variants.find((v) => v.skuId);
      const freight = first?.skuId
        ? await freightFor(input.inspect, String(first.skuId), input.country)
        : null;
      return NextResponse.json({
        title: cap.title,
        supplierName: cap.supplierName,
        currency: cap.currency,
        freight,
        images: cap.images,
        videos: cap.videos,
        variants: cap.variants,
      });
    }

    if (!input.productId && !input.handle) {
      return NextResponse.json({ error: 'Say which product.' }, { status: 400 });
    }
    const product = await prisma.product.findFirst({
      where: input.productId ? { id: input.productId } : { handle: input.handle },
      include: { source: true, variants: { orderBy: { position: 'asc' } }, images: true },
    });
    if (!product?.source) {
      return NextResponse.json({ error: 'No such supplier product.' }, { status: 404 });
    }
    const source = product.source;

    const [settings, rules] = await Promise.all([getStoreSettings(), getPricingRules()]);
    const raw = (source.raw ?? {}) as Record<string, unknown>;

    const mainId = input.supplier?.externalId ?? source.externalId;
    const skuFor = new Map(
      product.variants.map((v) => [
        v.id,
        input.supplier ? input.supplier.skus[v.id] : v.supplierVariantId,
      ])
    );
    const unmapped = product.variants.filter((v) => !skuFor.get(v.id));
    if (unmapped.length > 0) {
      return NextResponse.json(
        { error: `No supplier SKU for: ${unmapped.map((v) => v.title).join(', ')}` },
        { status: 422 }
      );
    }
    if (input.supplier && mainId !== source.externalId) {
      const clash = await prisma.supplierProduct.findFirst({
        where: { platform: 'ALIEXPRESS', externalId: mainId, NOT: { id: source.id } },
        select: { product: { select: { title: true } } },
      });
      if (clash) {
        return NextResponse.json(
          { error: `That listing already belongs to "${clash.product.title}".` },
          { status: 409 }
        );
      }
    }

    const mainCap = await listing(mainId);

    /* Add-ons: re-costed when given, otherwise whatever is already stored. */
    const extras = await Promise.all(
      (input.addOns ?? []).map(async (a) => {
        const cap = await listing(a.externalId);
        return { a, cap, cost: await landed(cap, a.externalId, a.skuId, input.country, settings.baseCurrency) };
      })
    );
    const addOnCost = input.addOns
      ? extras.reduce((n, e) => n + e.cost.costMinor, 0)
      : readAddOns(raw).reduce((n, a) => n + a.costMinor, 0);

    const rows = [];
    for (const v of product.variants) {
      const cost = await landed(mainCap, mainId, skuFor.get(v.id)!, input.country, settings.baseCurrency);
      const costMinor = cost.costMinor + addOnCost;
      const priceMinor = input.priceMinor ?? v.priceMinor;
      const audit = auditMargin(priceMinor, costMinor, rules);
      rows.push({
        id: v.id,
        variant: v.title,
        buys: cost.variant.options,
        skuId: skuFor.get(v.id)!,
        stock: cost.variant.stock ?? null,
        imageUrl: cost.variant.imageUrl ?? null,
        itemPrice: cost.item,
        shipping: cost.shipping,
        before: { costMinor: v.costMinor, priceMinor: v.priceMinor },
        costMinor,
        priceMinor,
        audit,
      });
    }

    const losing = rows.filter((r) => r.priceMinor <= r.costMinor);
    if (losing.length > 0) {
      return NextResponse.json(
        { error: 'At or below landed cost. Nothing was saved.', rows },
        { status: 422 }
      );
    }

    const report = {
      applied: false,
      productId: product.id,
      status: product.status,
      title: { before: product.title, after: input.title ?? product.title },
      supplier: { before: source.externalId, after: mainId, name: mainCap.supplierName },
      addOns: extras.map((e) => ({
        label: e.a.label,
        buys: e.cost.variant.options,
        stock: e.cost.variant.stock ?? null,
        supplier: e.cap.supplierName,
        costMinor: e.cost.costMinor,
      })),
      rows,
    };
    if (!input.apply) return NextResponse.json(report);

    const mainSupplier = input.supplier ? await supplierRow(mainCap) : null;
    const addOns: AddOn[] = [];
    for (const e of extras) {
      addOns.push({
        label: e.a.label,
        supplierId: (await supplierRow(e.cap)).id,
        sourceUrl: urlOf(e.a.externalId),
        skuId: e.a.skuId,
        imageUrl: e.cost.variant.imageUrl,
        costMinor: e.cost.costMinor,
      });
    }

    const at = new Date().toISOString();
    await prisma.$transaction([
      prisma.product.update({
        where: { id: product.id },
        data: {
          title: input.title,
          descriptionHtml: input.descriptionHtml,
          seoTitle: input.seoTitle,
          seoDescription: input.seoDescription,
        },
      }),
      ...(input.images
        ? [
            prisma.productImage.deleteMany({ where: { productId: product.id } }),
            prisma.productImage.createMany({
              data: input.images.map((url, position) => ({
                productId: product.id,
                url,
                position,
                alt: input.title ?? product.title,
              })),
            }),
          ]
        : []),
      ...rows.map((r) =>
        prisma.variant.update({
          where: { id: r.id },
          data: {
            ...(input.order?.includes(r.id) ? { position: input.order.indexOf(r.id) } : {}),
            supplierVariantId: r.skuId,
            costMinor: r.costMinor,
            priceMinor: r.priceMinor,
            sourceCostMinor: toMinor(r.itemPrice, mainCap.currency),
            sourceCostCurrency: mainCap.currency,
            ...(r.imageUrl ? { imageUrl: r.imageUrl } : {}),
          },
        })
      ),
      prisma.supplierProduct.update({
        where: { id: source.id },
        data: {
          ...(mainSupplier
            ? { supplierId: mainSupplier.id, externalId: mainId, sourceUrl: urlOf(mainId) }
            : {}),
          sourceCurrency: mainCap.currency,
          sourcePriceMinor: toMinor(Math.min(...rows.map((r) => r.itemPrice)), mainCap.currency),
          shippingCostMinor: toMinor(rows[0].shipping, mainCap.currency),
          lastCheckedAt: new Date(),
          raw: {
            ...raw,
            ...(input.addOns ? { addOns } : {}),
            ...(mainSupplier && mainId !== source.externalId
              ? {
                  videos: mainCap.videos ?? [],
                  supplierRating: mainCap.rating ?? null,
                  supplierReviewCount: mainCap.reviewCount ?? null,
                  /* Kept so a swap can be undone. */
                  previousSupplier: {
                    externalId: source.externalId,
                    supplierId: source.supplierId,
                    skus: Object.fromEntries(product.variants.map((v) => [v.id, v.supplierVariantId])),
                    at,
                  },
                }
              : {}),
            /* A title set by hand is final: stop the cron renaming it. */
            ...(input.title
              ? { shopTitle: { status: 'kept', reason: 'set by hand', at } }
              : {}),
          } as never,
        },
      }),
    ]);

    return NextResponse.json({ ...report, applied: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed. Nothing was saved.' },
      { status: 502 }
    );
  }
}
