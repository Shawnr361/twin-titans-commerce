/**
 * Who this shop legally is.
 *
 * WHY IT IS ITS OWN MODULE
 * ------------------------
 * These details used to live inside src/content/policies.ts and were therefore
 * only ever seen by someone who opened Terms or Privacy and read to the end.
 * Google's Shopping review read that as a shop hiding who runs it and stopped
 * every product in the catalogue from showing ("Misrepresentation — prevents
 * all products from showing in all countries", 10 December 2026).
 *
 * Its first instruction is to "provide transparency about your business
 * identity, business model, policies and how customers can interact with you".
 * A registered company buried on page four of the terms is not transparency,
 * so the same facts now also appear in the footer of every page, on About, on
 * Contact, and in the Organization markup a crawler reads. One module, so they
 * can never drift apart and start contradicting each other — which is itself
 * the thing the policy is looking for.
 *
 * THIS IS THE SHOP, NOT A HOME
 * ----------------------------
 * The address below is the trading premises in Abeokuta. A second address in
 * Kaduna exists on some older records; it is a private home and must never
 * appear here or anywhere customer-facing.
 *
 * REGISTER SPELLING IS REPRODUCED, NOT CORRECTED
 * ----------------------------------------------
 * "Prinnacle" is how the Corporate Affairs Commission record reads. An
 * identity statement whose job is to be checkable against a public register
 * has to match that register, typo and all.
 */

export const BUSINESS = {
  legalName: 'THE TWIN TITANS LTD',
  /** Corporate Affairs Commission registration, filed 14 January 2025. */
  rcNumber: '8177973',
  registrar: 'Corporate Affairs Commission, Nigeria',

  /**
   * The single line used in legal prose. City and postcode are spelled out
   * because Google Merchant Center stores them as separate required fields,
   * and the Misrepresentation check compares that record against this page.
   */
  address:
    'Shop 1 and 2, Late Ganiyu Adegboyega Shopping Complex, Prinnacle Junction, Ijaye-Titun Rounder, Abeokuta 110001, Ogun State, Nigeria',

  /*
   * The same address split for schema.org PostalAddress. Kept beside the one
   * line rather than parsed out of it: a regex over a Nigerian address that
   * carries a shopping-complex name and a junction would be guesswork, and a
   * crawler comparing the markup against the page is exactly who would notice
   * it guessing wrong.
   */
  postal: {
    streetAddress:
      'Shop 1 and 2, Late Ganiyu Adegboyega Shopping Complex, Prinnacle Junction, Ijaye-Titun Rounder',
    addressLocality: 'Abeokuta',
    addressRegion: 'Ogun State',
    postalCode: '110001',
    addressCountry: 'NG',
  },
} as const;

/**
 * "THE TWIN TITANS LTD (RC 8177973)" — the one-line form for a footer or a
 * caption, where the full address would not fit.
 */
export function registeredAs(): string {
  return BUSINESS.rcNumber
    ? `${BUSINESS.legalName} (RC ${BUSINESS.rcNumber})`
    : BUSINESS.legalName;
}
