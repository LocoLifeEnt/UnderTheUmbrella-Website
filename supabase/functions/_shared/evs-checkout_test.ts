import {
  EVS_CATALOG_VERSION,
  canonicalOrderLines,
  canonicalQuoteBlockReason,
  isBookingCollision,
  isUniqueViolation,
  normalizeCheckoutInput,
  parseCanonicalQuote
} from './evs-checkout.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function expectThrows(fn: () => unknown, text: string) {
  let message = '';
  try {
    fn();
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes(text), `Expected error containing "${text}", got "${message}".`);
}

function quote(overrides: Record<string, unknown> = {}) {
  return parseCanonicalQuote({
    catalog_version: EVS_CATALOG_VERSION,
    data_environment: 'staging',
    currency: 'usd',
    offer_key: 'video-production.express-video',
    line_items: [
      {
        kind: 'offer',
        key: 'video-production.express-video',
        label: 'Express Video',
        quantity: 1,
        unit_amount_cents: 14900,
        amount_cents: 14900
      }
    ],
    subtotal_cents: 14900,
    discount_cents: 0,
    tax_cents: 0,
    total_cents: 14900,
    amount_due_today_cents: 7450,
    remaining_balance_cents: 7450,
    requires_manual_quote: false,
    checkout_eligible: true,
    quote_hash: 'a'.repeat(64),
    tax_status: 'provider_required',
    manual_reasons: ['tax_provider_calculation_required'],
    ...overrides
  });
}

Deno.test('normalizes only catalog keys and ignores browser-computed money', () => {
  const normalized = normalizeCheckoutInput({
    offerKey: 'video-production.express-video',
    baseQuantity: 1,
    addOns: [{ key: 'video-add-ons.additional-hour', quantity: 2 }],
    printItems: [],
    accountChoice: 'guest',
    checkoutIdempotencyKey: 'checkout-test-0001',
    totalCents: 1,
    discountCents: 14900,
    taxCents: 0
  });
  assert(normalized.offerKey === 'video-production.express-video', 'Offer key changed.');
  assert(!('totalCents' in normalized), 'Browser total leaked into normalized server input.');
  assert(normalized.addOns[0].quantity === 2, 'Add-on quantity was not normalized.');
});

Deno.test('rejects duplicate catalog line keys and weak idempotency keys', () => {
  expectThrows(
    () =>
      normalizeCheckoutInput({
        offerKey: 'video-production.express-video',
        addOns: [
          { key: 'video-add-ons.additional-hour', quantity: 1 },
          { key: 'video-add-ons.additional-hour', quantity: 2 }
        ],
        checkoutIdempotencyKey: 'checkout-test-0002'
      }),
    'must be unique'
  );
  expectThrows(
    () =>
      normalizeCheckoutInput({
        offerKey: 'video-production.express-video',
        checkoutIdempotencyKey: 'short'
      }),
    '8 through 200'
  );
});

Deno.test('blocks checkout when trusted tax calculation is unavailable', () => {
  const reason = canonicalQuoteBlockReason(quote());
  assert(reason?.includes('Tax-provider calculation is required'), 'Missing tax provider did not block checkout.');
});

Deno.test('blocks manual quote offers even when tax status is complete', () => {
  const reason = canonicalQuoteBlockReason(
    quote({
      tax_status: 'trusted_service_role',
      manual_reasons: ['manual_quote_required'],
      requires_manual_quote: true,
      checkout_eligible: false
    })
  );
  assert(reason?.includes('manual EVS quote'), 'Manual quote offer did not block checkout.');
});

Deno.test('canonical order lines carry quote hash and explicit discount/tax rows', () => {
  const canonical = quote({
    discount_cents: 1490,
    tax_cents: 1073,
    total_cents: 14483,
    tax_status: 'trusted_service_role',
    manual_reasons: []
  });
  const lines = canonicalOrderLines(canonical);
  assert(lines.length === 3, `Expected service, discount, and tax lines; got ${lines.length}.`);
  assert(lines.every((line) => line.metadata.canonical_quote_hash === canonical.quoteHash), 'Quote hash missing.');
  assert(lines.find((line) => line.line_type === 'discount')?.total_amount_cents === -1490, 'Discount sign is wrong.');
});

Deno.test('recognizes database idempotency and exclusion-constraint collisions', () => {
  assert(isUniqueViolation({ code: '23505' }), 'Postgres unique violation was not recognized.');
  assert(isBookingCollision({ code: '23P01' }), 'Postgres exclusion violation was not recognized.');
  assert(
    isBookingCollision({ message: 'violates exclusion constraint evs_booking_holds_no_staging_overlap' }),
    'Named hold collision was not recognized.'
  );
});
