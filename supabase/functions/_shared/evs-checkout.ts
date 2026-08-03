export const EVS_CATALOG_VERSION = 'evs-launch-v1';
export const EVS_DATA_ENVIRONMENT = 'staging';
export const EVS_RESOURCE_KEY = 'evs-primary-creator';

export type AccountChoice = 'guest' | 'free_portal' | 'paid_membership';

export type CatalogItemInput = {
  key: string;
  quantity: number;
};

export type NormalizedCheckoutInput = {
  offerKey: string;
  baseQuantity: number;
  addOns: CatalogItemInput[];
  printItems: CatalogItemInput[];
  accountChoice: AccountChoice;
  checkoutIdempotencyKey: string;
};

export type CanonicalLineItem = {
  kind: string;
  key: string;
  label: string;
  quantity: number;
  unit_amount_cents?: number;
  amount_cents: number;
  [key: string]: unknown;
};

export type CanonicalQuote = {
  catalogVersion: string;
  dataEnvironment: string;
  currency: string;
  offerKey: string;
  lineItems: CanonicalLineItem[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  amountDueTodayCents: number;
  remainingBalanceCents: number;
  requiresManualQuote: boolean;
  checkoutEligible: boolean;
  quoteHash: string;
  taxStatus: string;
  manualReasons: string[];
  raw: Record<string, unknown>;
};

function requiredText(value: unknown, label: string) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${label} is required.`);
  return text;
}

function integerInRange(value: unknown, label: string, minimum: number, maximum: number) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return number;
}

function normalizeCatalogItems(value: unknown, label: string) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${label}[${index}] must be an object.`);
    }
    const item = entry as Record<string, unknown>;
    const key = requiredText(item.key, `${label}[${index}].key`);
    if (seen.has(key)) throw new Error(`${label} keys must be unique: ${key}.`);
    seen.add(key);
    return {
      key,
      quantity: integerInRange(item.quantity ?? 1, `${label}[${index}].quantity`, 1, 100)
    };
  });
}

export function normalizeCheckoutInput(payload: Record<string, unknown>): NormalizedCheckoutInput {
  const accountChoice = String(payload.accountChoice ?? 'guest') as AccountChoice;
  if (!['guest', 'free_portal', 'paid_membership'].includes(accountChoice)) {
    throw new Error('Invalid account choice.');
  }
  const checkoutIdempotencyKey = requiredText(
    payload.checkoutIdempotencyKey ?? payload.idempotencyKey,
    'Checkout idempotency key'
  );
  if (checkoutIdempotencyKey.length < 8 || checkoutIdempotencyKey.length > 200 || /[\u0000-\u001f\u007f]/.test(checkoutIdempotencyKey)) {
    throw new Error('Checkout idempotency key must be 8 through 200 printable characters.');
  }
  return {
    offerKey: requiredText(payload.offerKey, 'EVS offer key'),
    baseQuantity: integerInRange(payload.baseQuantity ?? 1, 'Base quantity', 1, 999),
    addOns: normalizeCatalogItems(payload.addOns, 'Add-ons'),
    printItems: normalizeCatalogItems(payload.printItems, 'Print items'),
    accountChoice,
    checkoutIdempotencyKey
  };
}

function canonicalCents(value: unknown, label: string) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error(`Canonical quote ${label} must be a non-negative integer.`);
  }
  return cents;
}

function canonicalBoolean(value: unknown, label: string) {
  if (typeof value !== 'boolean') throw new Error(`Canonical quote ${label} must be boolean.`);
  return value;
}

