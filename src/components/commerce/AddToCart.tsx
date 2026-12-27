'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Magnetic } from '@/components/motion/Magnetic';
import { IconBag, IconCheck, IconMinus, IconPlus } from '@/components/icons';
import { CART_CHANGED_EVENT, openCartDrawer } from './CartDrawer';
import { Price } from './Price';
import { pickerLabels } from '@/lib/vendor';
import { pickerVariants } from '@/lib/suppliers/variantAudit';
import { useVariantMedia } from './VariantMediaContext';
import { trackClient } from '@/components/analytics/Pixels';
import { fromMinor } from '@/lib/money';


export interface VariantOption {
  id: string;
  /**
   * Ad-platform content id. Must match the `id` column of the catalogue feed
   * and the id the server sends with the Purchase event, or the platforms
   * cannot tie a conversion to the product that was advertised.
   */
  sku?: string | null;
  title: string;
  priceMinor: number;
  compareAtMinor: number | null;
  imageUrl: string | null;
  available: boolean;
  options: Record<string, string>;
}

/**
 * Variant selection, quantity and the buy controls.
 *
 * Unavailable variants stay visible but struck through rather than being
 * removed — a customer who came for a colour that has sold out needs to see
 * that it exists and is gone, not silently wonder whether they misremembered.
 */
