export const OWNER_TEST_EMAIL =
  (Deno.env.get('EVS_EMAIL_TEST_RECIPIENT') || 'charlesallenjr82@gmail.com').toLowerCase();

export function assertStripeSandbox(secret: string | undefined) {
  if (!secret || !secret.startsWith('sk_test_')) {
    throw new Error('Stripe Billing is sandbox-only here. Refusing non-test Stripe secret.');
  }
}
