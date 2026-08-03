export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, stripe-signature',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

export function credentialGate(missing: string[]) {
  return jsonResponse(
    {
      status: 'credential_gate',
      publicMessage: 'Production payment, email, or calendar credentials are not configured yet.',
      missing
    },
    503
  );
}