export function AddToCart({
  variants,
  currency,
  onVariantChange,
  initialVariantId,
}: {
  variants: VariantOption[];
  currency: string;
  onVariantChange?: (v: VariantOption) => void;
  /**
   * Opened from a link naming one option (?variant=), e.g. a Google Shopping
   * listing. Rendered selected on the server, so the price shown is that
   * option's price — the one Google was sent.
   */
  initialVariantId?: string;
}) {
  const router = useRouter();
  const { showImage } = useVariantMedia();

  /*
   * What the shopper is actually offered.
   *
   * A supplier that pads its option list — the 3-in-1 broom set shipped
   * fourteen buttons for two colours, twelve of them at one price with one
   * image — produces a row nobody can read. Duplicates collapse to one
   * button each; every variant remains orderable, and the one a ?variant=
   * link named is never hidden, so a Google Shopping click still opens on
   * the price it advertised.
   */
  const shown = pickerVariants(variants, initialVariantId);

  const [selectedId, setSelectedId] = useState(
    (initialVariantId && variants.some((v) => v.id === initialVariantId) ? initialVariantId : null) ??
      shown.find((v) => v.available)?.id ??
      shown[0]?.id
  );
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);

  const selected = variants.find((v) => v.id === selectedId) ?? variants[0];

  /*
   * On a phone the buy buttons scroll away while the shopper reads, and an ad
   * visitor who is convinced halfway down should not have to hunt for them.
   * The bar shows only once the real buttons are above the viewport.
   */
  const actionsRef = useRef<HTMLDivElement>(null);
  const [scrolledPast, setScrolledPast] = useState(false);
  useEffect(() => {
    const el = actionsRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) =>
      setScrolledPast(!entry.isIntersecting && entry.boundingClientRect.top < 0)
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  /*
   * Computed across the whole set, not per button: telling "Default" from
   * "Default" requires knowing the others exist.
   */
  const labels = pickerLabels(shown.map((v) => v.title));
  const labelFor = (id: string) => labels[shown.findIndex((v) => v.id === id)] ?? '';

  const select = (v: VariantOption) => {
    setSelectedId(v.id);
    setAdded(false);
    showImage(v.imageUrl);
    onVariantChange?.(v);
  };

  const add = async (buyNow: boolean) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/cart', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ variantId: selected.id, quantity }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? 'Could not add to bag.');

      setAdded(true);
      router.refresh();

      /*
       * Fired only after the server accepted the line. Firing on click would
       * count adds that failed on stock or price, and those are exactly the
       * sessions that never convert — the algorithm would learn from them.
       */
      const contents = [
        {
          id: selected.sku || selected.id,
          quantity,
          price: fromMinor(selected.priceMinor, currency),
          title: selected.title,
        },
      ];
      trackClient('AddToCart', {
        currency,
        value: fromMinor(selected.priceMinor * quantity, currency),
        contents,
      });

      if (buyNow) {
        /*
         * No InitiateCheckout here: the checkout page fires it on arrival.
         * Sending it from both counted every buy-now twice, which halves the
         * apparent cost per checkout and teaches the ad platform a lie.
         */
        router.push('/checkout');
        return;
      }

      // Open the bag rather than navigating away — the customer keeps their
      // place, which is the whole point of the drawer.
      window.dispatchEvent(new CustomEvent(CART_CHANGED_EVENT));
      openCartDrawer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  if (!selected) {
    return <p className="text-body text-greige">This product has no options configured.</p>;
  }

  const reduced =
    selected.compareAtMinor && selected.compareAtMinor > selected.priceMinor
      ? Math.round((1 - selected.priceMinor / selected.compareAtMinor) * 100)
      : 0;

  return (
    <div className="space-y-8">
      {/* Price */}
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <Price
          minor={selected.priceMinor}
          currency={currency}
          className="font-display text-d3 text-onyx"
        />
        {reduced > 0 && selected.compareAtMinor && (
          <>
            <Price minor={selected.compareAtMinor} currency={currency} className="text-body" strike />
            <span className="tag tag-sale">−{reduced}%</span>
          </>
        )}
      </div>

      {/* Variants */}
      {shown.length > 1 && (
        <fieldset>
          <legend className="label mb-3">
            Option
            <span className="ml-2 normal-case tracking-normal text-onyx">
              {labelFor(selected.id)}
            </span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {shown.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => select(v)}
                disabled={!v.available}
                aria-pressed={v.id === selectedId}
                className={`border px-4 py-2.5 text-label transition-colors duration-1 ${
                  v.id === selectedId
                    ? 'border-onyx bg-onyx text-bone'
                    : 'border-ruleStrong text-ink hover:border-onyx'
                } ${!v.available ? 'cursor-not-allowed text-quiet line-through opacity-50' : ''}`}
              >
                {labelFor(v.id)}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {/* Quantity + actions */}
      <div ref={actionsRef} className="space-y-3">
        <div className="flex items-stretch gap-3">
          <div className="flex items-center border border-ruleStrong">
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              disabled={quantity <= 1}
              className="px-4 py-3 text-greige transition-colors hover:text-onyx disabled:opacity-30"
              aria-label="Decrease quantity"
            >
              <IconMinus size={14} />
            </button>
            <span className="min-w-8 text-center text-body tabular-nums" aria-live="polite">
              {quantity}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.min(99, q + 1))}
              className="px-4 py-3 text-greige transition-colors hover:text-onyx"
              aria-label="Increase quantity"
            >
              <IconPlus size={14} />
            </button>
          </div>

          <Magnetic className="flex-1">
            <button
              type="button"
              onClick={() => add(false)}
              disabled={busy || !selected.available}
              className="btn btn-primary sheen w-full"
            >
              {added && !busy ? <IconCheck size={16} /> : <IconBag size={16} />}
              {busy ? 'Adding…' : added ? 'Added to bag' : 'Add to bag'}
            </button>
          </Magnetic>
        </div>

        <button
          type="button"
          onClick={() => add(true)}
          disabled={busy || !selected.available}
          className="btn btn-secondary w-full"
        >
          Buy it now
        </button>
      </div>

      {/* pr-28 leaves the corner to the chat button, which floats above this. */}
      {scrolledPast && selected.available && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-4 border-t border-rule bg-[rgb(var(--paper))] py-3 pl-5 pr-28 pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:hidden">
          <Price
            minor={selected.priceMinor}
            currency={currency}
            className="font-display text-body text-onyx"
          />
          <button
            type="button"
            onClick={() => add(true)}
            disabled={busy}
            className="btn btn-primary flex-1 !px-3"
          >
            {busy ? 'Adding…' : 'Buy now'}
          </button>
        </div>
      )}

      {!selected.available && (
        <p className="text-body text-warn">
          This option is sold out. Choose another, or contact us and we will tell you when it
          returns.
        </p>
      )}

      {error && (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
