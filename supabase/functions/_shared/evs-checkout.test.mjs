import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVS_CATALOG_VERSION,
  EVS_DATA_ENVIRONMENT,
  canonicalOrderLines,
  canonicalQuoteBlockReason,
  isBookingCollision,
  isUniqueViolation,
  normalizeCheckoutInput,
  parseCanonicalQuote,
} from './evs-checkout.ts';

const hash = 'a'.repeat(64);

function quote(overrides = {}) {
  return {
    catalog_version: EVS_CATALOG_VERSION,
    data_environment: EVS_DATA_ENVIRONMENT,
    currency: 'usd',
    offer_key: 'photography-portraits-solo-express',
    line_items: [
      {
        kind: 'offer',
        key: 'photography-portraits-solo-express',
        label: 'Solo Portrait — Express',
        quantity: 1,
        unit_amount_cents: 15000,
        amount_cents: 15000,
      },
    ],
    subtotal_cents: 15000,
    discount_cents: 0,
    tax_cents: 0,
    total_cents: 15000,
    amount_due_today_cents: 7500,
    remaining_balance_cents: 7500,
    requires_manual_quote: false,
    checkout_eligible: true,
    quote_hash: hash,
    tax_status: 'not_required',
    manual_reasons: [],
    ...overrides,
  };
}

test('normalizes only catalog-key checkout inputs and the account choice', () => {
  assert.deepEqual(
    normalizeCheckoutInput({
      offerKey: ' photography-portraits-solo-express ',
      baseQuantity: 2,
      addOns: [{ key: 'extra-image', quantity: 3 }],
      printItems: [{ key: 'print-8x10' }],
      accountChoice: 'guest',
      idempotencyKey: 'checkout-uuid-1',
    }),
    {
      offerKey: 'photography-portraits-solo-express',
      baseQuantity: 2,
      addOns: [{ key: 'extra-image', quantity: 3 }],
      printItems: [{ key: 'print-8x10', quantity: 1 }],
      accountChoice: 'guest',
      checkoutIdempotencyKey: 'checkout-uuid-1',
    },
  );
});

test('rejects legacy/missing offer input, duplicate items, and weak idempotency keys', () => {
  assert.throws(
    () => normalizeCheckoutInput({ servicePath: ['Photography'], idempotencyKey: 'checkout-uuid-1' }),
    /offer key is required/i,
  );
  assert.throws(
    () =>
      normalizeCheckoutInput({
        offerKey: 'offer',
        addOns: [{ key: 'same' }, { key: 'same' }],
        idempotencyKey: 'checkout-uuid-1',
      }),
    /keys must be unique/i,
  );
  assert.throws(
    () => normalizeCheckoutInput({ offerKey: 'offer', idempotencyKey: 'short' }),
    /8 through 200/i,
  );
});

test('parses canonical snake_case cents without recalculating them', () => {
  const parsed = parseCanonicalQuote(
    quote({
      subtotal_cents: 15801,
      discount_cents: 301,
      tax_cents: 87,
      total_cents: 15587,
      amount_due_today_cents: 7794,
      remaining_balance_cents: 7793,
    }),
  );
  assert.equal(parsed.subtotalCents, 15801);
  assert.equal(parsed.discountCents, 301);
  assert.equal(parsed.taxCents, 87);
  assert.equal(parsed.totalCents, 15587);
  assert.equal(parsed.amountDueTodayCents, 7794);
  assert.equal(parsed.remainingBalanceCents, 7793);
});

test('rejects malformed canonical money and quote hashes', () => {
  assert.throws(() => parseCanonicalQuote(quote({ total_cents: 10.5 })), /non-negative integer/i);
  assert.throws(() => parseCanonicalQuote(quote({ quote_hash: 'not-a-hash' })), /hash is invalid/i);
});

test('blocks both manual quotes and tax-provider-required quotes', () => {
  const manual = parseCanonicalQuote(
    quote({ requires_manual_quote: true, checkout_eligible: false, manual_reasons: ['offer_requires_manual_approval'] }),
  );
  assert.match(canonicalQuoteBlockReason(manual), /manual EVS quote/i);

  const taxProvider = parseCanonicalQuote(
    quote({
      requires_manual_quote: true,
      checkout_eligible: false,
      tax_status: 'provider_required',
      manual_reasons: ['tax_provider_calculation_required'],
    }),
  );
  assert.match(canonicalQuoteBlockReason(taxProvider), /Tax-provider calculation/i);
  assert.equal(canonicalQuoteBlockReason(parseCanonicalQuote(quote())), null);
});

test('maps canonical line amounts directly into staging order line shapes', () => {
  const parsed = parseCanonicalQuote(
    quote({
      line_items: [
        {
          kind: 'add_on_percent',
          key: 'rush',
          label: 'Rush delivery',
          quantity: 1,
          rate_bps: 2500,
          amount_cents: 3750,
        },
      ],
      discount_cents: 500,
    }),
  );
  assert.deepEqual(
    canonicalOrderLines(parsed).map(({ line_type, quantity, unit_amount_cents, total_amount_cents }) => ({
      line_type,
      quantity,
      unit_amount_cents,
      total_amount_cents,
    })),
    [
      { line_type: 'addon', quantity: 1, unit_amount_cents: 3750, total_amount_cents: 3750 },
      { line_type: 'discount', quantity: 1, unit_amount_cents: -500, total_amount_cents: -500 },
    ],
  );
});

