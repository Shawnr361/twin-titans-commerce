/**
 * Items bought from a DIFFERENT listing and shipped with a product.
 *
 * "Diffuser + 100ml oil" is one product to the customer and two purchases to
 * us. SupplierProduct holds exactly one listing, so without this the second
 * purchase existed only in somebody's memory - and a customer who paid for a
 * bundle would receive half of it.
 *
 * Stored in SupplierProduct.raw.addOns, because migrations cannot be run on
 * this host (see src/lib/db.ts).
 */
export interface AddOn {
  /** What the customer was promised, e.g. "100ml tea fragrance oil". */
  label: string;
  supplierId: string;
  sourceUrl: string;
  /** Mandatory: without it placement would fall back to the main item's SKU. */
  skuId: string;
  imageUrl?: string;
  /** Landed cost of one, in base-currency minor units. */
  costMinor: number;
}

/** Read defensively: raw is untyped JSON. A malformed entry throws. */
export function readAddOns(raw: unknown): AddOn[] {
  const list = (raw as { addOns?: unknown } | null | undefined)?.addOns;
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('This product has unreadable add-ons.');
  return list.map((entry) => {
    const a = entry as Partial<AddOn>;
    if (!a?.label || !a.supplierId || !a.sourceUrl || !a.skuId) {
      throw new Error('This product has an incomplete add-on.');
    }
    return { ...a, costMinor: Number(a.costMinor) || 0 } as AddOn;
  });
}

export interface PurchaseLine {
  orderLineItemId: string;
  supplierId: string;
  sourceUrl: string;
  externalVariantId: string | null;
  variantLabel: string | null;
  quantity: number;
  note: string | null;
  costMinor: number;
}

export interface RoutableItem {
  id: string;
  supplierId: string;
  sourceUrl: string;
  supplierVariantId: string | null;
  variantTitle: string;
  quantity: number;
  unitCostMinor: number;
}

/**
 * Every purchase one sold line needs: the item itself, then its add-ons.
 *
 * The variant's cost already includes the add-ons (that is what keeps the
 * margin honest), so they are taken back out of the main purchase here rather
 * than counted twice.
 */
export function purchasesFor(item: RoutableItem, addOns: AddOn[]): PurchaseLine[] {
  const addOnCost = addOns.reduce((sum, a) => sum + a.costMinor, 0);
  return [
    {
      orderLineItemId: item.id,
      supplierId: item.supplierId,
      sourceUrl: item.sourceUrl,
      externalVariantId: item.supplierVariantId,
      variantLabel: item.variantTitle,
      quantity: item.quantity,
      note: null,
      costMinor: Math.max(0, item.unitCostMinor - addOnCost) * item.quantity,
    },
    ...addOns.map((a) => ({
      orderLineItemId: item.id,
      supplierId: a.supplierId,
      sourceUrl: a.sourceUrl,
      externalVariantId: a.skuId,
      variantLabel: a.label,
      quantity: item.quantity,
      note: a.label,
      costMinor: a.costMinor * item.quantity,
    })),
  ];
}