export function parseCanonicalQuote(value: unknown): CanonicalQuote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Canonical quote RPC returned an invalid response.');
  }
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.line_items)) throw new Error('Canonical quote line_items must be an array.');
  const lineItems = raw.line_items.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Canonical quote line_items[${index}] must be an object.`);
    }
    const line = entry as Record<string, unknown>;
    const quantity = integerInRange(line.quantity ?? 1, `Canonical line ${index} quantity`, 1, 999);
    const normalized: CanonicalLineItem = {
      ...line,
      kind: requiredText(line.kind, `Canonical line ${index} kind`),
      key: requiredText(line.key, `Canonical line ${index} key`),
      label: requiredText(line.label, `Canonical line ${index} label`),
      quantity,
      amount_cents: canonicalCents(line.amount_cents, `line_items[${index}].amount_cents`)
    };
    if (line.unit_amount_cents != null) {
      normalized.unit_amount_cents = canonicalCents(
        line.unit_amount_cents,
        `line_items[${index}].unit_amount_cents`
      );
    }
    return normalized;
  });
  const catalogVersion = requiredText(raw.catalog_version, 'Canonical catalog version');
  const dataEnvironment = requiredText(raw.data_environment ?? EVS_DATA_ENVIRONMENT, 'Canonical data environment');
  const currency = requiredText(raw.currency, 'Canonical currency').toLowerCase();
  const offerKey = requiredText(
    raw.offer_key ?? lineItems.find((line) => line.kind === 'offer')?.key,
    'Canonical offer key'
  );
  const quoteHash = requiredText(raw.quote_hash, 'Canonical quote hash');
  if (!/^[a-f0-9]{64}$/i.test(quoteHash)) throw new Error('Canonical quote hash is invalid.');
  const manualReasons = Array.isArray(raw.manual_reasons)
    ? raw.manual_reasons.map((reason) => String(reason))
    : [];
  return {
    catalogVersion,
    dataEnvironment,
    currency,
    offerKey,
    lineItems,
    subtotalCents: canonicalCents(raw.subtotal_cents, 'subtotal_cents'),
    discountCents: canonicalCents(raw.discount_cents, 'discount_cents'),
    taxCents: canonicalCents(raw.tax_cents, 'tax_cents'),
    totalCents: canonicalCents(raw.total_cents, 'total_cents'),
    amountDueTodayCents: canonicalCents(raw.amount_due_today_cents, 'amount_due_today_cents'),
    remainingBalanceCents: canonicalCents(raw.remaining_balance_cents, 'remaining_balance_cents'),
    requiresManualQuote: canonicalBoolean(raw.requires_manual_quote, 'requires_manual_quote'),
    checkoutEligible: canonicalBoolean(raw.checkout_eligible, 'checkout_eligible'),
    quoteHash,
    taxStatus: String(raw.tax_status ?? ''),
    manualReasons,
    raw
  };
}

export function canonicalQuoteBlockReason(quote: CanonicalQuote) {
  if (
    quote.taxStatus === 'provider_required' ||
    quote.manualReasons.includes('tax_provider_calculation_required')
  ) {
    return 'Tax-provider calculation is required before this selection can be checked out.';
  }
  if (quote.requiresManualQuote || !quote.checkoutEligible) {
    return 'This selection requires a manual EVS quote and is not eligible for checkout.';
  }
  if (quote.catalogVersion !== EVS_CATALOG_VERSION || quote.dataEnvironment !== EVS_DATA_ENVIRONMENT) {
    return 'The canonical EVS quote is not from the active staging catalog.';
  }
  if (quote.amountDueTodayCents <= 0) {
    return 'The canonical EVS quote has no payable amount due today.';
  }
  return null;
}

export function canonicalOrderLines(quote: CanonicalQuote) {
  const kindMap: Record<string, string> = {
    offer: 'service',
    add_on: 'addon',
    add_on_percent: 'addon',
    print: 'print'
  };
  const lines: Array<{ line_type: string; description: string; quantity: number; unit_amount_cents: number; total_amount_cents: number; metadata: Record<string, unknown> }> = quote.lineItems.map((line) => ({
    line_type: kindMap[line.kind] || 'other',
    description: line.label,
    quantity: line.quantity,
    unit_amount_cents: line.unit_amount_cents ?? line.amount_cents,
    total_amount_cents: line.amount_cents,
    metadata: { ...line, canonical_quote_hash: quote.quoteHash }
  }));
  if (quote.discountCents > 0) {
    lines.push({
      line_type: 'discount',
      description: 'Canonical catalog discount',
      quantity: 1,
      unit_amount_cents: -quote.discountCents,
      total_amount_cents: -quote.discountCents,
      metadata: { canonical_quote_hash: quote.quoteHash }
    });
  }
  if (quote.taxCents > 0) {
    lines.push({
      line_type: 'tax',
      description: 'Canonical tax',
      quantity: 1,
      unit_amount_cents: quote.taxCents,
      total_amount_cents: quote.taxCents,
      metadata: { canonical_quote_hash: quote.quoteHash }
    });
  }
  return lines;
}

export function isUniqueViolation(error: { code?: string; message?: string } | null | undefined) {
  return error?.code === '23505' || String(error?.message ?? '').toLowerCase().includes('duplicate');
}

export function isBookingCollision(error: { code?: string; message?: string } | null | undefined) {
  const message = String(error?.message ?? '').toLowerCase();
  return error?.code === '23P01' || message.includes('evs_booking_holds_no_staging_overlap') || message.includes('exclusion constraint');
}
