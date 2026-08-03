type SupabaseClient = any;

export const EVS_CALENDAR_ID =
  Deno.env.get('GOOGLE_CALENDAR_ID') ||
  'c_9e75bf3b2069b5cb68bce4be625c4b2b95baef1339a9203afb9651b6154c6c1f@group.calendar.google.com';
export const EVS_TIMEZONE = 'America/Chicago';
export const OWNER_TEST_EMAIL =
  (Deno.env.get('EVS_EMAIL_TEST_RECIPIENT') || 'charlesallenjr82@gmail.com').toLowerCase();

const ALLOWED_SENDERS = new Set([
  'admin@underdaumbrella.com',
  'booking@underdaumbrella.com',
  'evs@underdaumbrella.com',
  'receipts@underdaumbrella.com',
  'support@underdaumbrella.com',
  'legal@underdaumbrella.com'
]);

export function assertStripeSandbox(secret: string | undefined) {
  if (!secret || !secret.startsWith('sk_test_')) {
    throw new Error('Stripe Billing is sandbox-only here. Refusing non-test Stripe secret.');
  }
}

function senderEmail(identity: string) {
  const match = String(identity || '').match(/<([^>]+)>/);
  return (match ? match[1] : identity).trim().toLowerCase();
}
function safeSender(identity: string) {
  const email = senderEmail(identity);
  if (!ALLOWED_SENDERS.has(email)) throw new Error(`Sender identity is not approved: ${email}`);
  return identity.includes('<') ? identity : email;
}
function sanitizeText(value: unknown, fallback = '') {
  return String(value ?? fallback).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
}
function sandboxRecipient(_originalRecipient: string) {
  return OWNER_TEST_EMAIL;
}
function sandboxSubject(subject: string) {
  const clean = sanitizeText(subject, 'EVS update');
  return clean.startsWith('[SANDBOX TEST]') ? clean : `[SANDBOX TEST] ${clean}`;
}
function base64UrlUtf8(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function htmlEscape(value: unknown) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
function dollars(cents: number) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}
function retryAt(attempts: number) {
  return new Date(Date.now() + Math.min(60, 2 ** Math.max(0, attempts)) * 60_000).toISOString();
}
function googleSecretsPresent() {
  return ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].every((key) =>
    Boolean(Deno.env.get(key))
  );
}
async function googleAccessToken() {
  if (!googleSecretsPresent()) throw new Error('Google OAuth secrets are not configured server-side.');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: Deno.env.get('GOOGLE_CLIENT_ID')!,
      client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET')!,
      refresh_token: Deno.env.get('GOOGLE_REFRESH_TOKEN')!,
      grant_type: 'refresh_token'
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(`Google OAuth refresh failed: ${body.error || response.status}`);
  }
  return body.access_token as string;
}

export async function queueEmailJob(
  supabase: SupabaseClient,
  job: {
    jobType: string;
    customerId?: string | null;
    projectId?: string | null;
    bookingId?: string | null;
    orderId?: string | null;
    paymentId?: string | null;
    receiptId?: string | null;
    membershipId?: string | null;
    fromIdentity: string;
    recipientEmail: string;
    subject: string;
    bodyText: string;
    bodyHtml?: string | null;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  }
) {
  const originalRecipient = sanitizeText(job.recipientEmail).toLowerCase();
  const actualRecipient = sandboxRecipient(originalRecipient);
  const { error } = await supabase.from('evs_email_jobs').upsert(
    {
      job_type: job.jobType,
      customer_id: job.customerId || null,
      project_id: job.projectId || null,
      booking_id: job.bookingId || null,
      order_id: job.orderId || null,
      payment_id: job.paymentId || null,
      receipt_id: job.receiptId || null,
      membership_id: job.membershipId || null,
      from_identity: safeSender(job.fromIdentity),
      recipient_email: originalRecipient || actualRecipient,
      actual_recipient_email: actualRecipient,
      subject: sandboxSubject(job.subject),
      body_text: sanitizeText(job.bodyText),
      body_html: job.bodyHtml || null,
      status: 'pending',
      idempotency_key: job.idempotencyKey,
      provider: 'gmail',
      next_retry_at: new Date().toISOString(),
      metadata: {
        ...(job.metadata || {}),
        sandbox: true,
        original_recipient_domain: originalRecipient.split('@')[1] || ''
      }
    },
    { onConflict: 'idempotency_key', ignoreDuplicates: true }
  );
  if (error && !String(error.message || '').toLowerCase().includes('duplicate')) {
    throw new Error(`Email outbox insert failed: ${error.message}`);
  }
}

