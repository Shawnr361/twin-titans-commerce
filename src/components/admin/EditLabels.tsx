'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * Name a supplier's opaque option values.
 *
 * The 3-in-1 broom set's Color axis is "gary-1" … "white-7" — the seller's own
 * wording, with nothing in the listing saying what the numbers mean. The store
 * must not guess, but a merchant who opens the listing and reads the photos
 * knows, and this is where that knowledge goes.
 *
 * The supplier's value stays visible beside each box, so it is always obvious
 * which option is being renamed and what it was called underneath. Emptying a
 * box restores the supplier's wording.
 *
 * Nothing here touches what we buy against: optionValues, the supplier SKU and
 * the variant id are untouched, so a label can never misdirect an order.
 */
export function EditLabels({
  productId,
  axes,
  current,
}: {
  productId: string;
  axes: { axis: string; values: string[] }[];
  current: Record<string, Record<string, string>>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, Record<string, string>>>(() => {
    const seed: Record<string, Record<string, string>> = {};
    for (const { axis, values } of axes) {
      seed[axis] = {};
      for (const raw of values) seed[axis][raw] = current?.[axis]?.[raw] ?? '';
    }
    return seed;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (axes.length === 0) return null;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/products/labels', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ productId, labels: draft }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error ?? 'Could not save the labels.');
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-xs text-greige transition-colors hover:text-verdigris"
      >
        Edit labels
      </button>
    );
  }

  return (
    <div className="mt-3 space-y-3 border-t border-rule pt-3">
      <p className="text-xs text-quiet">
        Rename what shoppers see. Leave a box empty to keep the supplier&rsquo;s own wording.
      </p>

      {axes.map(({ axis, values }) => (
        <div key={axis} className="space-y-1.5">
          <p className="label text-xs">{axis}</p>
          {values.map((raw) => (
            <div key={raw} className="flex items-center gap-2">
              <span className="w-24 shrink-0 truncate text-xs text-quiet" title={raw}>
                {raw}
              </span>
              <input
                type="text"
                value={draft[axis]?.[raw] ?? ''}
                placeholder={raw}
                maxLength={120}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, [axis]: { ...d[axis], [raw]: e.target.value } }))
                }
                className="field w-full py-1.5 text-sm"
              />
            </div>
          ))}
        </div>
      ))}

      {error && <p className="text-xs text-warn">{error}</p>}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="btn btn-secondary px-4 py-1.5 text-xs"
        >
          {busy ? 'Saving…' : 'Save labels'}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
          className="text-xs text-quiet hover:text-onyx"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
