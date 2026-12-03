/**
 * Merchant-supplied names for a supplier's opaque option values.
 *
 * WHY THIS EXISTS
 * ---------------
 * The 3-in-1 broom set arrived with a single Color axis whose values are
 * literally "gary-1" … "gary-7" and "white-1" … "white-7". That is the
 * seller's own wording — there is no size field being discarded at import, and
 * the listing never states what the numbers mean. The costs say plainly that
 * the "-1" options are one thing and the rest are another (₦10,889 against
 * ₦35,927), but "a 3.3x price step" is evidence of a multi-pack, not a
 * statement of one.
 *
 * So the store cannot name them and must not try: the Specification block
 * promises that anything the supplier did not state is left out rather than
 * guessed at, and inventing "4-piece set" would break exactly that promise.
 *
 * A HUMAN CAN NAME THEM, THOUGH
 * -----------------------------
 * A merchant who opens the listing and reads the photos knows what the tiers
 * are. This is where that knowledge goes. It is the one honest route from
 * "gary-2" to "Grey — 4-piece set": a person asserting a fact they checked,
 * not a script inferring one from a price gap. It also fixes "gary", which is
 * the supplier's misspelling of grey and equally not ours to silently correct.
 *
 * KEYED BY OPTION VALUE, NOT VARIANT ID
 * -------------------------------------
 * Variant ids are regenerated when a product is re-imported, so overrides
 * keyed by id would quietly evaporate on the next capture — and the merchant
 * would have to redo the work without being told it was lost. The supplier's
 * option value survives a re-import, so the labels follow the product.
 *
 * DISPLAY ONLY
 * ------------
 * optionValues, the supplier SKU and the variant id are untouched, because
 * those are what an order is matched and fulfilled against. Renaming what a
 * shopper reads is safe; renaming what we buy against is not. Same division
 * the option-label cleaner already draws.
 *
 * STORED IN Setting, NOT A NEW COLUMN
 * -----------------------------------
 * A column means a MySQL migration on shared hosting for what is a sparse map
 * most products never use. The key-value Setting table already carries this
 * class of data.
 */

export const VARIANT_LABELS_KEY = 'variantLabels';

/** productId → option axis → the supplier's raw value → what to show instead. */
export type VariantLabelMap = Record<string, Record<string, Record<string, string>>>;

/** The merchant's name for one option value, or null when they have not set one. */
export function labelOverride(
  map: VariantLabelMap | null | undefined,
  productId: string,
  axis: string,
  rawValue: string
): string | null {
  const label = map?.[productId]?.[axis]?.[rawValue];
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Rewrite a variant's displayed title from the merchant's labels.
 *
 * The shape mirrors what the importer builds — "Color: gary-2", and
 * "Color: gary-2 / Size: L" across two axes — so an overridden title drops
 * into the picker and the Specification block unchanged. Axes the merchant
 * has not named keep the supplier's wording, so a half-finished job still
 * reads correctly rather than losing the un-named half.
 */
export function displayTitle(
  map: VariantLabelMap | null | undefined,
  productId: string,
  optionValues: Record<string, string> | null | undefined,
  fallback: string
): string {
  const entries = Object.entries(optionValues ?? {}).filter(([name, value]) => name && value);
  if (entries.length === 0) return fallback;

  let changed = false;
  const parts = entries.map(([axis, raw]) => {
    const override = labelOverride(map, productId, axis, raw);
    if (override) changed = true;
    return `${axis}: ${override ?? raw}`;
  });

  // Untouched products keep the title the importer wrote, byte for byte.
  return changed ? parts.join(' / ') : fallback;
}

/** The option values the merchant can name, per axis, in first-seen order. */
export function nameableValues(
  variants: { optionValues?: Record<string, string> | null }[]
): { axis: string; values: string[] }[] {
  const byAxis = new Map<string, string[]>();
  for (const v of variants) {
    for (const [axis, raw] of Object.entries(v.optionValues ?? {})) {
      if (!axis || !raw) continue;
      if (!byAxis.has(axis)) byAxis.set(axis, []);
      const list = byAxis.get(axis)!;
      if (!list.includes(raw)) list.push(raw);
    }
  }
  return [...byAxis.entries()].map(([axis, values]) => ({ axis, values }));
}

/**
 * Merge one product's labels into the stored map.
 *
 * An empty string CLEARS an override rather than storing a blank, so a
 * merchant can undo a name by emptying the box — the obvious gesture, and
 * without it the only way back to the supplier's wording would be retyping it
 * exactly. A product left with no labels at all drops out entirely instead of
 * leaving an empty husk behind.
 */
export function mergeLabels(
  map: VariantLabelMap,
  productId: string,
  incoming: Record<string, Record<string, string>>
): VariantLabelMap {
  const next: VariantLabelMap = { ...map };
  const forProduct: Record<string, Record<string, string>> = { ...(next[productId] ?? {}) };

  for (const [axis, values] of Object.entries(incoming ?? {})) {
    const axisMap: Record<string, string> = { ...(forProduct[axis] ?? {}) };
    for (const [raw, label] of Object.entries(values ?? {})) {
      const trimmed = String(label ?? '').trim();
      if (trimmed) axisMap[raw] = trimmed;
      else delete axisMap[raw];
    }
    if (Object.keys(axisMap).length > 0) forProduct[axis] = axisMap;
    else delete forProduct[axis];
  }

  if (Object.keys(forProduct).length > 0) next[productId] = forProduct;
  else delete next[productId];

  return next;
}