export async function queueCalendarJob(
  supabase: SupabaseClient,
  job: {
    customerId?: string | null;
    projectId: string;
    bookingId: string;
    orderId?: string | null;
    paymentId?: string | null;
    eventTitle: string;
    eventStart: string;
    eventEnd: string;
    metadata?: Record<string, unknown>;
  }
) {
  const { error } = await supabase.from('evs_calendar_jobs').upsert(
    {
      job_type: 'create_booking_event',
      customer_id: job.customerId || null,
      project_id: job.projectId,
      booking_id: job.bookingId,
      order_id: job.orderId || null,
      payment_id: job.paymentId || null,
      calendar_id: EVS_CALENDAR_ID,
      event_title: job.eventTitle.startsWith('[SANDBOX TEST]')
        ? job.eventTitle
        : `[SANDBOX TEST] ${job.eventTitle}`,
      event_start: job.eventStart,
      event_end: job.eventEnd,
      timezone: EVS_TIMEZONE,
      status: 'pending',
      idempotency_key: `calendar:${job.bookingId}:sandbox_event`,
      next_retry_at: new Date().toISOString(),
      metadata: { ...(job.metadata || {}), sandbox: true }
    },
    { onConflict: 'idempotency_key', ignoreDuplicates: true }
  );
  if (error && !String(error.message || '').toLowerCase().includes('duplicate')) {
    throw new Error(`Calendar outbox insert failed: ${error.message}`);
  }
}

