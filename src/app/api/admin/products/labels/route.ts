import { NextResponse } from 'next/server';
import { z } from 'zod';
import { UnauthorizedError, requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { readSetting, writeSetting } from '@/lib/settings';
import {
  VARIANT_LABELS_KEY,
  mergeLabels,
  type VariantLabelMap,
} from '@/lib/variantLabels';

export const dynamic = 'force-dynamic';

/**
 * Name a supplier's opaque option values.
 *
 * "gary-2" becomes "Grey — 4-piece set" because a merchant opened the listing
 * and read the photos. The store itself must never make that call: the price
 * step between the tiers is evidence of a multi-pack, not a statement of one,
 * and the Specification block promises not to guess. See src/lib/variantLabels.
 *
 * WRITES DISPLAY TEXT AND NOTHING ELSE
 * ------------------------------------
 * No variant row, optionValues field or supplier SKU is touched, so this
 * cannot change what an order is fulfilled against. The worst a bad label can
 * do is read oddly, which is recoverable by typing a better one; the worst a
 * renamed SKU could do is ship the wrong goods, which is not.
 *
 * EMPTY CLEARS
 * ------------
 * Sending "" for a value removes the override and restores the supplier's own
 * wording, because emptying the box is how anyone expects to undo this.
 */
const schema = z.object({
  productId: z.string().min(1),
  /** axis → supplier's raw value → the merchant's label ("" clears it). */
  labels: z.record(z.string(), z.record(z.string(), z.string())),
});

export async function PATCH(request: Request) {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
    }
    throw err;
  }

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: 'A productId and a labels map are required.' }, { status: 400 });
  }
  const { productId, labels } = parsed.data;

  /*
   * Refuse an unknown product rather than accumulating labels for ids that no
   * longer exist — the map is read on every product page, and junk in it is
   * never noticed because it simply never matches.
   */
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, title: true },
  });
  if (!product) {
    return NextResponse.json({ error: 'No such product.' }, { status: 404 });
  }

  const current = await readSetting<VariantLabelMap>(VARIANT_LABELS_KEY, {});
  const next = mergeLabels(current, productId, labels);
  await writeSetting(VARIANT_LABELS_KEY, next);

  const named = Object.values(next[productId] ?? {}).reduce(
    (n, axis) => n + Object.keys(axis).length,
    0
  );
  return NextResponse.json({ ok: true, productId, named });
}
