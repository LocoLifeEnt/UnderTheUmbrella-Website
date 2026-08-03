import Stripe from 'npm:stripe@17.5.0';
import {
  createClient,
  type SupabaseClient as SupabaseClientType
} from 'npm:@supabase/supabase-js@2.49.1';
import { assertStripeSandbox, OWNER_TEST_EMAIL } from '../_shared/evs-sandbox.ts';
import {
  EVS_CATALOG_VERSION,
  EVS_DATA_ENVIRONMENT,
  EVS_RESOURCE_KEY,
  canonicalOrderLines,
  canonicalQuoteBlockReason,
  isBookingCollision,
  isUniqueViolation,
  normalizeCheckoutInput,
  parseCanonicalQuote,
  type CanonicalQuote,
  type NormalizedCheckoutInput
} from '../_shared/evs-checkout.ts';
import { corsHeaders, credentialGate, jsonResponse } from '../_shared/http.ts';

const requiredSecrets = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_SECRET_KEY'];
const BUSINESS_SLUG = 'under-da-umbrella';
const BRAND_SLUG = 'eye-vision-studioz';
const CHECKOUT_FUNCTION = 'create-evs-checkout-intent';
const CHECKOUT_ORIGIN = 'evs_public_checkout';
const HOLD_MINUTES = 15;
const HOLD_GRACE_MINUTES = 5;

type SupabaseClient = SupabaseClientType<any, 'public', any>;

type CustomerContext = {
  customerId: string;
  appUserId: string | null;
  email: string;
  name: string;
  isGuest: boolean;
};