export async function queueBookingPaymentEmailsAndCalendar(
  supabase: SupabaseClient,
  bundle: any,
  receipt: any,
  options: { membershipId?: string | null; membershipTier?: string | null } = {}
) {
  const { data: customer, error: customerError } = await supabase
    .from('customers')
    .select('id, email, first_name, last_name, internal_customer_number')
    .eq('id', bundle.payment.customer_id)
    .single();
  if (customerError) throw new Error(`Customer email lookup failed: ${customerError.message}`);
  const customerEmail = customer.email || OWNER_TEST_EMAIL;
  const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || 'EVS customer';
  const orderNumber = bundle.order.order_number || bundle.order.id;
  const bookingNumber = bundle.booking.booking_number || bundle.booking.id;
  const service = bundle.booking.selected_service_label || bundle.project.selected_service_label || 'EVS booking';
  const appointment = bundle.booking.appointment_start || 'appointment time pending';
  const amountPaid = Number(bundle.payment.amount_cents || 0);
  const remaining = Number(bundle.order.remaining_balance_cents || 0);
  const guestPortalUrl = bundle.project.source === 'guest' ? 'Guest portal link is available from the payment confirmation page.' : 'Customer portal: /pages/portal.html';

  await queueEmailJob(supabase, {
    jobType: 'booking_confirmation',
    customerId: bundle.payment.customer_id,
    projectId: bundle.project.id,
    bookingId: bundle.booking.id,
    orderId: bundle.order.id,
    paymentId: bundle.payment.id,
    receiptId: receipt.id,
    membershipId: options.membershipId || null,
    fromIdentity: 'Eye Vision Studioz <booking@underdaumbrella.com>',
    recipientEmail: customerEmail,
    subject: `EVS booking confirmation ${bookingNumber}`,
    bodyText: [
      `Hi ${customerName},`,
      '',
      `Your sandbox EVS booking is confirmed.`,
      `Booking: ${bookingNumber}`,
      `Service: ${service}`,
      `Appointment: ${appointment} (${EVS_TIMEZONE})`,
      `Amount paid: ${dollars(amountPaid)}`,
      `Remaining balance: ${dollars(remaining)}`,
      guestPortalUrl,
      '',
      'Stripe sandbox only — no live money moved.'
    ].join('\n'),
    idempotencyKey: `email:${bundle.payment.id}:booking_confirmation`,
    metadata: { order_number: orderNumber, receipt_number: receipt.receipt_number }
  });

  await queueEmailJob(supabase, {
    jobType: 'payment_receipt',
    customerId: bundle.payment.customer_id,
    projectId: bundle.project.id,
    bookingId: bundle.booking.id,
    orderId: bundle.order.id,
    paymentId: bundle.payment.id,
    receiptId: receipt.id,
    fromIdentity: 'Under Da Umbrella Receipts <receipts@underdaumbrella.com>',
    recipientEmail: customerEmail,
    subject: `EVS sandbox payment receipt ${receipt.receipt_number}`,
    bodyText: [
      `Receipt: ${receipt.receipt_number}`,
      `Order: ${orderNumber}`,
      `Payment amount: ${dollars(amountPaid)}`,
      'Stripe mode: sandbox/test livemode=false',
      'No real money moved.'
    ].join('\n'),
    idempotencyKey: `email:${bundle.payment.id}:receipt`,
    metadata: { order_number: orderNumber, stripe_sandbox: true }
  });

  if (options.membershipId) {
    await queueEmailJob(supabase, {
      jobType: 'membership_started',
      customerId: bundle.payment.customer_id,
      projectId: bundle.project.id,
      bookingId: bundle.booking.id,
      orderId: bundle.order.id,
      paymentId: bundle.payment.id,
      receiptId: receipt.id,
      membershipId: options.membershipId,
      fromIdentity: 'Eye Vision Studioz <evs@underdaumbrella.com>',
      recipientEmail: customerEmail,
      subject: `EVS membership started ${options.membershipTier || ''}`,
      bodyText: [
        `Your sandbox EVS membership is active.`,
        `Tier: ${options.membershipTier || 'paid membership'}`,
        'Renewal payment events will update the customer portal.',
        'Stripe Billing sandbox only.'
      ].join('\n'),
      idempotencyKey: `email:${options.membershipId}:membership_started`,
      metadata: { membership_tier: options.membershipTier || '' }
    });
  }

  const safeReference = `${bookingNumber} / ${bundle.project.project_number || bundle.project.id}`;
  await queueCalendarJob(supabase, {
    customerId: bundle.payment.customer_id,
    projectId: bundle.project.id,
    bookingId: bundle.booking.id,
    orderId: bundle.order.id,
    paymentId: bundle.payment.id,
    eventTitle: `EVS ${service} — ${safeReference}`,
    eventStart: bundle.booking.appointment_start,
    eventEnd: bundle.booking.appointment_end,
    metadata: {
      safe_booking_reference: safeReference,
      service,
      customer_test_email: OWNER_TEST_EMAIL,
      order_number: orderNumber
    }
  });
}

export async function queueMembershipLifecycleEmail(
  supabase: SupabaseClient,
  membership: any,
  type: 'renewal_succeeded' | 'renewal_failed' | 'subscription_cancelled' | 'cancel_at_period_end'
) {
  const { data: customer, error } = await supabase
    .from('customers')
    .select('email')
    .eq('id', membership.customer_id)
    .single();
  if (error) throw new Error(`Membership customer lookup failed: ${error.message}`);
  const subjects = {
    renewal_succeeded: `EVS membership renewal succeeded ${membership.tier_key}`,
    renewal_failed: `EVS membership renewal payment failed ${membership.tier_key}`,
    subscription_cancelled: `EVS membership cancelled ${membership.tier_key}`,
    cancel_at_period_end: `EVS membership cancellation scheduled ${membership.tier_key}`
  };
  const bodies = {
    renewal_succeeded: 'Your sandbox EVS membership renewal payment succeeded.',
    renewal_failed: 'Your sandbox EVS membership renewal payment failed. Action is required in the portal.',
    subscription_cancelled: 'Your sandbox EVS membership has been cancelled. Project records remain preserved.',
    cancel_at_period_end: 'Your sandbox EVS membership is set to cancel at the end of the current period.'
  };
  await queueEmailJob(supabase, {
    jobType: type,
    customerId: membership.customer_id,
    membershipId: membership.id,
    fromIdentity: 'Eye Vision Studioz <evs@underdaumbrella.com>',
    recipientEmail: customer.email || OWNER_TEST_EMAIL,
    subject: subjects[type],
    bodyText: `${bodies[type]}\nTier: ${membership.tier_key}\nStripe Billing sandbox only.`,
    idempotencyKey: `email:${membership.id}:${type}:${membership.stripe_latest_invoice_id || membership.updated_at || ''}`,
    metadata: { stripe_subscription_id: membership.stripe_subscription_id || '' }
  });
}

