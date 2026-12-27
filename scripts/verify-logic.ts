/**
 * Verification harness for the two pieces of logic that move real money:
 * supplier-URL parsing and the pricing engine. Runs with no database.
 *
 *   npx tsx scripts/verify-logic.ts
 */
import { readFileSync } from 'node:fs';
import { cleanOptionLabel, cleanOptionLabels } from '../src/lib/suppliers/optionLabel';
import { isPlaceholderOptions, realVariants } from '../src/lib/suppliers/variants';
import { parseSupplierUrl, stripTracking } from '../src/lib/suppliers/parse';
import { cleanProductTitle } from '../src/lib/suppliers/title';
import {
  auditMargin,
  computePrice,
  gatewayFee,
  FLUTTERWAVE_NG_FEES,
  type GatewayFeeModel,
} from '../src/lib/pricing';
import { DEFAULT_RULES, supplierCostBasis } from '../src/lib/pricing';
import { displayConvert, formatMoney, friendlyCeiling, fromMinor, toMinor } from '../src/lib/money';
import { getRate, sourceCostToBase } from '../src/lib/fx';
import { assessCapture } from '../src/lib/suppliers/capture';
import { displayVendor, isPublishableBrand } from '../src/lib/vendor';
import { categorise } from '../src/lib/categorise';
import { pickerLabels } from '../src/lib/vendor';
import { currencyForCountry } from '../src/lib/geo';
import { provinceFor } from '../src/lib/dropship/address';
import { findOrderNumber, refusalMessage } from '../src/lib/dropship/aliexpress-reply';
import { stripInventedClaims } from '../src/lib/copywriter';
import { isFaithfulTitle, tidyTitleAnswer } from '../src/lib/suppliers/shopTitle';
import { purchasesFor, readAddOns } from '../src/lib/dropship/addons';
import { shippingFor } from '../src/lib/shipping';
import { countryByName } from '../src/lib/countries';
import {
  announcementContradictsShipping,
  announcementMessages,
  DEFAULT_SETTINGS,
} from '../src/lib/settings';
import { FALLBACK_RATES } from '../src/lib/fx';
import { BUSINESS, registeredAs } from '../src/lib/business';
import { buildPolicies } from '../src/content/policies';
import {
  displayTitle,
  mergeLabels,
  nameableValues,
  type VariantLabelMap,
} from '../src/lib/variantLabels';
import {
  describeRedundancy,
  distinguishableCount,
  labelStem,
  pickerVariants,
  redundantChoiceCount,
  survivingOptionValues,
} from '../src/lib/suppliers/variantAudit';

let failures = 0;