function missingSecrets() {
  return requiredSecrets.filter((key) => !Deno.env.get(key));
}
function assertString(value: unknown, label: string) {
  const text = String(value || '').trim();
  if (!text) throw new Error(`${label} is required.`);
  return text;
}
function numberCode(prefix: string) {
  const date = new Date();
  return `${prefix}-${date.getUTCFullYear()}-${crypto.randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
}
async function sha256Hex(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
async function insertOne(
  supabase: SupabaseClient,
  table: string,
  row: Record<string, unknown>,
  select = '*'
) {
  const { data, error } = await supabase.from(table).insert(row).select(select).single();
  if (error) throw new Error(`${table} insert failed: ${error.message}`);
  return data as any;
}
async function maybeSingle(
  supabase: SupabaseClient,
  table: string,
  select: string,
  column: string,
  value: string
) {
  const { data, error } = await supabase.from(table).select(select).eq(column, value).maybeSingle();
  if (error) throw new Error(`${table} lookup failed: ${error.message}`);
  return data as any | null;
}
async function businessBrand(supabase: SupabaseClient) {
  const { data: business, error: businessError } = await supabase
    .from('businesses')
    .select('id')
    .eq('slug', BUSINESS_SLUG)
    .single();
  if (businessError) throw new Error(`Business lookup failed: ${businessError.message}`);
  const { data: brand, error: brandError } = await supabase
    .from('brands')
    .select('id')
    .eq('slug', BRAND_SLUG)
    .single();
  if (brandError) throw new Error(`Brand lookup failed: ${brandError.message}`);
  return { businessId: business.id, brandId: brand.id };
}
async function ensureAuthenticatedCustomer(
  supabase: SupabaseClient,
  request: Request,
  payload: Record<string, any>
): Promise<CustomerContext> {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new Error('Login is required for this account choice.');
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData?.user?.id)
    throw new Error('Login is required for this account choice.');
  const email = authData.user.email || '';
  if (!email) throw new Error('Authenticated account email is required.');
  const { brandId, businessId } = await businessBrand(supabase);
  let appUser = await maybeSingle(
    supabase,
    'users',
    'id, email, display_name',
    'auth_user_id',
    authData.user.id
  );
  if (!appUser) {
    appUser = await insertOne(
      supabase,
      'users',
      {
        auth_user_id: authData.user.id,
        email,
        display_name:
          authData.user.user_metadata?.display_name ||
          authData.user.user_metadata?.full_name ||
          email,
        username: authData.user.user_metadata?.username || null,
        marketing_opt_in: Boolean(authData.user.user_metadata?.marketing_opt_in),
        status: 'active',
        metadata: { created_by: CHECKOUT_FUNCTION },
        data_environment: EVS_DATA_ENVIRONMENT
      },
      'id, email, display_name'
    );
  }
  const { data: existing, error: lookupError } = await supabase
    .from('customers')
    .select('id, email, first_name, last_name')
    .eq('user_id', appUser.id)
    .eq('brand_id', brandId)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  if (lookupError) throw new Error(`Customer lookup failed: ${lookupError.message}`);
  let customer = existing as any | null;
  if (!customer) {
    customer = await insertOne(
      supabase,
      'customers',
      {
        user_id: appUser.id,
        business_id: businessId,
        brand_id: brandId,
        email,
        status: 'active',
        source: 'website_auth_checkout',
        internal_customer_number: numberCode('UDA'),
        portal_status: 'active',
        portal_expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        marketing_opt_in: Boolean(authData.user.user_metadata?.marketing_opt_in),
        metadata: { created_by: CHECKOUT_FUNCTION, accountChoice: payload.accountChoice },
        data_environment: EVS_DATA_ENVIRONMENT
      },
      'id, email, first_name, last_name'
    );
    await supabase.from('customer_portal_profiles').insert({
      customer_id: customer.id,
      portal_status: 'active',
      access_expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
      data_environment: EVS_DATA_ENVIRONMENT
    });
  }
  return {
    customerId: customer.id,
    appUserId: appUser.id,
    email,
    name: appUser.display_name || email,
    isGuest: false
  };
}
async function createGuestCustomer(
  supabase: SupabaseClient,
  payload: Record<string, any>
): Promise<CustomerContext> {
  const guest = payload.guest || {};
  const email = assertString(guest.email, 'Guest email').toLowerCase();
  const name = assertString(guest.name, 'Guest name');
  const { brandId, businessId } = await businessBrand(supabase);
  const [firstName, ...rest] = name.split(/\s+/);
  const customer = await insertOne(
    supabase,
    'customers',
    {
      business_id: businessId,
      brand_id: brandId,
      first_name: firstName || 'Guest',
      last_name: rest.join(' ') || null,
      email,
      status: 'lead',
      source: 'website_guest_checkout',
      internal_customer_number: numberCode('UDA'),
      portal_status: 'guest_only',
      portal_expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      marketing_opt_in: false,
      metadata: { created_by: CHECKOUT_FUNCTION, guest_checkout: true },
      data_environment: EVS_DATA_ENVIRONMENT
    },
    'id, email, first_name, last_name'
  );
  await supabase.from('customer_portal_profiles').insert({
    customer_id: customer.id,
    portal_status: 'guest_only',
    access_expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
    data_environment: EVS_DATA_ENVIRONMENT
  });
  return { customerId: customer.id, appUserId: null, email, name, isGuest: true };
}
function quoteAuditPayload(quote: CanonicalQuote) {
  return {
    catalog_version: quote.catalogVersion,
    data_environment: quote.dataEnvironment,
    currency: quote.currency,
    offer_key: quote.offerKey,
    line_items: quote.lineItems,
    subtotal_cents: quote.subtotalCents,
    discount_cents: quote.discountCents,
    tax_cents: quote.taxCents,
    total_cents: quote.totalCents,
    amount_due_today_cents: quote.amountDueTodayCents,
    remaining_balance_cents: quote.remainingBalanceCents,
    requires_manual_quote: quote.requiresManualQuote,
    checkout_eligible: quote.checkoutEligible,
    quote_hash: quote.quoteHash,
    tax_status: quote.taxStatus,
    manual_reasons: quote.manualReasons
  };
}

async function canonicalCatalogQuote(
  supabase: SupabaseClient,
  input: NormalizedCheckoutInput,
  membershipActive: boolean
) {
  const { data, error } = await supabase.rpc('evs_quote_catalog_v1', {
    p_offer_key: input.offerKey,
    p_base_quantity: input.baseQuantity,
    p_add_ons: input.addOns,
    p_print_items: input.printItems,
    p_membership_active: membershipActive,
    p_tax_cents: null,
    p_tax_source: null,
    p_catalog_version: EVS_CATALOG_VERSION,
    p_data_environment: EVS_DATA_ENVIRONMENT
  });
  if (error) throw new Error(`Canonical EVS quote failed: ${error.message}`);
  return parseCanonicalQuote(data);
}

async function activeMembership(supabase: SupabaseClient, customerId: string) {
  const { data, error } = await supabase
    .from('evs_memberships')
    .select('id')
    .eq('customer_id', customerId)
    .eq('status', 'active')
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Membership lookup failed: ${error.message}`);
  return Boolean(data);
}

async function stagingResourceId(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from('evs_calendar_resources')
    .select('id')
    .eq('resource_key', EVS_RESOURCE_KEY)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .eq('status', 'active')
    .single();
  if (error || !data?.id) {
    throw new Error(`EVS booking resource lookup failed: ${error?.message || 'resource unavailable'}`);
  }
  return data.id as string;
}

