import Stripe from 'npm:stripe@17.5.0';
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import {
  assertStripeSandbox,
  processPendingCalendarJobs,
  processPendingEmailJobs,
  queueBookingPaymentEmailsAndCalendar,
  queueMembershipLifecycleEmail
} from '../_shared/evs-integrations.ts';
import { corsHeaders, credentialGate, jsonResponse } from '../_shared/http.ts';

const requiredSecrets = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET'
];

type SupabaseClient = ReturnType<typeof createClient>;

function missingSecrets() {
  return requiredSecrets.filter((key) => !Deno.env.get(key));
}
function eventEnvironment() {
  return Deno.env.get('EVS_EVENT_ENVIRONMENT') || 'hermes-sandbox';
}
function receiptNumber() {
  return `RCPT-${new Date().getUTCFullYear()}-${crypto.randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
}
function stripeTimestamp(seconds?: number | null) {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}
function membershipStatus(status: string, allowActivation = false, alreadyActivated = false) {
  if (['active', 'trialing'].includes(status)) return allowActivation || alreadyActivated ? 'active' : 'pending';
  if (['past_due', 'unpaid', 'incomplete', 'incomplete_expired'].includes(status)) return 'past_due';
  if (['canceled'].includes(status)) return 'cancelled';
  return 'pending';
}
async function recordEvent(supabase: SupabaseClient, event: Stripe.Event) {
  const { data, error } = await supabase
    .from('stripe_events')
    .insert({
      stripe_event_id: event.id,
      event_type: event.type,
      livemode: event.livemode,
      payload: event as any
    })
    .select('id, processing_status')
    .single();
  if (
    error &&
    (error.code === '23505' ||
      String(error.message || '')
        .toLowerCase()
        .includes('duplicate'))
  ) {
    // Duplicate delivery. Events that already succeeded (or were deliberately
    // ignored) stay exactly-once, but a previously failed event is reprocessed
    // so Stripe's retry can heal the booking/payment state machine.
    const { data: existing } = await supabase
      .from('stripe_events')
      .select('processing_status')
      .eq('stripe_event_id', event.id)
      .maybeSingle();
    return { duplicate: true, retry: existing?.processing_status === 'failed' };
  }
  if (error) throw error;
  return { duplicate: false, retry: false, row: data };
}
async function markEvent(
  supabase: SupabaseClient,
  eventId: string,
  status: 'processed' | 'ignored' | 'failed',
  errorMessage?: string
) {
  await supabase
    .from('stripe_events')
    .update({
      processing_status: status,
      processed_at: new Date().toISOString(),
      error_message: errorMessage || null
    })
    .eq('stripe_event_id', eventId);
}
async function insertEventAndOutbox(
  supabase: SupabaseClient,
  eventType: string,
  aggregateType: string,
  aggregateId: string | null,
  payload: Record<string, unknown>,
  handlers: string[] = []
) {
  const { data: eventRow, error: eventError } = await supabase
    .from('events')
    .insert({
      event_type: eventType,
      environment: eventEnvironment(),
      source: 'stripe-webhook',
      aggregate_type: aggregateType,
      aggregate_id: aggregateId,
      payload
    })
    .select('id')
    .single();
  if (eventError) throw new Error(`Event insert failed: ${eventError.message}`);
  if (handlers.length) {
    const { error: outboxError } = await supabase.from('event_outbox').insert(
      handlers.map((handlerKey) => ({
        event_id: eventRow.id,
        handler_key: handlerKey,
        status: 'pending'
      }))
    );
    if (outboxError) throw new Error(`Outbox insert failed: ${outboxError.message}`);
  }
  return eventRow.id;
}
async function fetchPaymentByIntent(supabase: SupabaseClient, paymentIntentId: string) {
  const { data: payment, error } = await supabase
    .from('evs_payments')
    .select('*')
    .eq('provider_payment_intent_id', paymentIntentId)
    .maybeSingle();
  if (error) throw new Error(`Payment lookup failed: ${error.message}`);
  if (!payment) throw new Error(`No EVS payment found for Stripe PaymentIntent ${paymentIntentId}.`);
  return payment;
}
async function fetchPaymentByInvoice(supabase: SupabaseClient, invoiceId: string) {
  const { data: payment, error } = await supabase
    .from('evs_payments')
    .select('*')
    .eq('provider_invoice_id', invoiceId)
    .maybeSingle();
  if (error) throw new Error(`Invoice payment lookup failed: ${error.message}`);
  return payment;
}
async function fetchPaymentBundle(supabase: SupabaseClient, payment: any) {
  const { data: order, error: orderError } = await supabase
    .from('evs_orders')
    .select('*')
    .eq('id', payment.order_id)
    .single();
  if (orderError) throw new Error(`Order lookup failed: ${orderError.message}`);
  const { data: booking, error: bookingError } = await supabase
    .from('evs_bookings')
    .select('*')
    .eq('id', order.booking_id)
    .single();
  if (bookingError) throw new Error(`Booking lookup failed: ${bookingError.message}`);
  const { data: project, error: projectError } = await supabase
    .from('evs_projects')
    .select('*')
    .eq('id', payment.project_id)
    .single();
  if (projectError) throw new Error(`Project lookup failed: ${projectError.message}`);
  return { payment, order, booking, project };
}
async function ensureReceipt(supabase: SupabaseClient, bundle: any, paymentRef: Record<string, unknown>) {
  const { data: existing, error: lookupError } = await supabase
    .from('evs_receipts')
    .select('id, receipt_number, amount_cents')
    .eq('payment_id', bundle.payment.id)
    .maybeSingle();
  if (lookupError) throw new Error(`Receipt lookup failed: ${lookupError.message}`);
  if (existing) return existing;
  const { data: receipt, error: insertError } = await supabase
    .from('evs_receipts')
    .insert({
      receipt_number: receiptNumber(),
      order_id: bundle.order.id,
      payment_id: bundle.payment.id,
      customer_id: bundle.payment.customer_id,
      project_id: bundle.payment.project_id,
      amount_cents: bundle.payment.amount_cents,
      currency: bundle.payment.currency,
      receipt_payload: paymentRef,
      metadata: { source: 'stripe-webhook', sandbox: true }
    })
    .select('id, receipt_number, amount_cents')
    .single();
  if (insertError) throw new Error(`Receipt insert failed: ${insertError.message}`);
  return receipt;
}
async function findMembershipBySubscription(supabase: SupabaseClient, subscriptionId: string) {
  const { data, error } = await supabase
    .from('evs_memberships')
    .select('*')
    .eq('stripe_subscription_id', subscriptionId)
    .maybeSingle();
  if (error) throw new Error(`Membership lookup failed: ${error.message}`);
  return data;
}
async function applySubscriptionState(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
  options: { allowActivation?: boolean; invoiceId?: string | null; paymentSucceeded?: boolean } = {}
) {
  const membership = await findMembershipBySubscription(supabase, subscription.id);
  if (!membership) return null;
  const alreadyActivated = Boolean(membership.last_payment_succeeded_at || membership.status === 'active');
  const status = membershipStatus(subscription.status, Boolean(options.allowActivation), alreadyActivated);
  const update: Record<string, unknown> = {
    status,
    stripe_customer_id: typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id,
    stripe_latest_invoice_id: options.invoiceId || (typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id) || membership.stripe_latest_invoice_id,
    current_period_start: stripeTimestamp(subscription.current_period_start),
    current_period_end: stripeTimestamp(subscription.current_period_end),
    cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
    cancel_at: stripeTimestamp(subscription.cancel_at),
    canceled_at: stripeTimestamp(subscription.canceled_at),
    ended_at: stripeTimestamp(subscription.ended_at),
    metadata: {
      ...(membership.metadata || {}),
      stripe_subscription_status: subscription.status,
      updated_by: 'stripe-webhook'
    }
  };
  if (options.paymentSucceeded) update.last_payment_succeeded_at = new Date().toISOString();
  if (subscription.items?.data?.[0]?.price?.id) update.stripe_price_id = subscription.items.data[0].price.id;
  if (typeof subscription.items?.data?.[0]?.price?.product === 'string') update.stripe_product_id = subscription.items.data[0].price.product;
  if (subscription.items?.data?.[0]?.id) update.stripe_subscription_item_id = subscription.items.data[0].id;
  const { error } = await supabase.from('evs_memberships').update(update).eq('id', membership.id);
  if (error) throw new Error(`Membership update failed: ${error.message}`);
  return { ...membership, ...update };
}
async function activateMembershipEntitlement(supabase: SupabaseClient, membership: any) {
  if (!membership) return;
  const { error } = await supabase.from('evs_membership_entitlements').upsert(
    {
      membership_id: membership.id,
      customer_id: membership.customer_id,
      entitlement_key: `membership_${membership.tier_key}_discount`,
      status: membership.status === 'active' ? 'active' : 'suspended',
      metadata: { source: 'stripe.invoice.paid' }
    },
    { onConflict: 'membership_id,entitlement_key' }
  );
  if (error) throw new Error(`Membership entitlement upsert failed: ${error.message}`);
}
async function completePaidBooking(
  supabase: SupabaseClient,
  bundle: any,
  paymentRef: Record<string, unknown>,
  membership: any | null = null
) {
  const now = new Date().toISOString();
  await supabase
    .from('evs_payments')
    .update({
      status: 'succeeded',
      paid_at: now,
      provider_charge_id: (paymentRef.latest_charge as string) || null,
      metadata: {
        ...(bundle.payment.metadata || {}),
        stripe_status: 'succeeded',
        amount_received: paymentRef.amount_received || bundle.payment.amount_cents,
        invoice_id: paymentRef.invoice_id || bundle.payment.provider_invoice_id || null
      }
    })
    .eq('id', bundle.payment.id);
  await supabase
    .from('evs_orders')
    .update({
      status: 'paid',
      metadata: {
        ...(bundle.order.metadata || {}),
        stripe_payment_intent_id: bundle.payment.provider_payment_intent_id,
        stripe_invoice_id: bundle.payment.provider_invoice_id,
        paid_at: now
      }
    })
    .eq('id', bundle.order.id);
  await supabase
    .from('evs_bookings')
    .update({
      status: 'confirmed',
      payment_status: 'paid',
      metadata: {
        ...(bundle.booking.metadata || {}),
        stripe_payment_intent_id: bundle.payment.provider_payment_intent_id,
        stripe_invoice_id: bundle.payment.provider_invoice_id,
        confirmed_by: 'stripe-webhook',
        confirmed_at: now
      }
    })
    .eq('id', bundle.booking.id);
  await supabase
    .from('evs_projects')
    .update({
      status: 'active',
      payment_status: 'paid',
      metadata: {
        ...(bundle.project.metadata || {}),
        stripe_payment_intent_id: bundle.payment.provider_payment_intent_id,
        stripe_invoice_id: bundle.payment.provider_invoice_id,
        paid_at: now
      }
    })
    .eq('id', bundle.project.id);
  await supabase
    .from('evs_booking_holds')
    .update({ status: 'confirmed' })
    .eq('booking_id', bundle.booking.id)
    .in('status', ['active', 'conflict']);
  await supabase
    .from('evs_promotion_claims')
    .update({
      status: 'redeemed',
      redeemed_at: now,
      metadata: { source: 'stripe-webhook', stripe_payment_intent_id: bundle.payment.provider_payment_intent_id }
    })
    .eq('order_id', bundle.order.id)
    .eq('status', 'claimed');
  await supabase
    .from('evs_guest_access_links')
    .update({
      status: 'active',
      metadata: { activated_by: 'stripe-webhook', stripe_payment_intent_id: bundle.payment.provider_payment_intent_id }
    })
    .eq('project_id', bundle.project.id)
    .eq('status', 'pending');
  if (membership) await activateMembershipEntitlement(supabase, membership);
  const receipt = await ensureReceipt(supabase, bundle, paymentRef);
  const eventId = await insertEventAndOutbox(
    supabase,
    membership ? 'evs.subscription.initial_invoice_paid' : 'evs.payment.succeeded',
    'evs_project',
    bundle.project.id,
    {
      payment_id: bundle.payment.id,
      payment_intent_id: bundle.payment.provider_payment_intent_id,
      invoice_id: bundle.payment.provider_invoice_id,
      subscription_id: bundle.payment.provider_subscription_id,
      order_id: bundle.order.id,
      booking_id: bundle.booking.id,
      receipt_id: receipt.id,
      membership_id: membership?.id || null
    },
    [
      'evs.email.booking_confirmation.pending',
      'evs.email.receipt.pending',
      'evs.calendar.create_event.pending'
    ]
  );
  await supabase.from('evs_notifications').upsert(
    [
      {
        customer_id: bundle.payment.customer_id,
        project_id: bundle.project.id,
        event_id: eventId,
        notification_type: 'payment_received',
        channel: 'portal',
        status: 'pending',
        idempotency_key: `portal:${bundle.payment.id}:payment_received`,
        metadata: { receipt_id: receipt.id }
      },
      {
        customer_id: bundle.payment.customer_id,
        project_id: bundle.project.id,
        event_id: eventId,
        notification_type: 'booking_confirmation_email_pending',
        channel: 'email',
        status: 'pending',
        idempotency_key: `email:${bundle.payment.id}:booking_confirmation`,
        metadata: { integration_status: 'queued' }
      }
    ],
    { onConflict: 'idempotency_key' }
  );
  const { data: existingMessage } = await supabase
    .from('evs_messages')
    .select('id')
    .eq('project_id', bundle.project.id)
    .eq('subject', 'Payment received')
    .maybeSingle();
  if (!existingMessage) {
    await supabase.from('evs_messages').insert({
      project_id: bundle.project.id,
      customer_id: bundle.payment.customer_id,
      sender_type: 'system',
      customer_safe: true,
      subject: 'Payment received',
      body: 'Payment received and booking is confirmed. Sandbox email receipt and Google Calendar confirmation are queued/processed idempotently.',
      status: 'visible'
    });
  }
  const { data: existingSnapshot } = await supabase
    .from('evs_snapshots')
    .select('id')
    .eq('project_id', bundle.project.id)
    .eq('snapshot_type', 'payment_confirmation')
    .maybeSingle();
  if (!existingSnapshot) {
    await supabase.from('evs_snapshots').insert({
      project_id: bundle.project.id,
      customer_id: bundle.payment.customer_id,
      snapshot_type: 'payment_confirmation',
      customer_safe: true,
      payload: {
        payment_status: 'paid',
        booking_status: 'confirmed',
        receipt_number: receipt.receipt_number,
        membership_status: membership?.status || null
      }
    });
  }
  await queueBookingPaymentEmailsAndCalendar(supabase, bundle, receipt, {
    membershipId: membership?.id || null,
    membershipTier: membership?.tier_key || null
  });
  return { receipt, eventId };
}
async function failPaymentIntent(supabase: SupabaseClient, intent: Stripe.PaymentIntent) {
  const payment = await fetchPaymentByIntent(supabase, intent.id);
  const bundle = await fetchPaymentBundle(supabase, payment);
  await supabase
    .from('evs_payments')
    .update({
      status: 'failed',
      metadata: {
        ...(bundle.payment.metadata || {}),
        stripe_status: intent.status,
        last_payment_error: intent.last_payment_error
      }
    })
    .eq('id', bundle.payment.id);
  await supabase
    .from('evs_orders')
    .update({
      status: 'failed',
      metadata: {
        ...(bundle.order.metadata || {}),
        stripe_payment_intent_id: intent.id,
        failed_by: 'stripe-webhook'
      }
    })
    .eq('id', bundle.order.id);
  await supabase
    .from('evs_bookings')
    .update({
      status: 'pending_payment',
      payment_status: 'failed',
      metadata: {
        ...(bundle.booking.metadata || {}),
        stripe_payment_intent_id: intent.id,
        payment_failed_at: new Date().toISOString()
      }
    })
    .eq('id', bundle.booking.id);
  await supabase
    .from('evs_projects')
    .update({
      status: 'pending_payment',
      payment_status: 'failed',
      metadata: {
        ...(bundle.project.metadata || {}),
        stripe_payment_intent_id: intent.id,
        payment_failed_at: new Date().toISOString()
      }
    })
    .eq('id', bundle.project.id);
  await supabase
    .from('evs_booking_holds')
    .update({ status: 'released' })
    .eq('booking_id', bundle.booking.id)
    .eq('status', 'active');
  await insertEventAndOutbox(
    supabase,
    'evs.payment.failed',
    'evs_project',
    bundle.project.id,
    {
      payment_intent_id: intent.id,
      payment_id: bundle.payment.id,
      order_id: bundle.order.id,
      booking_id: bundle.booking.id
    },
    []
  );
  const { data: existingMessage } = await supabase
    .from('evs_messages')
    .select('id')
    .eq('project_id', bundle.project.id)
    .eq('subject', 'Payment failed')
    .maybeSingle();
  if (!existingMessage) {
    await supabase.from('evs_messages').insert({
      project_id: bundle.project.id,
      customer_id: bundle.payment.customer_id,
      sender_type: 'system',
      customer_safe: true,
      subject: 'Payment failed',
      body: 'Payment failed. Booking remains pending and no receipt, discount, membership benefit, email, or calendar action was activated.',
      status: 'visible'
    });
  }
  return 'processed';
}
async function processSucceededPaymentIntent(supabase: SupabaseClient, intent: Stripe.PaymentIntent) {
  const payment = await fetchPaymentByIntent(supabase, intent.id);
  if (payment.metadata?.billing_kind === 'subscription_initial_invoice') {
    // Subscription benefits and booking confirmation activate only from invoice.paid.
    return 'processed';
  }
  const bundle = await fetchPaymentBundle(supabase, payment);
  await completePaidBooking(supabase, bundle, {
    stripe_payment_intent_id: intent.id,
    amount_received: intent.amount_received,
    status: intent.status,
    latest_charge: typeof intent.latest_charge === 'string' ? intent.latest_charge : null,
    livemode: intent.livemode
  });
  return 'processed';
}
async function processPaidInvoice(supabase: SupabaseClient, stripe: Stripe, invoice: Stripe.Invoice) {
  const subscriptionId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
  if (!subscriptionId) return 'ignored';
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['items.data.price'] });
  const membership = await applySubscriptionState(supabase, subscription, {
    allowActivation: true,
    invoiceId: invoice.id,
    paymentSucceeded: true
  });
  if (membership) await activateMembershipEntitlement(supabase, membership);
  const payment = await fetchPaymentByInvoice(supabase, invoice.id);
  if (payment) {
    const bundle = await fetchPaymentBundle(supabase, payment);
    await completePaidBooking(
      supabase,
      bundle,
      {
        stripe_invoice_id: invoice.id,
        stripe_subscription_id: subscriptionId,
        stripe_payment_intent_id:
          typeof invoice.payment_intent === 'string'
            ? invoice.payment_intent
            : invoice.payment_intent?.id || payment.provider_payment_intent_id,
        amount_received: invoice.amount_paid,
        status: invoice.status,
        livemode: invoice.livemode
      },
      membership
    );
  } else if (membership) {
    await queueMembershipLifecycleEmail(supabase, membership, 'renewal_succeeded');
  }
  return 'processed';
}
async function processFailedInvoice(supabase: SupabaseClient, stripe: Stripe, invoice: Stripe.Invoice) {
  const subscriptionId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
  let membership: any = null;
  if (subscriptionId) {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['items.data.price'] });
    membership = await applySubscriptionState(supabase, subscription, { invoiceId: invoice.id });
    if (membership) {
      await supabase
        .from('evs_memberships')
        .update({ status: 'past_due', last_payment_failed_at: new Date().toISOString() })
        .eq('id', membership.id);
      membership.status = 'past_due';
      await queueMembershipLifecycleEmail(supabase, membership, 'renewal_failed');
    }
  }
  const payment = await fetchPaymentByInvoice(supabase, invoice.id);
  if (payment) {
    const bundle = await fetchPaymentBundle(supabase, payment);
    await supabase
      .from('evs_payments')
      .update({ status: 'failed', metadata: { ...(bundle.payment.metadata || {}), stripe_invoice_status: invoice.status } })
      .eq('id', bundle.payment.id);
    await supabase.from('evs_orders').update({ status: 'failed' }).eq('id', bundle.order.id);
    await supabase
      .from('evs_bookings')
      .update({ status: 'pending_payment', payment_status: 'failed' })
      .eq('id', bundle.booking.id);
    await supabase
      .from('evs_projects')
      .update({ status: 'pending_payment', payment_status: 'failed' })
      .eq('id', bundle.project.id);
  }
  await insertEventAndOutbox(
    supabase,
    'evs.subscription.invoice_failed',
    'evs_membership',
    membership?.id || null,
    { invoice_id: invoice.id, subscription_id: subscriptionId || null },
    ['evs.email.membership_payment_failed.pending']
  );
  return 'processed';
}
async function processSubscriptionEvent(
  supabase: SupabaseClient,
  subscription: Stripe.Subscription,
  eventType: string
) {
  const membership = await applySubscriptionState(supabase, subscription, {
    allowActivation: false,
    invoiceId: typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id || null
  });
  if (!membership) return 'processed';
  if (eventType === 'customer.subscription.deleted') {
    await supabase
      .from('evs_membership_entitlements')
      .update({ status: 'revoked', ends_at: new Date().toISOString() })
      .eq('membership_id', membership.id)
      .eq('status', 'active');
    membership.status = 'cancelled';
    await queueMembershipLifecycleEmail(supabase, membership, 'subscription_cancelled');
  } else if (subscription.cancel_at_period_end) {
    await queueMembershipLifecycleEmail(supabase, membership, 'cancel_at_period_end');
  }
  await insertEventAndOutbox(
    supabase,
    `stripe.${eventType}`,
    'evs_membership',
    membership.id,
    { subscription_id: subscription.id, status: subscription.status, cancel_at_period_end: subscription.cancel_at_period_end },
    []
  );
  return 'processed';
}
async function cancelPaymentIntent(supabase: SupabaseClient, intent: Stripe.PaymentIntent) {
  const payment = await fetchPaymentByIntent(supabase, intent.id);
  const bundle = await fetchPaymentBundle(supabase, payment);
  const now = new Date().toISOString();
  await supabase
    .from('evs_payments')
    .update({
      status: 'cancelled',
      metadata: {
        ...(bundle.payment.metadata || {}),
        stripe_status: intent.status,
        cancelled_by: 'stripe-webhook',
        cancelled_at: now
      }
    })
    .eq('id', bundle.payment.id);
  await supabase
    .from('evs_orders')
    .update({
      status: 'cancelled',
      metadata: {
        ...(bundle.order.metadata || {}),
        stripe_payment_intent_id: intent.id,
        cancelled_by: 'stripe-webhook',
        cancelled_at: now
      }
    })
    .eq('id', bundle.order.id);
  await supabase
    .from('evs_bookings')
    .update({
      status: 'cancelled',
      payment_status: 'failed',
      metadata: {
        ...(bundle.booking.metadata || {}),
        stripe_payment_intent_id: intent.id,
        payment_cancelled_at: now
      }
    })
    .eq('id', bundle.booking.id);
  await supabase
    .from('evs_projects')
    .update({
      status: 'cancelled',
      payment_status: 'failed',
      metadata: {
        ...(bundle.project.metadata || {}),
        stripe_payment_intent_id: intent.id,
        payment_cancelled_at: now
      }
    })
    .eq('id', bundle.project.id);
  await supabase
    .from('evs_booking_holds')
    .update({ status: 'released' })
    .eq('booking_id', bundle.booking.id)
    .in('status', ['active', 'conflict']);
  await supabase
    .from('evs_guest_access_links')
    .update({ status: 'revoked', revoked_at: now })
    .eq('project_id', bundle.project.id)
    .eq('status', 'pending');
  await insertEventAndOutbox(
    supabase,
    'evs.payment.cancelled',
    'evs_project',
    bundle.project.id,
    {
      payment_intent_id: intent.id,
      payment_id: bundle.payment.id,
      order_id: bundle.order.id,
      booking_id: bundle.booking.id
    },
    []
  );
  return 'processed';
}
async function processRefundedCharge(supabase: SupabaseClient, charge: Stripe.Charge) {
  const paymentIntentId =
    typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  let payment: any = null;
  const { data: byCharge, error: chargeLookupError } = await supabase
    .from('evs_payments')
    .select('*')
    .eq('provider_charge_id', charge.id)
    .maybeSingle();
  if (chargeLookupError) throw new Error(`Refund payment lookup failed: ${chargeLookupError.message}`);
  payment = byCharge;
  if (!payment && paymentIntentId) {
    const { data: byIntent, error: intentLookupError } = await supabase
      .from('evs_payments')
      .select('*')
      .eq('provider_payment_intent_id', paymentIntentId)
      .maybeSingle();
    if (intentLookupError) throw new Error(`Refund payment lookup failed: ${intentLookupError.message}`);
    payment = byIntent;
  }
  if (!payment) {
    await insertEventAndOutbox(
      supabase,
      'stripe.charge.refunded',
      'stripe_event',
      null,
      { charge_id: charge.id, payment_intent_id: paymentIntentId || null, unmatched: true },
      []
    );
    return 'ignored';
  }
  const bundle = await fetchPaymentBundle(supabase, payment);
  const now = new Date().toISOString();
  const amountRefunded = Number(charge.amount_refunded || 0);
  const fullyRefunded = Boolean(charge.refunded) || amountRefunded >= Number(bundle.payment.amount_cents || 0);
  const refundMetadata = {
    stripe_charge_id: charge.id,
    stripe_refund_amount_cents: amountRefunded,
    fully_refunded: fullyRefunded,
    refunded_by: 'stripe-webhook',
    refunded_at: now
  };
  await supabase
    .from('evs_payments')
    .update({
      status: fullyRefunded ? 'refunded' : bundle.payment.status,
      metadata: { ...(bundle.payment.metadata || {}), ...refundMetadata }
    })
    .eq('id', bundle.payment.id);
  await supabase
    .from('evs_orders')
    .update({
      status: fullyRefunded ? 'refunded' : bundle.order.status,
      metadata: { ...(bundle.order.metadata || {}), ...refundMetadata }
    })
    .eq('id', bundle.order.id);
  await supabase
    .from('evs_bookings')
    .update({
      status: fullyRefunded ? 'cancelled' : bundle.booking.status,
      payment_status: fullyRefunded ? 'refunded' : 'partial',
      metadata: { ...(bundle.booking.metadata || {}), ...refundMetadata }
    })
    .eq('id', bundle.booking.id);
  await supabase
    .from('evs_projects')
    .update({
      status: fullyRefunded ? 'cancelled' : bundle.project.status,
      payment_status: fullyRefunded ? 'refunded' : 'partial',
      metadata: { ...(bundle.project.metadata || {}), ...refundMetadata }
    })
    .eq('id', bundle.project.id);
  if (fullyRefunded) {
    await supabase
      .from('evs_booking_holds')
      .update({ status: 'released' })
      .eq('booking_id', bundle.booking.id)
      .in('status', ['active', 'confirmed', 'conflict']);
    await supabase
      .from('evs_guest_access_links')
      .update({ status: 'revoked', revoked_at: now })
      .eq('project_id', bundle.project.id)
      .eq('status', 'active');
  }
  await insertEventAndOutbox(
    supabase,
    fullyRefunded ? 'evs.payment.refunded' : 'evs.payment.partially_refunded',
    'evs_project',
    bundle.project.id,
    {
      charge_id: charge.id,
      payment_intent_id: paymentIntentId || bundle.payment.provider_payment_intent_id,
      payment_id: bundle.payment.id,
      order_id: bundle.order.id,
      booking_id: bundle.booking.id,
      amount_refunded_cents: amountRefunded,
      fully_refunded: fullyRefunded
    },
    []
  );
  const { data: existingMessage } = await supabase
    .from('evs_messages')
    .select('id')
    .eq('project_id', bundle.project.id)
    .eq('subject', 'Payment refunded')
    .maybeSingle();
  if (fullyRefunded && !existingMessage) {
    await supabase.from('evs_messages').insert({
      project_id: bundle.project.id,
      customer_id: bundle.payment.customer_id,
      sender_type: 'system',
      customer_safe: true,
      subject: 'Payment refunded',
      body: 'The sandbox payment was refunded and the booking was cancelled. No further balance is due.',
      status: 'visible'
    });
  }
  return 'processed';
}
async function processDisputeEvent(
  supabase: SupabaseClient,
  dispute: Stripe.Dispute,
  eventType: string
) {
  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
  const paymentIntentId =
    typeof dispute.payment_intent === 'string' ? dispute.payment_intent : dispute.payment_intent?.id;
  let payment: any = null;
  if (chargeId) {
    const { data } = await supabase
      .from('evs_payments')
      .select('*')
      .eq('provider_charge_id', chargeId)
      .maybeSingle();
    payment = data;
  }
  if (!payment && paymentIntentId) {
    const { data } = await supabase
      .from('evs_payments')
      .select('*')
      .eq('provider_payment_intent_id', paymentIntentId)
      .maybeSingle();
    payment = data;
  }
  if (!payment) {
    await insertEventAndOutbox(
      supabase,
      `stripe.${eventType}`,
      'stripe_event',
      null,
      { dispute_id: dispute.id, charge_id: chargeId || null, unmatched: true },
      []
    );
    return 'ignored';
  }
  const bundle = await fetchPaymentBundle(supabase, payment);
  const disputeStatus = eventType === 'charge.dispute.closed' ? String(dispute.status || 'closed') : 'open';
  const lost = eventType === 'charge.dispute.closed' && dispute.status === 'lost';
  await supabase
    .from('evs_payments')
    .update({
      status: lost ? 'disputed' : bundle.payment.status,
      metadata: {
        ...(bundle.payment.metadata || {}),
        stripe_dispute_id: dispute.id,
        stripe_dispute_status: dispute.status,
        dispute_updated_by: 'stripe-webhook',
        dispute_updated_at: new Date().toISOString()
      }
    })
    .eq('id', bundle.payment.id);
  if (lost) {
    await supabase.from('evs_orders').update({ status: 'disputed' }).eq('id', bundle.order.id);
    await supabase
      .from('evs_bookings')
      .update({ payment_status: 'disputed' })
      .eq('id', bundle.booking.id);
    await supabase
      .from('evs_projects')
      .update({ payment_status: 'disputed' })
      .eq('id', bundle.project.id);
  }
  await insertEventAndOutbox(
    supabase,
    `stripe.${eventType}`,
    'evs_project',
    bundle.project.id,
    {
      dispute_id: dispute.id,
      charge_id: chargeId || null,
      payment_id: bundle.payment.id,
      dispute_status: disputeStatus
    },
    []
  );
  return 'processed';
}
async function processEvent(supabase: SupabaseClient, stripe: Stripe, event: Stripe.Event) {
  switch (event.type) {
    case 'payment_intent.succeeded':
      return await processSucceededPaymentIntent(supabase, event.data.object as Stripe.PaymentIntent);
    case 'payment_intent.payment_failed':
      return await failPaymentIntent(supabase, event.data.object as Stripe.PaymentIntent);
    case 'payment_intent.canceled':
      return await cancelPaymentIntent(supabase, event.data.object as Stripe.PaymentIntent);
    case 'invoice.paid':
      return await processPaidInvoice(supabase, stripe, event.data.object as Stripe.Invoice);
    case 'invoice.payment_failed':
      return await processFailedInvoice(supabase, stripe, event.data.object as Stripe.Invoice);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return await processSubscriptionEvent(supabase, event.data.object as Stripe.Subscription, event.type);
    case 'charge.refunded':
      return await processRefundedCharge(supabase, event.data.object as Stripe.Charge);
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
      return await processDisputeEvent(supabase, event.data.object as Stripe.Dispute, event.type);
    default:
      return 'ignored';
  }
}
Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
  const missing = missingSecrets();
  if (missing.length) return credentialGate(missing);
  try {
    assertStripeSandbox(Deno.env.get('STRIPE_SECRET_KEY'));
  } catch (error) {
    return jsonResponse({ error: error.message }, 503);
  }
  const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, {
    apiVersion: '2024-12-18.acacia'
  });
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } }
  );
  const signature = request.headers.get('stripe-signature');
  if (!signature) return jsonResponse({ error: 'Missing Stripe signature' }, 400);
  let event: Stripe.Event;
  try {
    const rawBody = await request.text();
    event = await stripe.webhooks.constructEventAsync(
      rawBody,
      signature,
      Deno.env.get('STRIPE_WEBHOOK_SECRET')!
    );
  } catch (error) {
    return jsonResponse({ error: 'Invalid Stripe webhook signature', detail: error?.message }, 400);
  }
  try {
    if (event.livemode) throw new Error('Live Stripe events are refused by sandbox webhook.');
    const record = await recordEvent(supabase, event);
    if (record.duplicate && !record.retry)
      return jsonResponse({ status: 'duplicate_ignored', eventId: event.id });
    const status = await processEvent(supabase, stripe, event);
    await markEvent(supabase, event.id, status as 'processed' | 'ignored');
    const emailOutbox = await processPendingEmailJobs(supabase, 10).catch((error) => ({ error: error.message }));
    const calendarOutbox = await processPendingCalendarJobs(supabase, 10).catch((error) => ({ error: error.message }));
    return jsonResponse({ status, eventId: event.id, eventType: event.type, outbox: { email: emailOutbox, calendar: calendarOutbox } });
  } catch (error) {
  await markEvent(
    supabase,
    event.id,
    'failed',
    error.message || 'Webhook processing failed',
  );

  const emailOutbox = await processPendingEmailJobs(supabase, 10).catch(
    (outboxError) => ({
      error: outboxError.message,
    }),
  );

  const calendarOutbox = await processPendingCalendarJobs(supabase, 10).catch(
    (outboxError) => ({
      error: outboxError.message,
    }),
  );

  return jsonResponse(
    {
      error: 'Webhook processing failed',
      detail: error.message,
      outbox: {
        email: emailOutbox,
        calendar: calendarOutbox,
      },
    },
    500,
  );
}
});