test('recognizes Postgres uniqueness and exclusion collisions', () => {
  assert.equal(isUniqueViolation({ code: '23505' }), true);
  assert.equal(isUniqueViolation({ message: 'duplicate key value' }), true);
  assert.equal(isUniqueViolation({ code: '23P01' }), false);
  assert.equal(isBookingCollision({ code: '23P01' }), true);
  assert.equal(isBookingCollision({ message: 'violates exclusion constraint evs_booking_holds_no_staging_overlap' }), true);
  assert.equal(isBookingCollision({ message: 'conflicting key value violates exclusion constraint "x"' }), true);
  assert.equal(isBookingCollision({ code: '23505' }), false);
  assert.equal(isBookingCollision(null), false);
});

test('blocks quotes from the wrong catalog version or environment', () => {
  const wrongVersion = parseCanonicalQuote(quote({ catalog_version: 'evs-launch-v0' }));
  assert.match(canonicalQuoteBlockReason(wrongVersion), /not from the active staging catalog/i);

  const wrongEnvironment = parseCanonicalQuote(quote({ data_environment: 'production' }));
  assert.match(canonicalQuoteBlockReason(wrongEnvironment), /not from the active staging catalog/i);
});

test('blocks quotes with no payable amount due today', () => {
  const free = parseCanonicalQuote(
    quote({ total_cents: 0, amount_due_today_cents: 0, remaining_balance_cents: 0 }),
  );
  assert.match(canonicalQuoteBlockReason(free), /no payable amount due today/i);
});

test('tax-provider block wins over the generic manual-quote block', () => {
  const both = parseCanonicalQuote(
    quote({
      requires_manual_quote: true,
      checkout_eligible: false,
      tax_status: 'provider_required',
      manual_reasons: ['offer_requires_manual_approval', 'tax_provider_calculation_required'],
    }),
  );
  assert.match(canonicalQuoteBlockReason(both), /Tax-provider calculation/i);
});

test('maps print and unknown canonical kinds to order line types', () => {
  const parsed = parseCanonicalQuote(
    quote({
      line_items: [
        { kind: 'offer', key: 'o', label: 'Offer', quantity: 1, unit_amount_cents: 10000, amount_cents: 10000 },
        { kind: 'print', key: 'p', label: '8x10 Print', quantity: 2, unit_amount_cents: 1200, amount_cents: 2400 },
        { kind: 'future_kind', key: 'x', label: 'Future line', quantity: 1, amount_cents: 500 },
      ],
      subtotal_cents: 12900,
      total_cents: 12900,
    }),
  );
  const lines = canonicalOrderLines(parsed);
  assert.equal(lines[0].line_type, 'service');
  assert.equal(lines[1].line_type, 'print');
  assert.equal(lines[1].unit_amount_cents, 1200);
  assert.equal(lines[2].line_type, 'other');
  // No discount/tax lines are emitted when those totals are zero.
  assert.equal(lines.length, 3);
});

test('canonical order lines reconcile against server totals (money never recomputed client-side)', () => {
  const parsed = parseCanonicalQuote(
    quote({
      line_items: [
        { kind: 'offer', key: 'o', label: 'Offer', quantity: 2, unit_amount_cents: 15000, amount_cents: 30000 },
        { kind: 'add_on', key: 'a', label: 'Add-on', quantity: 1, unit_amount_cents: 2500, amount_cents: 2500 },
      ],
      subtotal_cents: 32500,
      discount_cents: 3250,
      tax_cents: 950,
      total_cents: 30200,
      amount_due_today_cents: 15100,
      remaining_balance_cents: 15100,
    }),
  );
  const lines = canonicalOrderLines(parsed);
  const merchandise = lines
    .filter((line) => !['discount', 'tax'].includes(line.line_type))
    .reduce((sum, line) => sum + line.total_amount_cents, 0);
  const discount = lines.find((line) => line.line_type === 'discount');
  const tax = lines.find((line) => line.line_type === 'tax');
  assert.equal(merchandise, parsed.subtotalCents);
  assert.equal(discount?.total_amount_cents, -parsed.discountCents);
  assert.equal(tax?.total_amount_cents, parsed.taxCents);
  assert.equal(merchandise + (discount?.total_amount_cents || 0) + (tax?.total_amount_cents || 0), parsed.totalCents);
  // Retainer split stays exactly as the server quoted it: due + balance = total.
  assert.equal(parsed.amountDueTodayCents + parsed.remainingBalanceCents, parsed.totalCents);
});

test('rejects out-of-range base quantities and invalid account choices', () => {
  for (const baseQuantity of [0, -1, 1000, 1.5, 'two']) {
    assert.throws(
      () => normalizeCheckoutInput({ offerKey: 'offer', baseQuantity, idempotencyKey: 'checkout-uuid-1' }),
      /Base quantity/i,
    );
  }
  assert.throws(
    () => normalizeCheckoutInput({ offerKey: 'offer', accountChoice: 'admin_override', idempotencyKey: 'checkout-uuid-1' }),
    /account choice/i,
  );
});

test('rejects non-array catalog inputs and control characters in idempotency keys', () => {
  assert.throws(
    () => normalizeCheckoutInput({ offerKey: 'offer', addOns: { key: 'x' }, idempotencyKey: 'checkout-uuid-1' }),
    /must be an array/i,
  );
  assert.throws(
    () => normalizeCheckoutInput({ offerKey: 'offer', idempotencyKey: 'checkout-uuid-\n1' }),
    /8 through 200 printable/i,
  );
});

test('rejects negative canonical cents and out-of-range line quantities', () => {
  assert.throws(() => parseCanonicalQuote(quote({ discount_cents: -1 })), /non-negative integer/i);
  assert.throws(
    () =>
      parseCanonicalQuote(
        quote({
          line_items: [{ kind: 'offer', key: 'o', label: 'O', quantity: 1000, amount_cents: 100 }],
        }),
      ),
    /quantity/i,
  );
});
