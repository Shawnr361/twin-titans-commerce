/**
 * Catch options a shopper cannot tell apart.
 *
 * WHAT WENT WRONG
 * ---------------
 * The 3-in-1 broom set reached the storefront with FOURTEEN option buttons —
 * gary-1…gary-7 and white-1…white-7 — for a product with exactly two colours.
 * The supplier had crammed a second dimension (pack size) into the Color axis
 * and then padded it: twelve of those fourteen SKUs carry the SAME price
 * (₦35,926.73 landed) and the SAME image. Only the "-1" pair differ.
 *
 * So eleven of the fourteen buttons offered the shopper a choice with no
 * consequence and no way to tell which was which. The importer was not at
 * fault — it mirrored the listing faithfully, which is the right default. The
 * gap was that nothing downstream ever asked whether the result was coherent.
 *
 * WHY THIS ONLY REPORTS
 * ---------------------
 * The obvious fix — merge or delete the duplicates — is the one thing this
 * must not do on its own. A variant is what an order is fulfilled against:
 * collapsing two SKUs that merely LOOK alike risks ordering the wrong goods,
 * and the customer finds out when the parcel arrives. The same reasoning
 * already governs skuLookup and tidy, and it governs here. This names the
 * products and leaves the decision to a human.
 *
 * WHY ALL THREE CONDITIONS
 * ------------------------
 * Price alone is far too eager: "Red" and "Blue" at one price are a perfectly
 * good choice. Price AND image is still not enough — a supplier that simply
 * never shot per-colour photos would trip it. The deciding signal is the third
 * one: the labels collapse to the same stem once a trailing number is removed,
 * so even the NAME carries nothing a shopper could act on. "gary-2" and
 * "gary-7" say the same word twice; "Red" and "Blue" do not.
 */

export interface AuditableVariant {
  title: string;
  priceMinor: number;
  imageUrl?: string | null;
}

export interface RedundantGroup {
  /** The shared label stem, e.g. "gary". */
  stem: string;
  priceMinor: number;
  /** Every label in the group, in the order given. */
  labels: string[];
}

/**
 * Strip a trailing index off an option label: "gary-7" → "gary", "white 2" →
 * "white", "Pack-3" → "Pack".
 *
 * Deliberately only a TRAILING number after a separator. "3-in-1" keeps its
 * leading 3, and "64GB" is untouched — a size is not an index, and treating it
 * as one would merge two real choices.
 */
export function labelStem(raw: string): string {
  const base = String(raw ?? '')
    .trim()
    .replace(/[\s_/-]*\d+\s*$/, '')
    .trim();
  // A label that is nothing BUT a number has no stem to speak of.
  return base.toLowerCase();
}

/**
 * Groups of variants that a shopper cannot distinguish: same price, same
 * image, and labels that differ only by a trailing index.
 *
 * Only groups of two or more are returned; a lone variant is never redundant.
 */
export function redundantVariantGroups(variants: AuditableVariant[]): RedundantGroup[] {
  const buckets = new Map<string, { stem: string; priceMinor: number; labels: string[] }>();

  for (const v of variants) {
    const stem = labelStem(v.title);
    // No stem means the label was only an index; there is nothing to compare.
    if (!stem) continue;
    const key = `${stem}\u0000${v.priceMinor}\u0000${v.imageUrl ?? ''}`;
    const found = buckets.get(key);
    if (found) found.labels.push(v.title);
    else buckets.set(key, { stem, priceMinor: v.priceMinor, labels: [v.title] });
  }

  return [...buckets.values()].filter((g) => g.labels.length > 1);
}

/**
 * How many option buttons could be removed without a shopper losing a single
 * real choice. One of each group is kept, so a group of six costs five.
 */
export function redundantChoiceCount(variants: AuditableVariant[]): number {
  return redundantVariantGroups(variants).reduce((n, g) => n + g.labels.length - 1, 0);
}

/**
 * How many choices a shopper can actually tell apart.
 *
 * This is the number the Specification block should print, not
 * variants.length: the broom set offered "14 options available" when four of
 * them were real, which overstates the range and sends the shopper hunting for
 * a difference that is not there.
 */
export function distinguishableCount(variants: AuditableVariant[]): number {
  return variants.length - redundantChoiceCount(variants);
}