export async function processPendingEmailJobs(supabase: SupabaseClient, limit = 10) {
  const { data: jobs, error } = await supabase
    .from('evs_email_jobs')
    .select('*')
    .in('status', ['pending', 'failed'])
    .lte('next_retry_at', new Date().toISOString())
    .lt('attempts', 5)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`Email job lookup failed: ${error.message}`);
  if (!jobs?.length) return { processed: 0, sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  let token = '';
  try {
    token = await googleAccessToken();
  } catch (authError) {
    for (const job of jobs) {
      await supabase
        .from('evs_email_jobs')
        .update({
          status: 'failed',
          attempts: Number(job.attempts || 0) + 1,
          next_retry_at: retryAt(Number(job.attempts || 0)),
          last_error: authError.message
        })
        .eq('id', job.id)
        .neq('status', 'sent');
    }
    return { processed: jobs.length, sent: 0, failed: jobs.length };
  }
  for (const job of jobs) {
    const attempts = Number(job.attempts || 0) + 1;
    try {
      const actualRecipient = sandboxRecipient(job.recipient_email);
      if (!actualRecipient || actualRecipient.endsWith('.invalid')) {
        throw new Error('Sandbox recipient gate refused unsafe recipient.');
      }
      await supabase
        .from('evs_email_jobs')
        .update({ status: 'processing', attempts })
        .eq('id', job.id)
        .in('status', ['pending', 'failed']);
      const subject = sandboxSubject(job.subject);
      const raw = [
        `From: ${safeSender(job.from_identity)}`,
        `To: ${actualRecipient}`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        sanitizeText(job.body_text)
      ].join('\r\n');
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: base64UrlUtf8(raw) })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.id) throw new Error(`Gmail send failed: ${body.error?.message || response.status}`);
      await supabase
        .from('evs_email_jobs')
        .update({
          status: 'sent',
          actual_recipient_email: actualRecipient,
          provider_message_id: body.id,
          sent_at: new Date().toISOString(),
          last_error: null
        })
        .eq('id', job.id);
      sent += 1;
    } catch (sendError) {
      failed += 1;
      await supabase
        .from('evs_email_jobs')
        .update({
          status: 'failed',
          attempts,
          next_retry_at: retryAt(attempts),
          last_error: sendError.message
        })
        .eq('id', job.id)
        .neq('status', 'sent');
    }
  }
  return { processed: jobs.length, sent, failed };
}

function deterministicGoogleEventId(bookingId: string) {
  return `evs${String(bookingId || crypto.randomUUID()).replace(/-/g, '').toLowerCase()}`.slice(0, 64);
}

