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
  assert.equal(isBookingCollision({ code: '23P01' }), true);
  assert.equal(isBookingCollision({ message: 'violates exclusion constraint evs_booking_holds_no_staging_overlap' }), true);
  assert.equal(isBookingCollision({ code: '23505' }), false);
});