async function existingCheckoutResponse(
  supabase: SupabaseClient,
  stripe: Stripe,
  idempotencyKey: string,
  fingerprint: string
): Promise<Response | null> {
  const { data: order, error } = await supabase
    .from('evs_orders')
    .select('id, order_number, project_id, booking_id, amount_due_today_cents, currency, pricing_version, server_quote, metadata')
    .eq('checkout_idempotency_key', idempotencyKey)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  if (error) throw new Error(`Idempotent checkout lookup failed: ${error.message}`);
  if (!order) return null;
  if (order.metadata?.checkout_fingerprint !== fingerprint) {
    return jsonResponse({ error: 'Checkout idempotency key is already in use.' }, 409);
  }
  const { data: payment, error: paymentError } = await supabase
    .from('evs_payments')
    .select('id, provider_payment_intent_id')
    .eq('order_id', order.id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  if (paymentError) throw new Error(`Idempotent payment lookup failed: ${paymentError.message}`);
  if (!payment?.provider_payment_intent_id) {
    return jsonResponse({ status: 'checkout_in_progress', orderId: order.id }, 409);
  }
  const paymentIntent = await stripe.paymentIntents.retrieve(payment.provider_payment_intent_id);
  if (!paymentIntent.client_secret) throw new Error('Existing Stripe PaymentIntent has no client secret.');
  const [{ data: project }, { data: booking }] = await Promise.all([
    supabase.from('evs_projects').select('id, project_number').eq('id', order.project_id).single(),
    supabase.from('evs_bookings').select('id, booking_number').eq('id', order.booking_id).single()
  ]);
  const guestToken = order.metadata?.guest_checkout
    ? await sha256Hex(`${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${idempotencyKey}:${order.id}`)
    : '';
  const canonical = parseCanonicalQuote(order.server_quote);
  return jsonResponse({
    status: 'payment_intent_created',
    idempotentReplay: true,
    clientSecret: paymentIntent.client_secret,
    paymentIntentId: paymentIntent.id,
    amountDueTodayCents: canonical.amountDueTodayCents,
    currency: canonical.currency,
    pricingVersion: canonical.catalogVersion,
    quoteHash: canonical.quoteHash,
    projectId: project?.id,
    projectNumber: project?.project_number,
    bookingId: booking?.id,
    bookingNumber: booking?.booking_number,
    orderId: order.id,
    orderNumber: order.order_number,
    paymentId: payment.id,
    guestPortalUrl: guestToken ? `/pages/guest.html?mode=production&token=${guestToken}` : '',
    guestToken: guestToken || undefined,
    serverQuote: quoteAuditPayload(canonical)
  });
}

async function createCheckoutIntent(
  request: Request,
  supabase: SupabaseClient,
  stripe: Stripe,
  payload: Record<string, any>
) {
  const input = normalizeCheckoutInput(payload);
  const accountChoice = input.accountChoice;
  const selectedSlot = payload.selectedSlot || {};
  const appointmentStart = assertString(selectedSlot.start, 'Selected appointment start');
  const appointmentEnd = assertString(selectedSlot.end, 'Selected appointment end');
  const startMillis = Date.parse(appointmentStart);
  const endMillis = Date.parse(appointmentEnd);
  if (Number.isNaN(startMillis) || Number.isNaN(endMillis) || endMillis <= startMillis)
    throw new Error('Selected appointment time is invalid.');
  let checkoutFingerprint = '';
  let quote: CanonicalQuote | null = null;
  if (accountChoice === 'guest') {
    const guestEmail = assertString(payload.guest?.email, 'Guest email').toLowerCase();
    checkoutFingerprint = await sha256Hex(`${accountChoice}:${guestEmail}:${input.offerKey}`);
    const guestReplay = await existingCheckoutResponse(
      supabase,
      stripe,
      input.checkoutIdempotencyKey,
      checkoutFingerprint
    );
    if (guestReplay) return guestReplay;
    quote = await canonicalCatalogQuote(supabase, input, false);
    const guestBlockReason = canonicalQuoteBlockReason(quote);
    if (guestBlockReason) {
      return jsonResponse(
        {
          status: 'manual_quote_required',
          publicMessage: guestBlockReason,
          requiresManualQuote: quote.requiresManualQuote,
          checkoutEligible: quote.checkoutEligible,
          taxStatus: quote.taxStatus,
          manualReasons: quote.manualReasons,
          quoteHash: quote.quoteHash
        },
        422
      );
    }
  }
  const customer =
    accountChoice === 'guest'
      ? await createGuestCustomer(supabase, payload)
      : await ensureAuthenticatedCustomer(supabase, request, payload);
  if (!checkoutFingerprint) {
    checkoutFingerprint = await sha256Hex(
      `${accountChoice}:${customer.email.toLowerCase()}:${input.offerKey}`
    );
    const replay = await existingCheckoutResponse(
      supabase,
      stripe,
      input.checkoutIdempotencyKey,
      checkoutFingerprint
    );
    if (replay) return replay;
  }
  const membershipActive =
    accountChoice === 'guest' ? false : await activeMembership(supabase, customer.customerId);
  if (accountChoice === 'paid_membership' && !membershipActive) {
    return jsonResponse(
      { publicMessage: 'An active paid membership is required for this account choice.' },
      422
    );
  }
  quote ??= await canonicalCatalogQuote(supabase, input, membershipActive);
  const blockReason = canonicalQuoteBlockReason(quote);
  if (blockReason) {
    return jsonResponse(
      {
        status: 'manual_quote_required',
        publicMessage: blockReason,
        requiresManualQuote: quote.requiresManualQuote,
        checkoutEligible: quote.checkoutEligible,
        taxStatus: quote.taxStatus,
        manualReasons: quote.manualReasons,
        quoteHash: quote.quoteHash
      },
      422
    );
  }
  const resourceId = await stagingResourceId(supabase);
  const offerLine = quote.lineItems.find((line) => line.kind === 'offer');
  const selectedService = offerLine?.label || quote.offerKey;
  const project = await insertOne(
    supabase,
    'evs_projects',
    {
      project_number: numberCode('EVS'),
      customer_id: customer.customerId,
      title: `EVS ${selectedService}`,
      selected_service_path: [quote.offerKey],
      selected_service_label: selectedService,
      status: 'pending_payment',
      portal_status: customer.isGuest ? 'guest_only' : 'active',
      payment_status: 'pending',
      source: customer.isGuest ? 'guest' : 'website',
      metadata: {
        accountChoice,
        checkout_source: CHECKOUT_ORIGIN,
        offer_key: input.offerKey,
        base_quantity: input.baseQuantity,
        add_ons: input.addOns,
        print_items: input.printItems,
        catalog_version: quote.catalogVersion,
        quote_hash: quote.quoteHash
      },
      data_environment: EVS_DATA_ENVIRONMENT
    },
    'id, project_number'
  );
  const booking = await insertOne(
    supabase,
    'evs_bookings',
    {
      booking_number: numberCode('BOOK'),
      project_id: project.id,
      customer_id: customer.customerId,
      selected_service_path: [quote.offerKey],
      selected_service_label: selectedService,
      status: 'pending_payment',
      appointment_start: appointmentStart,
      appointment_end: appointmentEnd,
      timezone: 'America/Chicago',
      payment_status: 'pending',
      final_balance_status: quote.remainingBalanceCents > 0 ? 'due' : 'not_due',
      metadata: {
        slot: selectedSlot,
        resource_key: EVS_RESOURCE_KEY,
        catalog_version: quote.catalogVersion,
        quote_hash: quote.quoteHash
      },
      data_environment: EVS_DATA_ENVIRONMENT
    },
    'id, booking_number'
  );
  const holdExpiresAt = new Date(Date.now() + HOLD_MINUTES * 60 * 1000).toISOString();
  const holdGraceExpiresAt = new Date(
    Date.now() + (HOLD_MINUTES + HOLD_GRACE_MINUTES) * 60 * 1000
  ).toISOString();
  const { data: hold, error: holdError } = await supabase
    .from('evs_booking_holds')
    .insert({
      project_id: project.id,
      customer_id: customer.customerId,
      booking_id: booking.id,
      resource_id: resourceId,
      appointment_start: appointmentStart,
      appointment_end: appointmentEnd,
      timezone: 'America/Chicago',
      status: 'active',
      expires_at: holdExpiresAt,
      grace_expires_at: holdGraceExpiresAt,
      metadata: {
        checkout_idempotency_key: input.checkoutIdempotencyKey,
        resource_key: EVS_RESOURCE_KEY,
        quote_hash: quote.quoteHash
      },
      data_environment: EVS_DATA_ENVIRONMENT
    })
    .select('id, expires_at')
    .single();
  if (holdError) {
    await supabase.from('evs_projects').delete().eq('id', project.id);
    if (isBookingCollision(holdError)) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const duplicate = await existingCheckoutResponse(
        supabase,
        stripe,
        input.checkoutIdempotencyKey,
        checkoutFingerprint
      );
      if (duplicate) return duplicate;
      return jsonResponse(
        { status: 'slot_unavailable', publicMessage: 'That EVS time slot was just reserved.' },
        409
      );
    }
    throw new Error(`EVS booking hold failed: ${holdError.message}`);
  }
  const { data: order, error: orderError } = await supabase
    .from('evs_orders')
    .insert({
      order_number: numberCode('ORDER'),
      customer_id: customer.customerId,
      project_id: project.id,
      booking_id: booking.id,
      status: 'pending_payment',
      currency: quote.currency,
      subtotal_cents: quote.subtotalCents,
      discount_cents: quote.discountCents,
      tax_cents: quote.taxCents,
      total_cents: quote.totalCents,
      amount_due_today_cents: quote.amountDueTodayCents,
      remaining_balance_cents: quote.remainingBalanceCents,
      pricing_version: quote.catalogVersion,
      server_quote: quoteAuditPayload(quote),
      browser_quote: {},
      checkout_idempotency_key: input.checkoutIdempotencyKey,
      metadata: {
        accountChoice,
        selectedSlot,
        checkout_fingerprint: checkoutFingerprint,
        guest_checkout: customer.isGuest,
        booking_hold_id: hold.id,
        quote_hash: quote.quoteHash,
        tax_status: quote.taxStatus
      },
      data_environment: EVS_DATA_ENVIRONMENT
    })
    .select('id, order_number')
    .single();
  if (orderError || !order) {
    await supabase.from('evs_projects').delete().eq('id', project.id);
    if (isUniqueViolation(orderError)) {
      const duplicate = await existingCheckoutResponse(
        supabase,
        stripe,
        input.checkoutIdempotencyKey,
        checkoutFingerprint
      );
      if (duplicate) return duplicate;
    }
    throw new Error(`EVS order insert failed: ${orderError?.message || 'unknown database error'}`);
  }
  const orderLines = canonicalOrderLines(quote).map((line) => ({
    order_id: order.id,
    ...line,
    data_environment: EVS_DATA_ENVIRONMENT
  }));
  if (orderLines.length) {
    const { error } = await supabase.from('evs_order_lines').insert(orderLines);
    if (error) throw new Error(`Order line insert failed: ${error.message}`);
  }
  let guestToken = '';
  let guestTokenHash = '';
  let guestPortalUrl = '';
  if (customer.isGuest) {
    guestToken = await sha256Hex(
      `${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}:${input.checkoutIdempotencyKey}:${order.id}`
    );
    guestTokenHash = await sha256Hex(guestToken);
    await insertOne(
      supabase,
      'evs_guest_access_links',
      {
        project_id: project.id,
        customer_id: customer.customerId,
        token_hash: guestTokenHash,
        status: 'pending',
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        metadata: {
          checkout_source: CHECKOUT_ORIGIN,
          activation: 'after_payment_intent_succeeded',
          checkout_idempotency_key: input.checkoutIdempotencyKey
        },
        data_environment: EVS_DATA_ENVIRONMENT
      },
      'id'
    );
    guestPortalUrl = `/pages/guest.html?mode=production&token=${guestToken}`;
  }
  const paymentIntent = await stripe.paymentIntents.create(
      {
        amount: quote.amountDueTodayCents,
        currency: quote.currency,
        automatic_payment_methods: { enabled: true },
        receipt_email: OWNER_TEST_EMAIL,
        description: `EVS booking ${booking.booking_number}`,
        metadata: {
          project_source: CHECKOUT_ORIGIN,
          account_choice: accountChoice,
          billing_kind: 'booking_payment_intent',
          pricing_version: quote.catalogVersion,
          data_environment: EVS_DATA_ENVIRONMENT,
          quote_hash: quote.quoteHash,
          customer_id: customer.customerId,
          project_id: project.id,
          booking_id: booking.id,
          order_id: order.id,
          membership_id: '',
          guest_token_hash: guestTokenHash,
          booking_hold_id: hold.id,
          booking_amount_cents: String(quote.amountDueTodayCents),
          subscription_amount_cents: '0',
          sandbox: 'true'
        }
      },
      { idempotencyKey: `evs_checkout:${EVS_DATA_ENVIRONMENT}:${input.checkoutIdempotencyKey}` }
    );
  const payment = await insertOne(
    supabase,
    'evs_payments',
    {
      order_id: order.id,
      customer_id: customer.customerId,
      project_id: project.id,
      provider_payment_intent_id: paymentIntent.id,
      status: paymentIntent.status === 'requires_action' ? 'requires_action' : 'pending',
      payment_purpose:
        quote.lineItems.some((line) => line.kind === 'print') ? 'combined' : 'booking_retainer',
      amount_cents: paymentIntent.amount || quote.amountDueTodayCents,
      currency: quote.currency,
      metadata: {
        stripe_status: paymentIntent.status,
        checkout_source: CHECKOUT_ORIGIN,
        order_id: order.id,
        billing_kind: 'booking_payment_intent',
        booking_amount_cents: quote.amountDueTodayCents,
        subscription_amount_cents: 0,
        booking_hold_id: hold.id,
        quote_hash: quote.quoteHash,
        catalog_version: quote.catalogVersion,
        tax_status: quote.taxStatus
      },
      data_environment: EVS_DATA_ENVIRONMENT
    },
    'id'
  );
  await supabase
    .from('evs_bookings')
    .update({
      stripe_payment_intent_id: paymentIntent.id,
      metadata: {
        slot: selectedSlot,
        payment_id: payment.id,
        stripe_payment_intent_id: paymentIntent.id,
        billing_kind: 'booking_payment_intent',
        booking_hold_id: hold.id,
        resource_key: EVS_RESOURCE_KEY,
        quote_hash: quote.quoteHash
      }
    })
    .eq('id', booking.id);
  await supabase
    .from('evs_orders')
    .update({
      metadata: {
        accountChoice,
        selectedSlot,
        stripe_payment_intent_id: paymentIntent.id,
        payment_id: payment.id,
        booking_hold_id: hold.id,
        booking_amount_due_today_cents: quote.amountDueTodayCents,
        subscription_amount_due_today_cents: 0,
        checkout_fingerprint: checkoutFingerprint,
        guest_checkout: customer.isGuest,
        quote_hash: quote.quoteHash,
        tax_status: quote.taxStatus
      }
    })
    .eq('id', order.id);
  return jsonResponse({
    status: 'payment_intent_created',
    clientSecret: paymentIntent.client_secret,
    paymentIntentId: paymentIntent.id,
    amountDueTodayCents: quote.amountDueTodayCents,
    bookingAmountDueTodayCents: quote.amountDueTodayCents,
    subscriptionAmountDueTodayCents: 0,
    currency: quote.currency,
    pricingVersion: quote.catalogVersion,
    quoteHash: quote.quoteHash,
    projectId: project.id,
    projectNumber: project.project_number,
    bookingId: booking.id,
    bookingNumber: booking.booking_number,
    orderId: order.id,
    orderNumber: order.order_number,
    paymentId: payment.id,
    bookingHoldId: hold.id,
    bookingHoldExpiresAt: hold.expires_at,
    guestPortalUrl,
    guestToken: guestToken || undefined,
    serverQuote: quoteAuditPayload(quote)
  });
}
async function checkoutStatus(
  supabase: SupabaseClient,
  request: Request,
  payload: Record<string, any>
) {
  const paymentIntentId = assertString(payload.paymentIntentId, 'Payment intent ID');
  const { data: payment, error: paymentError } = await supabase
    .from('evs_payments')
    .select('*')
    .eq('provider_payment_intent_id', paymentIntentId)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  if (paymentError) throw new Error(`Payment status lookup failed: ${paymentError.message}`);
  if (!payment) return jsonResponse({ status: 'not_found' }, 404);
  const { data: order } = await supabase
    .from('evs_orders')
    .select('*')
    .eq('id', payment.order_id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .single();
  const { data: project } = await supabase
    .from('evs_projects')
    .select('*')
    .eq('id', payment.project_id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .single();
  const { data: booking } = await supabase
    .from('evs_bookings')
    .select('*')
    .eq('id', order.booking_id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .single();
  const { data: receipt } = await supabase
    .from('evs_receipts')
    .select('id, receipt_number, amount_cents')
    .eq('payment_id', payment.id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  let authorized = false;
  let guestPortalUrl = '';
  if (payload.guestToken) {
    const tokenHash = await sha256Hex(String(payload.guestToken));
    const { data: guestLink } = await supabase
      .from('evs_guest_access_links')
      .select('status, project_id, expires_at')
      .eq('token_hash', tokenHash)
      .eq('project_id', payment.project_id)
      .eq('data_environment', EVS_DATA_ENVIRONMENT)
      .maybeSingle();
    authorized = Boolean(
      guestLink &&
        guestLink.status === 'active' &&
        new Date(guestLink.expires_at).getTime() >= Date.now()
    );
    if (guestLink?.status === 'active')
      guestPortalUrl = `/pages/guest.html?mode=production&token=${payload.guestToken}`;
  } else {
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (token) {
      const { data: authData } = await supabase.auth.getUser(token);
      if (authData?.user?.id) {
        const appUser = await maybeSingle(
          supabase,
          'users',
          'id',
          'auth_user_id',
          authData.user.id
        );
        const { data: customer } = appUser
          ? await supabase
              .from('customers')
              .select('id')
              .eq('user_id', appUser.id)
              .eq('data_environment', EVS_DATA_ENVIRONMENT)
              .maybeSingle()
          : ({ data: null } as any);
        authorized = customer?.id === payment.customer_id;
      }
    }
  }
  if (!authorized)
    return jsonResponse(
      { publicMessage: 'Checkout status is not available for this customer.' },
      403
    );
  return jsonResponse({
    status: payment.status,
    payment: { id: payment.id, status: payment.status, amountCents: payment.amount_cents },
    order: { id: order.id, status: order.status, orderNumber: order.order_number },
    booking: {
      id: booking.id,
      status: booking.status,
      paymentStatus: booking.payment_status,
      selectedService: booking.selected_service_label,
      appointmentStart: booking.appointment_start
    },
    project: {
      id: project.id,
      status: project.status,
      paymentStatus: project.payment_status,
      projectNumber: project.project_number
    },
    receipt: receipt
      ? { id: receipt.id, receiptNumber: receipt.receipt_number, amountCents: receipt.amount_cents }
      : null,
    guestPortalUrl
  });
}
async function portalMe(supabase: SupabaseClient, request: Request) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return jsonResponse({ publicMessage: 'Login is required.' }, 401);
  const { data: authData } = await supabase.auth.getUser(token);
  if (!authData?.user?.id) return jsonResponse({ publicMessage: 'Login is required.' }, 401);
  const appUser = await maybeSingle(
    supabase,
    'users',
    'id, email, display_name, username',
    'auth_user_id',
    authData.user.id
  );
  if (!appUser) return jsonResponse({ publicMessage: 'Portal profile is not ready yet.' }, 404);
  const { data: customer, error: customerError } = await supabase
    .from('customers')
    .select('*')
    .eq('user_id', appUser.id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (customerError) throw new Error(`Portal customer lookup failed: ${customerError.message}`);
  if (!customer) return jsonResponse({ publicMessage: 'No customer portal profile found.' }, 404);
  const [projects, bookings, receipts, discounts, memberships, messages, files] = await Promise.all(
    [
      supabase
        .from('evs_projects')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false }),
      supabase
        .from('evs_bookings')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false }),
      supabase
        .from('evs_receipts')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false }),
      supabase
        .from('evs_promotion_claims')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('claimed_at', { ascending: false }),
      supabase
        .from('evs_memberships')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false }),
      supabase
        .from('evs_messages')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('customer_safe', true)
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false }),
      supabase
        .from('evs_files')
        .select('*')
        .eq('customer_id', customer.id)
        .eq('publication_status', 'published')
        .neq('category', 'internal_master')
        .eq('data_environment', EVS_DATA_ENVIRONMENT)
        .order('created_at', { ascending: false })
    ]
  );
  return jsonResponse({
    user: { email: appUser.email, displayName: appUser.display_name, username: appUser.username },
    customer: {
      id: customer.id,
      displayName:
        [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
        appUser.display_name ||
        appUser.email,
      internalCustomerNumber: customer.internal_customer_number,
      portalExpiresAt: customer.portal_expires_at,
      marketingOptIn: customer.marketing_opt_in
    },
    dashboard: {
      activeProject: projects.data?.[0]
        ? { id: projects.data[0].project_number, status: projects.data[0].status }
        : null,
      actionRequired:
        bookings.data?.some((booking: any) =>
          ['pending_payment', 'failed'].includes(booking.status)
        ) || false,
      recentFiles: files.data || []
    },
    projects: (projects.data || []).map((project: any) => ({
      id: project.project_number,
      uuid: project.id,
      brandContext: 'Eye Vision Studioz',
      status: project.status,
      paymentStatus: project.payment_status
    })),
    bookings: (bookings.data || []).map((booking: any) => ({
      id: booking.id,
      selectedService: booking.selected_service_label,
      approvalStatus: booking.status,
      paymentStatus: booking.payment_status,
      finalBalanceStatus: booking.final_balance_status,
      appointmentStart: booking.appointment_start
    })),
    receipts: (receipts.data || []).map((receipt: any) => ({
      id: receipt.id,
      receiptNumber: receipt.receipt_number,
      amount: receipt.amount_cents / 100,
      projectId: receipt.project_id
    })),
    discounts: (discounts.data || []).map((claim: any) => ({
      id: claim.id,
      promotionId: claim.discount_id,
      status: claim.status,
      redemptionStatus: claim.status
    })),
    memberships: (memberships.data || []).map((membership: any) => ({
      id: membership.id,
      tier: membership.tier_key,
      status: membership.status,
      monthlyAmount: membership.monthly_amount_cents / 100,
      discountPercent: membership.discount_percent,
      renewalDate: membership.current_period_end,
      currentPeriodStart: membership.current_period_start,
      currentPeriodEnd: membership.current_period_end,
      cancelAtPeriodEnd: Boolean(membership.cancel_at_period_end),
      cancelAt: membership.cancel_at,
      canceledAt: membership.canceled_at,
      stripeBillingManaged: Boolean(membership.stripe_subscription_id),
      actionRequired: ['past_due', 'pending'].includes(membership.status),
      manageAction: membership.stripe_subscription_id ? 'manage_membership' : null
    })),
    messages: (messages.data || []).map((message: any) => ({
      id: message.id,
      body: message.body,
      createdAt: message.created_at
    })),
    files: (files.data || []).map((file: any) => ({
      id: file.id,
      originalFilename: file.original_filename,
      kind: file.category,
      publicationStatus: file.publication_status
    }))
  });
}
async function guestStatus(supabase: SupabaseClient, payload: Record<string, any>) {
  const token = assertString(payload.token, 'Guest token');
  const tokenHash = await sha256Hex(token);
  const { data: link, error: linkError } = await supabase
    .from('evs_guest_access_links')
    .select('*')
    .eq('token_hash', tokenHash)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .maybeSingle();
  if (linkError) throw new Error(`Guest lookup failed: ${linkError.message}`);
  if (!link || link.status !== 'active' || new Date(link.expires_at).getTime() < Date.now())
    return jsonResponse({ publicMessage: 'Guest token expired or invalid.' }, 404);
  await supabase
    .from('evs_guest_access_links')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', link.id);
  const [project, bookings, receipts, files] = await Promise.all([
    supabase
      .from('evs_projects')
      .select('*')
      .eq('id', link.project_id)
      .eq('data_environment', EVS_DATA_ENVIRONMENT)
      .single(),
    supabase
      .from('evs_bookings')
      .select('*')
      .eq('project_id', link.project_id)
      .eq('data_environment', EVS_DATA_ENVIRONMENT)
      .order('created_at', { ascending: false }),
    supabase
      .from('evs_receipts')
      .select('*')
      .eq('project_id', link.project_id)
      .eq('data_environment', EVS_DATA_ENVIRONMENT)
      .order('created_at', { ascending: false }),
    supabase
      .from('evs_files')
      .select('*')
      .eq('project_id', link.project_id)
      .eq('publication_status', 'published')
      .neq('category', 'internal_master')
      .eq('data_environment', EVS_DATA_ENVIRONMENT)
      .order('created_at', { ascending: false })
  ]);
  return jsonResponse({
    expiresAt: link.expires_at,
    project: {
      id: project.data.project_number,
      uuid: project.data.id,
      brandContext: 'Eye Vision Studioz',
      status: project.data.status,
      paymentStatus: project.data.payment_status
    },
    customer: { id: link.customer_id, email: '' },
    bookings: bookings.data || [],
    receipts: (receipts.data || []).map((receipt: any) => ({
      receiptNumber: receipt.receipt_number,
      amount: receipt.amount_cents / 100
    })),
    files: files.data || []
  });
}
async function createMembershipPortalSession(
  supabase: SupabaseClient,
  stripe: Stripe,
  request: Request,
  payload: Record<string, any>
) {
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return jsonResponse({ publicMessage: 'Login is required.' }, 401);
  const { data: authData } = await supabase.auth.getUser(token);
  if (!authData?.user?.id) return jsonResponse({ publicMessage: 'Login is required.' }, 401);
  const appUser = await maybeSingle(supabase, 'users', 'id', 'auth_user_id', authData.user.id);
  if (!appUser) return jsonResponse({ publicMessage: 'Portal profile is not ready yet.' }, 404);
  const { data: customer, error: customerError } = await supabase
    .from('customers')
    .select('id, stripe_customer_id')
    .eq('user_id', appUser.id)
    .eq('data_environment', EVS_DATA_ENVIRONMENT)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (customerError) throw new Error(`Customer lookup failed: ${customerError.message}`);
  if (!customer?.stripe_customer_id)
    return jsonResponse({ publicMessage: 'No Stripe membership customer is available yet.' }, 404);
  const returnUrl = String(payload.returnUrl || 'https://underdaumbrella.com/pages/portal.html');
  const session = await stripe.billingPortal.sessions.create({
    customer: customer.stripe_customer_id,
    return_url: returnUrl
  });
  return jsonResponse({ status: 'membership_portal_created', url: session.url });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
  const missing = missingSecrets();
  if (missing.length) return credentialGate(missing);
  try {
    const payload = await request.json().catch(() => ({}));
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      {
        global: { headers: { 'x-evs-function': CHECKOUT_FUNCTION } },
        auth: { persistSession: false }
      }
    );
    assertStripeSandbox(Deno.env.get('STRIPE_SECRET_KEY'));
    const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, {
      apiVersion: '2024-12-18.acacia'
    });
    if (payload.action === 'checkout_status')
      return await checkoutStatus(supabase, request, payload);
    if (payload.action === 'portal_me') return await portalMe(supabase, request);
    if (payload.action === 'guest_status') return await guestStatus(supabase, payload);
    if (payload.action === 'create_membership_portal_session')
      return await createMembershipPortalSession(supabase, stripe, request, payload);
    return await createCheckoutIntent(request, supabase, stripe, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to create checkout payment.';
    return jsonResponse(
      { publicMessage: message },
      400
    );
  }
});