export async function processPendingCalendarJobs(supabase: SupabaseClient, limit = 10) {
  const { data: jobs, error } = await supabase
    .from('evs_calendar_jobs')
    .select('*')
    .in('status', ['pending', 'failed'])
    .lte('next_retry_at', new Date().toISOString())
    .lt('attempts', 5)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error(`Calendar job lookup failed: ${error.message}`);
  if (!jobs?.length) return { processed: 0, sent: 0, failed: 0 };
  let token = '';
  try {
    token = await googleAccessToken();
  } catch (authError) {
    for (const job of jobs) await markCalendarFailure(supabase, job, authError.message);
    return { processed: jobs.length, sent: 0, failed: jobs.length };
  }
  let sent = 0;
  let failed = 0;
  for (const job of jobs) {
    const eventId = job.google_event_id || deterministicGoogleEventId(job.booking_id);
    try {
      await supabase
        .from('evs_calendar_jobs')
        .update({ status: 'processing', attempts: Number(job.attempts || 0) + 1, google_event_id: eventId })
        .eq('id', job.id)
        .in('status', ['pending', 'failed']);
      const event = {
        id: eventId,
        summary: job.event_title.startsWith('[SANDBOX TEST]') ? job.event_title : `[SANDBOX TEST] ${job.event_title}`,
        description: [
          'SANDBOX TEST EVS booking event.',
          `Safe booking reference: ${sanitizeText(job.metadata?.safe_booking_reference || job.booking_id)}`,
          `Service: ${sanitizeText(job.metadata?.service || 'EVS service')}`,
          `Customer test email: ${OWNER_TEST_EMAIL}`,
          'No private customer data or payment details are stored in this event.'
        ].join('\n'),
        start: { dateTime: job.event_start, timeZone: job.timezone || EVS_TIMEZONE },
        end: { dateTime: job.event_end, timeZone: job.timezone || EVS_TIMEZONE },
        extendedProperties: {
          private: {
            sandbox: 'true',
            evsBookingId: job.booking_id,
            idempotencyKey: job.idempotency_key
          }
        },
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        guestsCanSeeOtherGuests: false
      };
      const response = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(job.calendar_id)}/events?sendUpdates=none`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(event)
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 409) {
        throw new Error(`Google Calendar insert failed: ${body.error?.message || response.status}`);
      }
      await supabase
        .from('evs_calendar_jobs')
        .update({ status: 'sent', google_event_id: eventId, sent_at: new Date().toISOString(), last_error: null })
        .eq('id', job.id);
      await supabase
        .from('evs_bookings')
        .update({ google_calendar_event_id: eventId })
        .eq('id', job.booking_id)
        .is('google_calendar_event_id', null);
      await supabase.from('evs_calendar_requests').insert({
        booking_id: job.booking_id,
        project_id: job.project_id,
        customer_id: job.customer_id,
        request_type: 'create_event',
        status: 'succeeded',
        google_calendar_id: job.calendar_id,
        google_event_id: eventId,
        metadata: { source: 'evs_calendar_jobs', sandbox: true },
        completed_at: new Date().toISOString()
      });
      sent += 1;
    } catch (calendarError) {
      failed += 1;
      await markCalendarFailure(supabase, { ...job, google_event_id: eventId }, calendarError.message);
    }
  }
  return { processed: jobs.length, sent, failed };
}

async function markCalendarFailure(supabase: SupabaseClient, job: any, message: string) {
  const attempts = Number(job.attempts || 0) + 1;
  await supabase
    .from('evs_calendar_jobs')
    .update({ status: 'failed', attempts, next_retry_at: retryAt(attempts), last_error: message })
    .eq('id', job.id)
    .neq('status', 'sent');
  await supabase
    .from('evs_bookings')
    .update({
      status: 'scheduling_attention_required',
      metadata: {
        calendar_failure: message,
        scheduling_attention_required_at: new Date().toISOString(),
        google_event_id_attempted: job.google_event_id || null
      }
    })
    .eq('id', job.booking_id)
    .is('google_calendar_event_id', null);
  await supabase.from('evs_calendar_requests').insert({
    booking_id: job.booking_id,
    project_id: job.project_id,
    customer_id: job.customer_id,
    request_type: 'create_event',
    status: 'requires_attention',
    google_calendar_id: job.calendar_id,
    google_event_id: job.google_event_id || null,
    error_message: message,
    metadata: { source: 'evs_calendar_jobs', sandbox: true },
    completed_at: new Date().toISOString()
  });
  await queueEmailJob(supabase, {
    jobType: 'calendar_attention_admin',
    customerId: job.customer_id,
    projectId: job.project_id,
    bookingId: job.booking_id,
    orderId: job.order_id,
    paymentId: job.payment_id,
    fromIdentity: 'Under Da Umbrella Admin <admin@underdaumbrella.com>',
    recipientEmail: OWNER_TEST_EMAIL,
    subject: `EVS calendar scheduling attention ${job.booking_id}`,
    bodyText: `Payment succeeded, but Google Calendar event creation failed for booking ${job.booking_id}. Error: ${message}`,
    idempotencyKey: `email:${job.booking_id}:calendar_attention`,
    metadata: { calendar_job_id: job.id }
  });
}

export function emailBodyHtmlFromText(text: string) {
  return `<pre>${htmlEscape(text)}</pre>`;
}