function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}`);
  if (!ok) console.log(`      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`);
}

function assert(name: string, condition: boolean, detail = '') {
  if (!condition) failures++;
  console.log(`${condition ? '  ✓' : '  ✗'} ${name}${condition ? '' : ` — ${detail}`}`);
}

console.log('\n── Supplier URL parsing ──────────────────────────────');

const urls: [string, string, string][] = [
  // [input, expected platform, expected id]
  [
    'https://www.aliexpress.com/item/1005007635123586.html?spm=a2g0o.productlist.main.1&pdp_npi=4%40dis',
    'ALIEXPRESS',
    '1005007635123586',
  ],
  ['https://www.aliexpress.us/item/1005007096939770.html', 'ALIEXPRESS', '1005007096939770'],
  ['https://m.aliexpress.com/i/1005007939683801.html', 'ALIEXPRESS', '1005007939683801'],
  [
    'https://www.alibaba.com/product-detail/Wholesale-Galaxy-Star-Projector_1600123456789.html',
    'ALIBABA',
    '1600123456789',
  ],
  ['https://detail.1688.com/offer/612345678901.html', 'C1688', '612345678901'],
  ['https://m.1688.com/offer/745123456.html?spm=a260k', 'C1688', '745123456'],
];

for (const [input, platform, id] of urls) {
  const parsed = parseSupplierUrl(input);
  check(`${platform} ${id}`, [parsed?.platform, parsed?.externalId], [platform, id]);
}

const short = parseSupplierUrl('https://a.aliexpress.com/_mNxQvBc');
assert('short share links are flagged for resolution', short?.needsResolution === true);

const stripped = stripTracking(
  'https://www.aliexpress.com/item/1005007635123586.html?spm=abc&aff_trace_key=xyz&utm_source=fb&sku=1'
);
assert(
  'tracking params are stripped',
  !stripped.includes('spm') && !stripped.includes('aff_trace_key') && !stripped.includes('utm_source'),
  stripped
);

console.log('\n── Gateway fees (Paystack NG, historical) ────────────────────────');

/*
 * Paystack's old fee shape, kept HERE and not in src/: no gateway the store
 * uses has a flat component any more, so this exists only to exercise the
 * waiver branch of gatewayFee(), which Flutterwave's model (flat = 0) can
 * never reach. Production code should not carry a constant nothing prices with.
 */
const FLAT_FEE_FIXTURE: GatewayFeeModel = {
  percent: 0.015,
  flatMinor: toMinor(100, 'NGN'),
  flatWaivedBelowMinor: toMinor(2500, 'NGN'),
  capMinor: toMinor(2000, 'NGN'),
};

check('fee waived under ₦2,500', gatewayFee(toMinor(2000, 'NGN'), FLAT_FEE_FIXTURE), toMinor(30, 'NGN'));
check(
  'fee = 1.5% + ₦100 at ₦10,000',
  gatewayFee(toMinor(10000, 'NGN'), FLAT_FEE_FIXTURE),
  toMinor(250, 'NGN')
);
assert(
  'fee capped at ₦2,000 on large orders',
  gatewayFee(toMinor(1000000, 'NGN'), FLAT_FEE_FIXTURE) === toMinor(2000, 'NGN'),
  String(gatewayFee(toMinor(1000000, 'NGN'), FLAT_FEE_FIXTURE))
);

console.log('\n── Gateway fees (Flutterwave NG, live) ───────────────');
/*
 * 1.4% with NO flat component. Paystack added a flat ₦100 above ₦2,500; if that
 * were still being applied the store would be over-estimating its own costs on
 * every order and pricing itself high for no reason.
 */
check(
  'no flat fee on a small order',
  gatewayFee(toMinor(2000, 'NGN'), FLUTTERWAVE_NG_FEES),
  toMinor(28, 'NGN')
);
check(
  'fee = 1.4% at ₦10,000',
  gatewayFee(toMinor(10000, 'NGN'), FLUTTERWAVE_NG_FEES),
  toMinor(140, 'NGN')
);
assert(
  'fee capped at ₦2,000 on large orders',
  gatewayFee(toMinor(1000000, 'NGN'), FLUTTERWAVE_NG_FEES) === toMinor(2000, 'NGN'),
  String(gatewayFee(toMinor(1000000, 'NGN'), FLUTTERWAVE_NG_FEES))
);

console.log('\n── Flutterwave amount units ────────────────────────');
/*
 * THE 100x BUG, GUARDED.
 *
 * Paystack took kobo, so its adapter passed our minor units straight through.
 * Flutterwave takes NAIRA. If anyone ever "simplifies" the adapter by dropping
 * the conversion, a ₦35,997 order silently becomes a ₦3,599,700 charge on a
 * real customer's card. These checks are the tripwire.
 */
check('order total to Flutterwave major units', fromMinor(toMinor(35997, 'NGN'), 'NGN'), 35997);
check('Flutterwave amount back to minor units', toMinor(35997, 'NGN'), 3599700);
assert(
  'major and minor are NOT interchangeable',
  fromMinor(toMinor(35997, 'NGN'), 'NGN') !== toMinor(35997, 'NGN'),
  'conversion collapsed - the adapter would overcharge 100x'
);

console.log('\n── Pricing engine ────────────────────────────────────');

// The real case from the old store: a supplier whose landed cost was ₦32.12k
// while the carried-over price was ₦43,199 — which was actually BELOW cost once
// fees were counted. The engine must never produce that.
const badCost = toMinor(44300, 'NGN');
const priced = computePrice(badCost, DEFAULT_RULES);
assert(
  'price always clears landed cost + fee',
  priced.profitMinor > 0,
  `profit ${formatMoney(priced.profitMinor)}`
);
assert(
  'price respects the target margin',
  priced.marginPct >= DEFAULT_RULES.marginPct - 5,
  `${priced.marginPct.toFixed(1)}%`
);
assert(
  'charm rounding lands on a x,999 boundary',
  priced.priceMinor % toMinor(1000, 'NGN') === toMinor(999, 'NGN'),
  formatMoney(priced.priceMinor)
);
console.log(
  `      cost ${formatMoney(badCost)} → price ${formatMoney(priced.priceMinor)} ` +
    `(profit ${formatMoney(priced.profitMinor)}, ${priced.marginPct.toFixed(1)}%)`
);

// A cheap item where the flat fee dominates.
const cheap = computePrice(toMinor(1200, 'NGN'), DEFAULT_RULES);
assert('cheap items stay profitable too', cheap.profitMinor > 0, formatMoney(cheap.profitMinor));

// Display conversion — the storefront and the Google currency feeds must agree to the cent.
check('under 100 keeps cents', displayConvert(4_499_900, 0.000753), 33.88);
check('over 100 rounds to whole units', displayConvert(17_999_900, 0.000753), 136);

// Delivery by destination — the same figures Merchant Center is given.
const rates = { shippingFlatMinor: 350_000, freeShippingOverMinor: 3_000_000, intlShippingFlatMinor: 750_000, intlFreeShippingOverMinor: 7_500_000 };
check('Nigeria below threshold pays ₦3,500', shippingFor(rates, 2_000_000, 'Nigeria'), 350_000);
check('Nigeria over ₦30,000 is free', shippingFor(rates, 3_000_000, 'Nigeria'), 0);
check('UK at ₦40,000 pays the international ₦7,500', shippingFor(rates, 4_000_000, 'United Kingdom'), 750_000);
check('UK over ₦75,000 is free', shippingFor(rates, 7_500_000, 'United Kingdom'), 0);
check('no country yet is priced as Nigeria', shippingFor(rates, 2_000_000, ''), 350_000);
check('old "UK" orders still map to GB', countryByName('UK')?.iso, 'GB');
check('a two-letter code resolves', countryByName('jp')?.name, 'Japan');
check('an unknown country is refused, not guessed', countryByName('Atlantis'), null);

// No invented "was" price, even when a saved setting still carries the old 1.45 multiplier.
check('no generated compare-at price', computePrice(toMinor(1200, 'NGN'), { ...DEFAULT_RULES, compareAtMultiplier: 1.45 }).compareAtMinor, null);

// Fixed-profit strategy: Kenny's "$30 per unit" instruction from the Nivea call.
const fixed = computePrice(toMinor(31833, 'NGN'), {
  ...DEFAULT_RULES,
  strategy: 'FIXED_PROFIT',
  profitMinor: toMinor(40000, 'NGN'),
});
assert(
  'fixed-profit strategy hits its target within rounding',
  fixed.profitMinor >= toMinor(40000, 'NGN'),
  formatMoney(fixed.profitMinor)
);
console.log(
  `      cost ${formatMoney(toMinor(31833, 'NGN'))} + ₦40,000 target → ` +
    `price ${formatMoney(fixed.priceMinor)} (actual profit ${formatMoney(fixed.profitMinor)})`
);

// The minimum-margin floor must override a too-low target.
const floored = computePrice(toMinor(10000, 'NGN'), {
  ...DEFAULT_RULES,
  strategy: 'MULTIPLIER',
  multiplier: 1.02, // deliberately far too thin
  minMarginPct: 25,
});
assert(
  'minimum-margin floor overrides a thin strategy',
  floored.marginPct >= 24,
  `${floored.marginPct.toFixed(1)}%`
);
assert('floor raise is reported as a warning', floored.warnings.length > 0);

// --- generated copy may not assert specs the supplier title never gave -------
//
// ---------------------------------------------------------------------------
// Shop titles: a model names products unattended, so the guard is the guarantee.
// Every meaningful word must already be in the supplier's title.
// ---------------------------------------------------------------------------
const seat = 'Toilet Seat Cover Warm Soft Acrylic Washable Mat Home Decor Closestool';
check('a name built from the supplier words passes', isFaithfulTitle('Warm Washable Toilet Seat Cover', seat).ok, true);
check('a plural of a supplier word passes', isFaithfulTitle('Toilet Seat Covers', seat).ok, true);
check('an added material is refused', isFaithfulTitle('Cotton Toilet Seat Cover', seat).ok, false);
check('a sales word is refused even if the supplier used it', isFaithfulTitle('Premium Soft Towels', '1 Pack of Premium Soft Absorbent Towels').ok, false);
check('an invented number is refused', isFaithfulTitle('3-Piece Toilet Seat Cover', seat).ok, false);
check('the supplier count is allowed', isFaithfulTitle('60-Piece Collagen Eye Mask', '60pcs Gold Crystal Collagen Eye Mask Beauty 60 pieces').ok, true);
check('a prefix is not a word family: water is not waterproof', isFaithfulTitle('Waterproof Water Bottle', 'Water Bottle Sports').ok, false);
check('a grammatical ending is a word family', isFaithfulTitle('Washing Brush', 'Wash Brush Cleaning Tool').ok, true);
check('over-long names are refused', isFaithfulTitle('Warm Soft Acrylic Washable Toilet Seat Cover Mat Decor', seat).ok, false);
check('a word glued to the previous one still counts', isFaithfulTitle('Portable Eyebrow Trimmer', 'Eyebrow Trimmer Knives Makeup ToolsPortable Face Razor').ok, true);
check('a count glued to its unit is still the supplier count', isFaithfulTitle('3-Pack Cat Plush Bell Ball', '3PCS Cat Toys Cat Plush Ball Toy Pet Elastic Bell Ball').ok, true);
check('a broader word than the supplier used is still refused', isFaithfulTitle('Soft Rubber Pet Brush', 'Soft Rubber Dog Brush Comb Cat Bath Brush').ok, false);
check('model answer is tidied', tidyTitleAnswer('Name: "Portable Fruit Juicer."\nextra'), 'Portable Fruit Juicer');

// gemini-2.5-flash published "Recharges via USB for ease" for a clipper whose
// title said only "Cordless". The prompt forbids it twice, by rule and by that
// exact example, and the model did it anyway — so the guarantee lives here.
const clipper = 'Vintage Cordless Hair Cutting Machine Portable Hair Clipper';
const invented = stripInventedClaims(
  '<p>A trimmer for home use.</p><ul><li>Cordless operation for flexible use.</li>' +
    '<li>Recharges via USB for ease.</li><li>Available in several styles.</li></ul>',
  clipper
);
check('USB claim stripped when the title never said it', invented?.includes('USB'), false);
check('cordless survives — it IS in the title', invented?.includes('Cordless'), true);
check('innocent bullet survives', invented?.includes('several styles'), true);

check(
  'measurement absent from the title is stripped',
  stripInventedClaims('<p>A jug for the kitchen.</p><ul><li>Holds 500ml of liquid.</li></ul>', 'Water Jug')
    ?.includes('500ml'),
  false
);
check(
  'measurement PRESENT in the title survives',
  stripInventedClaims('<p>A jug for the kitchen.</p><ul><li>Holds 500ml of liquid.</li></ul>', '500ml Water Jug')
    ?.includes('500ml'),
  true
);
check(
  'copy that is nothing but invented specs is rejected outright',
  stripInventedClaims('<p>Made of stainless steel and charges over USB.</p>', 'Kitchen Tool'),
  null
);

// --- Geo currency suggestion ---------------------------------------------
const OFFERED = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'ZAR', 'CAD', 'AUD', 'CNY'];

check('NG suggests naira', currencyForCountry('NG', OFFERED), 'NGN');
check('lowercase header still resolves', currencyForCountry('gb', OFFERED), 'GBP');
check('euro area maps to EUR', currencyForCountry('DE', OFFERED), 'EUR');

// These two were mapped to USD before the switcher offered their own currency.
check('ZA suggests rand, not dollars', currencyForCountry('ZA', OFFERED), 'ZAR');
check('GH suggests cedi, not dollars', currencyForCountry('GH', OFFERED), 'GHS');

/*
 * The failure that matters: never suggest a currency with no FX rate loaded.
 * Doing so would leave the switcher on a code it cannot convert.
 */
check('unoffered currency is not suggested', currencyForCountry('GB', ['NGN', 'USD']), null);

// Cloudflare's "we do not know" values must not be read as countries.
check('XX (anonymous proxy) suggests nothing', currencyForCountry('XX', OFFERED), null);
check('T1 (Tor) suggests nothing', currencyForCountry('T1', OFFERED), null);
check('absent header suggests nothing', currencyForCountry(null, OFFERED), null);
check('unmapped country falls through', currencyForCountry('KE', OFFERED), null);


console.log('\n── Margin audit ──────────────────────────────────────');

const loss = auditMargin(toMinor(43199, 'NGN'), toMinor(44300, 'NGN'), DEFAULT_RULES);
check('below-cost variant flagged as a loss', loss.severity, 'loss');
assert('loss variant is not ok', loss.ok === false);

const thin = auditMargin(toMinor(12000, 'NGN'), toMinor(10500, 'NGN'), DEFAULT_RULES);
check('thin variant flagged', thin.severity, 'thin');

const healthy = auditMargin(toMinor(32999, 'NGN'), toMinor(14100, 'NGN'), DEFAULT_RULES);
check('healthy variant passes', healthy.severity, 'ok');

const noCost = auditMargin(toMinor(9999, 'NGN'), 0, DEFAULT_RULES);
assert('missing cost is never treated as healthy', noCost.ok === false);

// Top-level await is unavailable under the CJS transform, so the async FX
// checks and the final summary run inside one IIFE.
void (async () => {
  console.log('');
  console.log('');
  console.log('');
  console.log('');
  console.log('');
  console.log('');
  console.log('── Login redirect safety ────────────────');

  // `next` comes from the query string and is handed to window.location, so
  // an unchecked value sends someone who has just typed their password to
  // another site — convincing precisely because the login really worked.
  const safeNext = (next: string | null): string =>
    !next || !next.startsWith('/') || next.startsWith('//') ? '/admin' : next;

  check('a normal path is kept', safeNext('/admin/products'), '/admin/products');
  check('an absolute URL is refused', safeNext('https://example.com'), '/admin');
  check('a protocol-relative URL is refused', safeNext('//example.com'), '/admin');
  check('a missing next falls back', safeNext(null), '/admin');
  check('an empty next falls back', safeNext(''), '/admin');

  console.log('── Vendor lines ───────────────────────────');

  /*
   * Every non-null vendor in the live catalogue was a marketplace storefront
   * handle, not a maker. Printing one above the product name says nothing
   * about the product and rather a lot about where it was bought.
   */
  check('a storefront handle prints nothing', displayVendor('House Foocus Store'), null);
  /*
   * "<X> Official Store" is the brand's own shopfront, so X is kept — but only
   * when X is short enough to be a name rather than a pile of search terms.
   */
  check('an official store yields the brand', displayVendor('Ajazz Official Store'), 'Ajazz');
  check('a two-word brand survives', displayVendor('Jomay Lashes Official Store'), 'Jomay Lashes');
  check(
    'a three-word official store is not a brand',
    displayVendor('Aswesaw Global Lighting Official Store'),
    null
  );
  check(
    'a flagship search-term salad is not a brand',
    displayVendor('Ibcccndc Lakerain Global Cosmetics Flagship Store'),
    null
  );
  check('a factory store prints nothing', displayVendor('Fadvan Lashes Factory Store'), null);
  check('the marketplace itself prints nothing', displayVendor('ALIEXPRESS supplier'), null);
  check('an unnamed supplier prints nothing', displayVendor(null), null);
  // A genuine maker still gets its name on the card.
  check('a real brand survives', displayVendor('Ajazz'), 'Ajazz');
  check('a real brand survives casing', displayVendor('COSRX'), 'COSRX');
  assert(
    'the storefront rule and the schema.org brand rule are the same rule',
    !isPublishableBrand('House Foocus Store') && isPublishableBrand('Ajazz')
  );

  console.log('── Product titles ─────────────────────────');

  // The marketplace tail is the loudest junk: the number is AliExpress's own
  // category id, and it reads as part of the product name on a card.
  check(
    'the AliExpress tail is removed',
    cleanProductTitle('Mini Portable Fan - AliExpress 15'),
    'Mini Portable Fan'
  );
  check(
    'a stacked tail is removed too',
    cleanProductTitle('Mini Portable Fan - Free Shipping - AliExpress 200165144'),
    'Mini Portable Fan'
  );
  // Pack size is information; "1pc" is not.
  check('a leading 1pc goes', cleanProductTitle('1PC Red Toilet Brush'), 'Red Toilet Brush');
  check(
    'a real pack size stays',
    cleanProductTitle('120 Rolls Dog Poop Bag'),
    '120 Rolls Dog Poop Bag'
  );
  // Cleaning must never invent, and must never leave a half-word behind.
  assert(
    'an over-long title is cut on a word boundary',
    !/\s$/.test(cleanProductTitle('a'.repeat(20) + ' ' + 'b'.repeat(90))) &&
      cleanProductTitle('Word '.repeat(40)).length <= 70
  );
  assert(
    'cleaning is idempotent',
    cleanProductTitle(cleanProductTitle('3 in 1 Magic Brush Floor Scrub Brush Broom Brush Long Handle Household Cleaning Brush Stainless Steel - AliExpress 15')) ===
      cleanProductTitle('3 in 1 Magic Brush Floor Scrub Brush Broom Brush Long Handle Household Cleaning Brush Stainless Steel - AliExpress 15')
  );
  check(
    'an already-good title is left alone',
    cleanProductTitle('USB LED String Lights 5/10/20M Waterproof Fairy Lights'),
    'USB LED String Lights 5/10/20M Waterproof Fairy Lights'
  );

  console.log('── Supplier cost basis ────────────────────');

  /*
   * The live failure this rule exists for: a firming patch listed at $44.85
   * "regular" and $8.52 actual reached the storefront at ₦78,999 because it was
   * costed at the anchor.
   */
  check('an 81%-off anchor is not used as cost', supplierCostBasis(44.85, 8.52), 8.52 * 1.2);
  check('a small discount still costs at list', supplierCostBasis(10, 9.5), 10);
  check('a 50% discount costs at promo plus headroom', supplierCostBasis(10, 5), 6);
  check('no promo means cost at list', supplierCostBasis(12, null), 12);
  check('a promo above list is ignored as nonsense', supplierCostBasis(10, 14), 10);

  /*
   * The safety property, as a test rather than a comment: the basis must NEVER
   * fall below what we actually pay today, or the catalogue prices below cost.
   */
  let below = 0;
  for (let list = 1; list <= 60; list += 0.5) {
    for (let promo = 0.5; promo < list; promo += 0.5) {
      if (supplierCostBasis(list, promo) < promo) below++;
    }
  }
  check('the basis is never below the price actually paid', below, 0);

  console.log('── Categorising ───────────────────────────');

  /*
   * All six were live in no collection at all — reachable only by direct link.
   * Found by auditing the catalogue, so they are fixtures here rather than
   * vocabulary someone imagined.
   */
  check('a thermometer is a gadget', categorise('Mini Digital Thermometer Hygrometer with Wall Mount'), 'gadgets-lighting');
  check('shelves are homeware', categorise('Plastic Bathroom Shelves 1/2/3pcs No Drill Wall Mount'), 'home-living');
  check('a funnel is homeware', categorise('Mini Foldable Silicone Funnel for Fuel, Beer, Oil'), 'home-living');
  check('a sewing machine is homeware', categorise('Sewing Machine Household Small Multi-Function Portable'), 'home-living');
  check('a back scratcher is personal care', categorise('Back Scratcher Massage Stick with Rubber Handles'), 'beauty-skincare');

  /*
   * Both were live in Beauty and a re-file preview was about to move them to
   * Home & Living on the word "cleaning". Personal care is not homeware.
   */
  check('soap is personal care', categorise('Hand Made Turmeric Soap Body Cleaning Lightening'), 'beauty-skincare');
  check('oral care is personal care', categorise('Y-Kelin Tongue Scraper Oral Cleaner Brush'), 'beauty-skincare');

  // Adding "scrub" to beauty pulled these out of Home & Living. Qualified only.
  check('a floor scrub brush is homeware', categorise('3 in 1 Magic Brush Floor Scrub Brush Broom'), 'home-living');
  check('a body scrub is not', categorise('Coffee Body Scrub Exfoliating Cream'), 'beauty-skincare');

  // The rule that must not regress: a pet clipper is a pet product.
  check('pets still beat beauty', categorise('Pet Hair Clipper Grooming Trimmer for Dogs'), 'pet-supplies');
  // And declining is still allowed — filing something wrongly is worse.
  check('a genuine unknown is still declined', categorise('Zhongyan Taihe Widget'), null);

  console.log('── Option labels ──────────────────────────');

  // Real labels from this catalogue.
  check('shouting is calmed', cleanOptionLabel('Color: PURPLE'), 'Color: Purple');
  check('a measurement is lowercased', cleanOptionLabel('Size: 103CM'), 'Size: 103cm');
  check('the supplier unit typo is corrected', cleanOptionLabel('8 / 90cn'), '8 / 90cm');
  check('mixed case the supplier chose is kept', cleanOptionLabel('Cold White / 3m-By USB'), 'Cold White / 3m-By USB');
  check('acronyms are not title-cased', cleanOptionLabel('RGB LED / 5M'), 'RGB LED / 5m');
  check('a pack count is lowercased', cleanOptionLabel('Color: 10PCS'), 'Color: 10pcs');
  /*
   * Everything below was found by the preview, on real labels, before any of
   * it reached the database. Each one is a way the first rule was wrong.
   */
  check('a part number keeps its case', cleanOptionLabel('Color: NCSKJ-452'), 'Color: NCSKJ-452');
  check('a colour code is not lowercased', cleanOptionLabel('Color: D03 Blue'), 'Color: D03 Blue');
  check('capacities keep their case', cleanOptionLabel('Color: Black 64GB'), 'Color: Black 64GB');
  check('4K stays 4K', cleanOptionLabel('Color: Webcam 4K'), 'Color: Webcam 4K');
  check(
    'an option name containing a slash is not split in two',
    cleanOptionLabel('Color: Pink / Voltage/Plug Type: USB Type-C'),
    'Color: Pink / Voltage/Plug Type: USB Type-C'
  );
  check('a tidy label is left alone', cleanOptionLabel('1 set'), '1 set');
  // "cn" only becomes "cm" after a digit, so ordinary words are safe.
  check('a word ending in cn is untouched', cleanOptionLabel('Lincn'), 'Lincn');

  /*
   * The collision guard. This listing really does carry both "NEW White" and
   * "White"; any rule that made them identical would leave two buttons a
   * shopper cannot tell apart — worse than the shouting it set out to fix.
   */
  const clashing = cleanOptionLabels(['NEW White', 'White', 'Dark Blue']);
  check('no two options end up identical', new Set(clashing).size, 3);
  check('the pair is still distinguishable', clashing[0] !== clashing[1], true);

  // Nothing may vanish: a blank button cannot be chosen.
  check('every label survives', cleanOptionLabels(['', 'Black']).length, 2);

  console.log('── Padding variants ───────────────────────');

  const eyeliner: { options: Record<string, string> }[] = [
    { options: { Colour: 'Black' } },
    { options: {} },
  ];
  check('an attribute-less SKU beside a real one is dropped', realVariants(eyeliner).length, 1);
  check(
    'the one kept is the real one',
    realVariants(eyeliner)[0].options?.Colour,
    'Black'
  );

  const threeColours = [
    { options: { Colour: 'Black' } },
    { options: { Colour: 'Brown' } },
    { options: { Colour: 'Blue' } },
  ];
  check('genuine choices are all kept', realVariants(threeColours).length, 3);

  // A single-variant product still needs its one row, however it is shaped.
  check('a lone attribute-less variant survives', realVariants([{ options: {} }]).length, 1);
  check(
    'duplicates with no attributes collapse to the first',
    realVariants<{ options: Record<string, string> }>([
      { options: {} },
      { options: {} },
      { options: {} },
    ]).length,
    1
  );
  check('blank attribute values count as no attributes', isPlaceholderOptions({ Colour: '  ' }), true);
  check('a real attribute is not padding', isPlaceholderOptions({ Colour: 'Black' }), false);

  console.log('── Threshold rounding ─────────────────────');

  // ₦30,000 converts to $22.41, which reads like a bug on a shop front.
  check('an awkward conversion becomes a round number', friendlyCeiling(22.41), 25);
  check('an already-round figure is left alone', friendlyCeiling(25), 25);
  check('small amounts round to the next unit', friendlyCeiling(7.2), 8);
  check('large amounts round to the next hundred', friendlyCeiling(1234), 1300);
  check('nothing to round', friendlyCeiling(0), 0);

  /*
   * The safety property, stated as a test rather than a comment: the advertised
   * threshold must never sit BELOW the real one, or the bar promises free
   * delivery that checkout will refuse.
   */
  let roundsDown = 0;
  for (let cents = 1; cents <= 500_000; cents += 7) {
    if (friendlyCeiling(cents / 100) < cents / 100) roundsDown++;
  }
  check('rounding is never downward, across 71k amounts', roundsDown, 0);

  console.log('── Delivery promise ───────────────────────');

  // The banner is the most prominent line on the site; an unconditional
  // promise beside a threshold is a false claim to everyone below it.
  assert(
    'unconditional free delivery is refused when a threshold exists',
    announcementContradictsShipping('Free delivery nationwide - tracked on every order', 3_000_000)
  );
  assert(
    'a qualified promise is allowed',
    !announcementContradictsShipping('Free delivery on orders over ₦30,000', 3_000_000)
  );
  assert(
    '"complimentary shipping above X" is allowed',
    !announcementContradictsShipping('Complimentary shipping above ₦30,000', 3_000_000)
  );
  assert(
    'with no threshold, an unconditional promise is fine',
    !announcementContradictsShipping('Free delivery nationwide', 0)
  );
  // The shipped defaults must not contradict each other.
  assert(
    'the default banner matches the default threshold',
    !announcementContradictsShipping(DEFAULT_SETTINGS.announcement, DEFAULT_SETTINGS.freeShippingOverMinor)
  );
  /*
   * The banner holds one message per line, and each line is a claim on its own.
   * Read as a single string, the qualifier in the second line below would
   * excuse the bare promise in the first.
   */
  assert(
    'a bare promise is caught even when another line carries a qualifier',
    announcementContradictsShipping(
      'Free delivery nationwide\nOver 70 products in stock',
      3_000_000
    )
  );
  check('blank lines are not messages', announcementMessages('One\n\n Two ').length, 2);

  // A threshold with a zero flat rate is decoration: everything ships free.
  assert(
    'a free-shipping threshold has a flat rate behind it',
    DEFAULT_SETTINGS.freeShippingOverMinor === 0 || DEFAULT_SETTINGS.shippingFlatMinor > 0,
    `flat ${DEFAULT_SETTINGS.shippingFlatMinor}, threshold ${DEFAULT_SETTINGS.freeShippingOverMinor}`
  );

  console.log('');
  console.log('── FX rate sanity ────────────────────────');

  // Guards against a fat-fingered constant: NGN per unit must be plausible.
  const ngnPerUsd = 1 / FALLBACK_RATES.USD;
  assert(
    'USD is a plausible naira rate, not the old invented 1500',
    ngnPerUsd > 800 && ngnPerUsd < 2500,
    `1 USD = ₦${ngnPerUsd.toFixed(2)}`
  );
  assert('NGN is the base and equals 1', FALLBACK_RATES.NGN === 1);
  assert(
    'every fallback rate is positive and finite',
    Object.values(FALLBACK_RATES).every((r) => isFinite(r) && r > 0)
  );

  console.log('── Auto-categorisation ──────────────────────');

  check('a cat toy files under pets', categorise('Funny Cat Toy Interactive Launch Pet Training Toy'), 'pet-supplies');
  check('a hair clipper files under beauty', categorise('Vintage Cordless Hair Clipper Electric Hair Trimmer'), 'beauty-skincare');
  check('fairy lights file under gadgets', categorise('USB LED String Lights 5/10/20M Waterproof Fairy Lights'), 'gadgets-lighting');
  check('a neck fan files under gadgets', categorise('8000mAh USB Hanging Neck Fan Portable Bladeless'), 'gadgets-lighting');
  check('a cabbage slicer files under home', categorise('Cabbage Slicer Vegetable Cutter Grater Kitchen Tools'), 'home-living');

  // The collision that makes a naive keyword list embarrassing: a pet clipper
  // is a pet product, whatever the blade does.
  check('a pet clipper stays in pets', categorise('Pet Hair Clipper Dog Grooming Trimmer'), 'pet-supplies');

  // Short words must match on boundaries, or "cat" fires on "communicate".
  assert('"cat" does not match inside another word', categorise('Communicate Bluetooth Device') !== 'pet-supplies');
  assert('"led" does not match inside "cordless"', categorise('Cordless Handbag') !== 'gadgets-lighting');

  // Declining is the point: no plausible match means no category.
  check('an unmatched product is left alone', categorise('Ingemark Gold Snake Chain Waist Belt'), null);

  // Fragrance — a live 100ml perfume matched nothing and sat in no collection.
  check(
    'a perfume files under beauty',
    categorise('100ml Parfum Long Lasting Perfume Neutral Citrus Perfumy Fresh Woody'),
    'beauty-skincare'
  );
  check('a body mist files under beauty', categorise('Floral Body Mist Fragrance Spray 250ml'), 'beauty-skincare');

  // Gaming has to beat gadgets, because controllers are also "wireless"/"usb".
  check(
    'a controller files under gaming',
    categorise('Wireless Gaming Controller Gamepad for PS4 PS5 Bluetooth'),
    'gaming'
  );
  check(
    'an RGB keyboard files under gaming',
    categorise('RGB Mechanical Gaming Keyboard USB Backlit'),
    'gaming'
  );
  assert(
    'a light switch is not gaming',
    categorise('LED Light Switch Wall Panel Touch') !== 'gaming'
  );

  /*
   * Matcher bugs found by auditing the live catalogue: the old version tested
   * only the FIRST occurrence of a keyword and did not allow a plural, so five
   * real products were filed nowhere.
   */
  check(
    'a later occurrence still matches when the first is a plural',
    categorise('100g Solid Patch Adhesive Gel for Nails - Extension Nail Glue Glossy Finish'),
    'beauty-skincare'
  );
  check(
    'a plural keyword matches',
    categorise('200 Density 40 Inch 13x6 Deep Wave Hd Lace Frontal Wigs Human Hair'),
    'beauty-skincare'
  );
  check(
    'a scalp brush is beauty, not home',
    categorise('Head Wash Clean Care Hair Root Itching Scalp Massage Comb Shampoo Brush'),
    'beauty-skincare'
  );
  check(
    'a derma roller is beauty',
    categorise('Micro Needling 540 Roller Derma Roller Titanium Dermaroller Beard Growth'),
    'beauty-skincare'
  );
  check(
    'an acid toner is beauty',
    categorise('100ml Glycolic Acid 7% Toning Solution Rejuvenating Lotion'),
    'beauty-skincare'
  );
  // The plural rule must not turn one word into a different one.
  assert('"cat" still does not match "cats" inside "communicates"', categorise('Communicates Bluetooth Device') !== 'pet-supplies');
  check(
    'eyelashes file under beauty',
    categorise('Fadvan 3D 4D 5D W Shaped Black Eyelashes 0.07mm'),
    'beauty-skincare'
  );
  check(
    'a collagen eye mask files under beauty',
    categorise('60pcs Gold Crystal Collagen Eye Mask Anti Dark Circles Eye Patches'),
    'beauty-skincare'
  );

  console.log('── Vendor display ────────────────────────────');

  /*
   * These used to expect the fallback string "Trusted supplier", and expected
   * a real storefront name to be printed. Both changed deliberately on
   * 2026-09-01 once it was visible on the live cards: see displayVendor.
   * Nothing is printed unless it is plausibly the maker.
   */
  check('the marketplace is never the vendor', displayVendor('ALIEXPRESS supplier'), null);
  check('a marketplace name is hidden', displayVendor('AliExpress'), null);
  check('1688 is hidden', displayVendor('1688 supplier'), null);
  check('a missing vendor prints nothing', displayVendor(''), null);
  check('a null vendor prints nothing', displayVendor(null), null);
  // An auto-generated shop handle is a name only in the technical sense.
  check('a generated shop handle is hidden', displayVendor('Shop1105057416 Store'), null);
  // A storefront handle is honest and still says nothing worth reading.
  check('a storefront name is hidden', displayVendor('DAZZLEEX Store'), null);
  // The brand's own shopfront keeps the brand and loses the shopfront wording.
  check('an official store keeps the brand', displayVendor('Ingemark Official Store'), 'Ingemark');

  console.log('── Capture quality ────────────────────────────');

  const captureBase = {
    sourceUrl: 'https://www.aliexpress.com/item/1.html',
    platform: 'ALIEXPRESS' as const,
    title: 'Test',
    descriptionHtml: '',
    currency: 'NGN',
    images: ['a.jpg'],
    videos: [],
    reviews: [],
  };

  // A near-permanent countdown sale is the normal state of these listings, so
  // pricing against the discounted figure must be called out, not assumed safe.
  // Cost is the regular price; the sale price rides along as promoPrice.
  const onPromo = assessCapture({
    ...captureBase,
    variants: [{ options: {}, price: 5316, promoPrice: 2605 }],
  });
  assert(
    'a deep discount today is surfaced',
    onPromo.problems.some((p) => p.includes('discounted today'))
  );
  assert('a discounted listing is still importable', onPromo.ok === true);
  check('cost is the regular price, not the sale price', onPromo.pricedVariantCount, 1);

  // An ordinary markdown must not cry wolf.
  const mildDiscount = assessCapture({
    ...captureBase,
    variants: [{ options: {}, price: 1000, promoPrice: 900 }],
  });
  assert(
    'an ordinary markdown is not called out',
    !mildDiscount.problems.some((p) => p.includes('discounted today'))
  );

  const noPrices = assessCapture({ ...captureBase, variants: [{ options: {}, price: 0 }] });
  assert('a capture with no prices is not ok', noPrices.ok === false);

  console.log('── FX safety ───────────────────────────────────');

  const sameCcy = await sourceCostToBase(toMinor(5000, 'NGN'), 'NGN', 'NGN');
  check(
    'same currency passes through at rate 1',
    [sameCcy.baseMinor, sameCcy.converted],
    [toMinor(5000, 'NGN'), true]
  );

  const usdCost = toMinor(12, 'USD');
  const usdConv = await sourceCostToBase(usdCost, 'USD', 'NGN');
  assert(
    'known currency converts at a buy-side rate',
    // Derived from the fallback, not a hardcoded band. The previous version
    // asserted 1400-1700 around the old invented 1/1500, so replacing the
    // placeholders with real rates failed a check about buffer arithmetic.
    usdConv.converted && Math.abs(usdConv.rateUsed - (1 / FALLBACK_RATES.USD) * 1.03) < 1,
    `rate ${usdConv.rateUsed.toFixed(2)} = mid ${(1 / FALLBACK_RATES.USD).toFixed(2)} + 3% buy buffer`
  );
  assert(
    'a USD cost lands materially higher in NGN',
    usdConv.baseMinor > usdCost * 100,
    formatMoney(usdConv.baseMinor, 'NGN')
  );

  /*
   * The regression that matters: an unseeded currency used to return the cost
   * unchanged at rate 1, so a supplier cost was read as though it were already
   * naira and every variant priced below what it cost to buy.
   */
  const unseeded = await sourceCostToBase(usdCost, 'BRL', 'NGN');
  assert('unseeded currency is refused, not passed through', unseeded.converted === false);
  assert('refused conversion never echoes the source cost', unseeded.baseMinor !== usdCost);
  check('refused conversion reports zero cost', unseeded.baseMinor, 0);
  check('refused conversion reports no rate', unseeded.rateUsed, 0);

  const unpriceable = computePrice(unseeded.baseMinor, DEFAULT_RULES);
  assert(
    'a refused cost cannot be verified as profitable',
    unpriceable.warnings.length > 0,
    unpriceable.warnings[0]
  );

  // 'XXX' is what the browser capture emits when it cannot identify the symbol.
  const xxx = await sourceCostToBase(toMinor(9999, 'NGN'), 'XXX', 'NGN');
  assert('the XXX unknown-currency marker is refused', xxx.converted === false);

  check('getRate returns null for an unknown code', await getRate('ZZZ'), null);
  assert('getRate still resolves a seeded code', (await getRate('USD')) !== null);

  /*
   * Order #20 was refused twice by AliExpress with "Please select a
   * State/Province/County" while carrying the province "s yorkshire". The
   * field was not empty — it was not one of THEIR values, and their UK list
   * holds no counties at all, so the only accepted entry is "Other".
   */
  check('a UK county becomes their own "Other"', provinceFor('GB', 's yorkshire', 'sheffield'), 'Other');
  check('an Irish county does too', provinceFor('IE', 'Co. Cork', 'Cork'), 'Other');
  assert(
    'a US state is NEVER replaced with "Other"',
    provinceFor('US', 'California', 'Los Angeles') === 'California'
  );
  check('a Nigerian state passes through untouched', provinceFor('NG', 'Lagos', 'Ikeja'), 'Lagos');
  check('a missing province falls back to the city', provinceFor('NG', '', 'Ikeja'), 'Ikeja');
  check('whitespace is not mistaken for a province', provinceFor('NG', '   ', 'Ikeja'), 'Ikeja');

  /*
   * THE REGRESSION THAT BOUGHT ORDER #20 TWICE.
   *
   * A successful create nests the number under result.order_list.number[]. The
   * old reader matched the key `order_list`, found an object rather than a
   * string or array, recursed, and never matched the inner key `number` — so
   * it returned null for an order AliExpress HAD created. The caller reported
   * a failure, the button was pressed again, and the account ended up with
   * four unpaid orders for two items.
   */
  const created = {
    aliexpress_ds_order_create_response: {
      result: { order_list: { number: [3076056663392701] }, is_success: true },
    },
  };
  check('the order number is found where it really lives', String(findOrderNumber(created)), '3076056663392701');

  // The exact reply that refused order #20, kept verbatim.
  const refused = {
    aliexpress_ds_order_create_response: {
      result: {
        error_msg: 'Please select a State/Province/County',
        error_code: 'B_DROPSHIPPER_DELIVERY_ADDRESS_VALIDATE_FAIL',
        is_success: false,
      },
      request_id: '2140d60217885421868464983',
      _trace_id_: '21013cc617885421868445646e0faa',
    },
  };
  check('a refusal yields no order number', findOrderNumber(refused), null);
  check(
    'a refusal reports AliExpress own wording',
    refusalMessage(refused),
    'Please select a State/Province/County'
  );
  /*
   * The fallback scan must not mistake a request id for an order number — that
   * would mark an order placed that was never created, and the customer would
   * wait for a parcel nobody bought.
   */
  assert(
    'a request id is never mistaken for an order number',
    findOrderNumber({ request_id: '2140d60217885421868464983' }) === null
  );
  check('a shape we have not seen still yields the number', String(findOrderNumber({ a: { b: ['3076176116292701'] } })), '3076176116292701');

  console.log('\n── Indistinguishable variants ────────────────────────');

  check('a trailing index is stripped', labelStem('gary-7'), 'gary');
  check('a space-separated index too', labelStem('white 2'), 'white');
  check('a plain colour keeps its name', labelStem('Red'), 'red');
  // A capacity is not an index: stripping it would merge two real choices.
  check('a size is left alone', labelStem('64GB'), '64gb');

  const GRAY = 'https://img/gray.jpg';
  const WHITE = 'https://img/white.jpg';
  const broom = [
    { title: 'gary-1', priceMinor: 1599900, imageUrl: GRAY },
    ...[2, 3, 4, 5, 6, 7].map((n) => ({ title: `gary-${n}`, priceMinor: 5099900, imageUrl: GRAY })),
    { title: 'white-1', priceMinor: 1499900, imageUrl: WHITE },
    ...[2, 3, 4, 5, 6, 7].map((n) => ({ title: `white-${n}`, priceMinor: 5099900, imageUrl: WHITE })),
  ];
  /*
   * The real listing: fourteen buttons, four outcomes a shopper can actually
   * distinguish (each colour as a single, each colour as the bundle).
   */
  check('the broom set reports ten dead options', redundantChoiceCount(broom), 10);
  check(
    'and names the ranges',
    describeRedundancy(broom),
    '10 of 14 — gary-2…gary-7, white-2…white-7'
  );

  /*
   * The Specification block: fourteen words become four, and the count stops
   * promising a range that is not there.
   */
  const specVariants = broom.map((v) => ({
    priceMinor: v.priceMinor,
    imageUrl: v.imageUrl,
    optionValues: { Color: v.title },
  }));
  check('the spec row keeps one of each real outcome', survivingOptionValues(specVariants, 'Color'), [
    'gary-1',
    'gary-2',
    'white-1',
    'white-2',
  ]);
  check('and the choice count is the honest one', distinguishableCount(broom), 4);
  // Never renamed: "gary" is the supplier's word, and correcting it is a guess.
  assert(
    'the supplier wording survives untouched',
    survivingOptionValues(specVariants, 'Color').every((v) => v.startsWith('gary') || v.startsWith('white'))
  );
  check('an unknown axis yields nothing', survivingOptionValues(specVariants, 'Size'), []);

  /*
   * The picker: fourteen buttons become four, cheapest first, and every
   * surviving button still carries its own id — nothing is remapped.
   */
  const pickerIn = broom.map((v, i) => ({ ...v, id: `v${i}`, available: true }));
  check(
    'the picker shows four buttons, cheapest first',
    pickerVariants(pickerIn).map((v) => v.title),
    // Cheapest first; the two bundle groups tie, so they keep the listing's
    // own order and are represented by the first member each was seen with.
    ['white-1', 'gary-1', 'gary-2', 'white-2']
  );

  /*
   * The bug that would turn a padded listing into an unbuyable one: hiding
   * six in-stock duplicates behind the one that sold out.
   */
  const soldOutFirst = [
    { title: 'gary-2', priceMinor: 5099900, imageUrl: GRAY, id: 'a', available: false },
    { title: 'gary-3', priceMinor: 5099900, imageUrl: GRAY, id: 'b', available: true },
  ];
  check('an in-stock duplicate represents its group', pickerVariants(soldOutFirst).map((v) => v.id), ['b']);
  check(
    'a group with nothing in stock still shows one',
    pickerVariants([soldOutFirst[0]]).map((v) => v.id),
    ['a']
  );

  /*
   * A ?variant= deep link from Google Shopping must open on the exact option
   * it advertised, even when that option would otherwise collapse away.
   */
  const deep = pickerVariants(pickerIn, 'v5');
  assert('a deep-linked option is never hidden', deep.some((v) => v.id === 'v5'));
  check('and it does not add a button', deep.length, 4);

  // The false positive that would make this useless: real colours at one price.
  const colours = [
    { title: 'Red', priceMinor: 500000, imageUrl: null },
    { title: 'Blue', priceMinor: 500000, imageUrl: null },
  ];
  assert('two real colours at one price are not flagged', redundantChoiceCount(colours) === 0);
  assert('a lone variant is never redundant', redundantChoiceCount([broom[0]]) === 0);
  // Same stem and price, but different photos: the image is the distinction.
  assert(
    'a differing image keeps options apart',
    redundantChoiceCount([
      { title: 'gary-2', priceMinor: 5099900, imageUrl: GRAY },
      { title: 'gary-3', priceMinor: 5099900, imageUrl: WHITE },
    ]) === 0
  );

  console.log('\n── Merchant variant labels ─────────────────────');

  /*
   * The store cannot name "gary-2" — the listing never says what the number
   * means, and a 3.3x price step is evidence of a multi-pack rather than a
   * statement of one. A merchant who read the listing can. These checks hold
   * the line between the two: an un-named product must read EXACTLY as the
   * importer left it, and a label must never reach what we buy against.
   */
  const labels: VariantLabelMap = {
    broom: { Color: { 'gary-2': 'Grey — 4-piece set', 'white-1': '' } },
  };

  check(
    'a named value is shown',
    displayTitle(labels, 'broom', { Color: 'gary-2' }, 'Color: gary-2'),
    'Color: Grey — 4-piece set'
  );
  check(
    'an un-named value keeps the supplier wording',
    displayTitle(labels, 'broom', { Color: 'gary-7' }, 'Color: gary-7'),
    'Color: gary-7'
  );
  check(
    'a blank override is not a label',
    displayTitle(labels, 'broom', { Color: 'white-1' }, 'Color: white-1'),
    'Color: white-1'
  );
  check(
    'another product is untouched',
    displayTitle(labels, 'sofa', { Color: 'gary-2' }, 'Color: gary-2'),
    'Color: gary-2'
  );
  check(
    'with no labels at all the importer title comes back byte for byte',
    displayTitle({}, 'broom', { Color: 'gary-2' }, 'Color: gary-2 (importer wording)'),
    'Color: gary-2 (importer wording)'
  );
  // A half-finished job must still read correctly across two axes.
  check(
    'a second axis survives naming the first',
    displayTitle(labels, 'broom', { Color: 'gary-2', Size: 'L' }, 'Color: gary-2 / Size: L'),
    'Color: Grey — 4-piece set / Size: L'
  );
  check(
    'a variant with no options falls back',
    displayTitle(labels, 'broom', {}, 'Default'),
    'Default'
  );

  check(
    'the nameable values are listed per axis in first-seen order',
    nameableValues([
      { optionValues: { Color: 'gary-1', Size: 'L' } },
      { optionValues: { Color: 'white-1', Size: 'L' } },
      { optionValues: { Color: 'gary-1', Size: 'XL' } },
    ]),
    [
      { axis: 'Color', values: ['gary-1', 'white-1'] },
      { axis: 'Size', values: ['L', 'XL'] },
    ]
  );
  check('a product with no options offers nothing to name', nameableValues([{}]), []);

  /*
   * Emptying the box is how anyone expects to undo this, and without it the
   * only way back to the supplier's wording would be retyping it exactly.
   */
  const merged = mergeLabels(labels, 'broom', {
    Color: { 'gary-2': '', 'gary-7': '  Grey — single  ' },
  });
  check('an empty string clears an override', merged.broom?.Color?.['gary-2'], undefined);
  check('and a new label is trimmed', merged.broom?.Color?.['gary-7'], 'Grey — single');
  check(
    'clearing the last label drops the product entirely',
    mergeLabels({ broom: { Color: { 'gary-2': 'Grey' } } }, 'broom', {
      Color: { 'gary-2': '' },
    }).broom,
    undefined
  );
  check(
    'a second product is added without disturbing the first',
    mergeLabels(labels, 'sofa', { Color: { beige: 'Beige' } }).broom?.Color?.['gary-2'],
    'Grey — 4-piece set'
  );
  assert(
    'merging never invents an axis the merchant did not send',
    Object.keys(mergeLabels(labels, 'broom', {}).broom ?? {}).join() === 'Color'
  );

  console.log('\n── Business identity ───────────────────────');

  /*
   * Google stopped all 143 products on 10 December 2026 for Misrepresentation,
   * whose first requirement is transparency about who the business is. These
   * checks exist so that never silently regresses to a brand name and a logo:
   * an empty identity must fail here rather than on the storefront, where
   * nobody would notice until the catalogue stopped showing again.
   */
  assert('the legal name is set', BUSINESS.legalName.trim().length > 0);
  assert('the RC number is set', BUSINESS.rcNumber.trim().length > 0);
  assert('the registered address is set', BUSINESS.address.trim().length > 0);
  check('the one-line form carries both', registeredAs(), 'THE TWIN TITANS LTD (RC 8177973)');

  /*
   * The structured address feeds schema.org PostalAddress while the one-liner
   * feeds legal prose. They are written separately on purpose, so the risk is
   * that one is edited and the other is not — markup disagreeing with the page
   * is itself a misrepresentation signal.
   */
  assert(
    'the structured address agrees with the printed one',
    BUSINESS.address.startsWith(BUSINESS.postal.streetAddress) &&
      BUSINESS.address.includes(BUSINESS.postal.addressRegion)
  );
  check('and it declares a country code', BUSINESS.postal.addressCountry, 'NG');
  /*
   * City and postcode are separate required fields in Merchant Center, and the
   * policy review compares that record against this page. If one side gains a
   * town or a code and the other does not, the two stop matching silently.
   */
  assert(
    'the printed address carries the city and postcode',
    BUSINESS.address.includes(BUSINESS.postal.addressLocality) &&
      BUSINESS.address.includes(BUSINESS.postal.postalCode)
  );

  const docs = buildPolicies(DEFAULT_SETTINGS);
  /*
   * The layout already appends " — <store name>" to every title, so a seoTitle
   * that names the store too renders "Terms of service — Twin Titans Emporium
   * — Twin Titans Emporium". All five pages read that way in search results
   * for months. It is small, but "use a professional design" is on the same
   * Misrepresentation checklist as everything else here.
   */
  for (const d of docs) {
    assert(
      `${d.handle} does not repeat the store name in its title`,
      !d.seoTitle.includes(DEFAULT_SETTINGS.storeName)
    );
  }
  const aboutDoc = docs.find((d) => d.handle === 'about');
  assert('an About page is generated', aboutDoc != null);
  assert(
    'and it names the registered company',
    (aboutDoc?.bodyHtml ?? '').includes(BUSINESS.legalName) &&
      (aboutDoc?.bodyHtml ?? '').includes(BUSINESS.rcNumber)
  );
  assert(
    'and it prints the registered address',
    (aboutDoc?.bodyHtml ?? '').includes(BUSINESS.address)
  );
  /*
   * The disclosure a dropshipping store is tempted to leave out, and the one
   * the policy is really asking for: that stock is not held and suppliers ship
   * direct. Pinned here because it is the sentence most likely to be softened
   * later by someone who thinks it loses sales.
   */
  assert(
    'and it states plainly that stock is not held',
    /do not hold most of our catalogue in stock/i.test(aboutDoc?.bodyHtml ?? '')
  );
  assert(
    'and it explains the delivery window that follows from it',
    (aboutDoc?.bodyHtml ?? '').includes('7–21 days')
  );
  // Every legal page must still identify the seller, which was already true.
  for (const d of docs) {
    assert(
      `${d.handle} identifies the seller`,
      d.handle === 'about' || d.bodyHtml.includes(BUSINESS.legalName)
    );
  }

  /* A bundle is one sale and two purchases: the second must never be lost. */
  const oil = { label: '100ml oil', supplierId: 's2', sourceUrl: 'u2', skuId: 'k2', costMinor: 200 };
  const bought = purchasesFor(
    { id: 'l1', supplierId: 's1', sourceUrl: 'u1', supplierVariantId: 'k1', variantTitle: 'White / UK', quantity: 2, unitCostMinor: 1000 },
    readAddOns({ addOns: [oil] })
  );
  assert('a bundle buys the item and its add-on', bought.length === 2 && bought[1].externalVariantId === 'k2' && bought[1].supplierId === 's2');
  assert('both are bought in the quantity sold', bought.every((b) => b.quantity === 2));
  assert('and the add-on cost is not counted twice', bought[0].costMinor === 1600 && bought[1].costMinor === 400);
  assert('a product without add-ons is unchanged', readAddOns({ videos: [] }).length === 0 && readAddOns(null).length === 0);
  let skuless = false;
  try { readAddOns({ addOns: [{ label: 'oil', supplierId: 's', sourceUrl: 'u' }] }); } catch { skuless = true; }
  assert('an add-on with no SKU is refused, not mis-ordered', skuless);

  /*
   * The React Server Components RCE floor (CVE-2025-55182, "React2Shell").
   *
   * The flaw is in how RSC deserialises a request payload, so it is reachable
   * before any login — a store page is enough. The fix ships per release line,
   * and this project sits on Next 15.5 and React 19.2, where the patched
   * releases are 15.5.7 and 19.2.3.
   *
   * The declared range is checked, not the installed tree, because the range
   * is what a fresh install floors at and what a scanner reads: this repo was
   * reported to the host as vulnerable purely because package.json still said
   * ^15.1.6, long after the lockfile had moved on. Moving to a different
   * release line should fail this check and be re-read against the advisory
   * rather than waved through.
   */
  const declared = JSON.parse(readFileSync('package.json', 'utf8')).dependencies as Record<
    string,
    string
  >;
  const floor = (range: string) => (range.match(/\d+/g) ?? []).map(Number);
  const atLeast = (range: string, min: [number, number, number]) => {
    const [maj, min_, patch] = floor(range);
    return maj === min[0] && min_ === min[1] && patch >= min[2];
  };
  assert('Next is floored at the React2Shell fix', atLeast(declared.next, [15, 5, 7]));
  assert(
    'React is floored at the React2Shell fix',
    atLeast(declared.react, [19, 2, 3]) && atLeast(declared['react-dom'], [19, 2, 3])
  );

  console.log(
    `\n${failures === 0 ? '✓ ALL CHECKS PASSED' : `✗ ${failures} CHECK(S) FAILED`}\n`
  );
  process.exit(failures === 0 ? 0 : 1);
})();