export interface SpecVariant {
  priceMinor: number;
  imageUrl?: string | null;
  optionValues?: Record<string, string> | null;
}

/**
 * The option values worth printing for one axis, in the order first seen.
 *
 * Values whose variants are indistinguishable — same price, same image, same
 * stem — collapse to the first of their group. Nothing is renamed and nothing
 * a shopper could act on is dropped: the survivors are exactly the choices
 * that lead to a different outcome.
 *
 * "gary-7 · gary-6 · … · white-1" (fourteen) becomes "gary-1 · gary-2 ·
 * white-1 · white-2" (four) — still the supplier's own words, because
 * correcting "gary" to "grey" would be guessing at meaning, which is the one
 * thing the Specification block promises not to do.
 */
export function survivingOptionValues(variants: SpecVariant[], name: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of variants) {
    const value = (v.optionValues ?? {})[name];
    if (!value) continue;
    const key = `${labelStem(value)}\u0000${v.priceMinor}\u0000${v.imageUrl ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

export interface PickerVariant extends AuditableVariant {
  id: string;
  available: boolean;
}

/**
 * The options worth putting in front of a shopper, cheapest first.
 *
 * WHY HIDING IS SAFE HERE AND MERGING IS NOT
 * ------------------------------------------
 * Nothing is remapped. Each surviving button still carries its own id and
 * still fulfils against its own supplier SKU, so an order can never be placed
 * against a variant other than the one chosen. What is removed is only the
 * ELEVENTH identical-looking door into the same outcome. That is a different
 * act from merging two SKUs into one, which is what the audit still refuses to
 * do automatically.
 *
 * STOCK DECIDES THE SURVIVOR
 * --------------------------
 * The representative is an AVAILABLE member of its group wherever one exists.
 * Picking blindly would hide six in-stock duplicates behind one that is sold
 * out, turning a padded listing into an unbuyable one — a worse bug than the
 * clutter it set out to fix. A group with nothing in stock still shows one
 * button, struck through, because a shopper who came for it needs to see that
 * it exists and is gone.
 *
 * A DEEP-LINKED OPTION IS NEVER HIDDEN
 * ------------------------------------
 * `keepId` is the variant a ?variant= link named — a Google Shopping listing
 * sends the shopper to one exact option at one exact price. If that option
 * were collapsed away the page would open on a different price than the ad
 * promised, which is both a bad surprise and a feed violation. It always
 * survives, and it is the representative of its own group.
 *
 * CHEAPEST FIRST
 * --------------
 * The supplier's order put gary-7 first, so the page opened at ₦50,999 on a
 * product whose entry price is ₦14,999 — the dearest option as the shopper's
 * first impression. Ascending price makes the opening price the honest one
 * and gives the row an order a human can follow.
 */
export function pickerVariants<T extends PickerVariant>(variants: T[], keepId?: string | null): T[] {
  const groups = new Map<string, T[]>();
  const order: string[] = [];

  for (const v of variants) {
    const stem = labelStem(v.title);
    // No stem, or nothing to compare: it stands alone and is always shown.
    const key = stem
      ? `${stem}\u0000${v.priceMinor}\u0000${v.imageUrl ?? ''}`
      : `\u0001${v.id}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(v);
  }

  const chosen = order.map((key) => {
    const group = groups.get(key)!;
    return (
      (keepId ? group.find((v) => v.id === keepId) : undefined) ??
      group.find((v) => v.available) ??
      group[0]
    );
  });

  // Stable: equal prices keep the supplier's own ordering.
  return chosen
    .map((v, i) => ({ v, i }))
    .sort((a, b) => a.v.priceMinor - b.v.priceMinor || a.i - b.i)
    .map((x) => x.v);
}

/** A one-line summary for the audit, e.g. "11 of 14 — gary-2…gary-7, white-2…white-7". */
export function describeRedundancy(variants: AuditableVariant[]): string | null {
  const groups = redundantVariantGroups(variants);
  if (groups.length === 0) return null;
  const redundant = groups.reduce((n, g) => n + g.labels.length - 1, 0);
  const shown = groups
    .slice(0, 3)
    .map((g) => `${g.labels[0]}…${g.labels[g.labels.length - 1]}`)
    .join(', ');
  return `${redundant} of ${variants.length} — ${shown}`;
}
