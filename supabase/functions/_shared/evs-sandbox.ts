export const OWNER_TEST_EMAIL =
  (Deno.env.get('EVS_EMAIL_TEST_RECIPIENT') || 'evs-sandbox-recipient@example.invalid').toLowerCase();

export function assertStripeSandbox(secret: string | undefined) {
  if (!secret || !secret.startsWith('sk_test_')) {
    throw new Error('Stripe Billing is sandbox-only here. Refusing non-test Stripe secret.');
  }
}
