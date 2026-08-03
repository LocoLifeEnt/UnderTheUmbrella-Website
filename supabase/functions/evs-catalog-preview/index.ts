import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import { corsHeaders, jsonResponse } from '../_shared/http.ts';

const CATALOG_VERSION = 'evs-launch-v1';
const DATA_ENVIRONMENT = 'staging';
const MAX_BODY_BYTES = 32_768;
const MAX_LINE_ITEMS = 64;
const requiredSecrets = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];

type QuoteItem = { key: string; quantity: number };
type JsonRecord = Record<string, unknown>;

function missingSecrets() {
  return requiredSecrets.filter((key) => !Deno.env.get(key));
}

function serviceClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}

function publicError(message: string, status = 400) {
  return jsonResponse({ error: 'EVS catalog request failed', publicMessage: message }, status);
}

async function readPayload(request: Request): Promise<JsonRecord> {
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
    throw new Error('Request body is too large.');
  }
  if (!body) return {};
  const parsed = JSON.parse(body);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object.');
  }
  return parsed as JsonRecord;
}

function requireCatalogVersion(payload: JsonRecord) {
  const requested = String(payload.catalogVersion || CATALOG_VERSION).trim();
  if (requested !== CATALOG_VERSION) {
    throw new Error('Only the evs-launch-v1 staging catalog is available.');
  }
  return requested;
}

function integer(value: unknown, label: string, minimum: number, maximum: number) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${label} must be a whole number from ${minimum} through ${maximum}.`);
  }
  return number;
}

function quoteItems(value: unknown, label: string): QuoteItem[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_LINE_ITEMS) {
    throw new Error(`${label} must be an array with no more than ${MAX_LINE_ITEMS} items.`);
  }
  const seen = new Set<string>();
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new Error(`${label}[${index}] must be an object.`);
    }
    const record = candidate as JsonRecord;
    const key = String(record.key || '').trim();
    if (!/^[a-z0-9][a-z0-9-]{1,159}$/.test(key)) {
      throw new Error(`${label}[${index}].key is invalid.`);
    }
    if (seen.has(key)) throw new Error(`${label} contains a duplicate key.`);
    seen.add(key);
    return {
      key,
      quantity: integer(record.quantity, `${label}[${index}].quantity`, 1, 100)
    };
  });
}

async function catalogResponse() {
  const supabase = serviceClient();
  const versionResult = await supabase
    .from('evs_catalog_versions')
    .select(
      'version_key,data_environment,lifecycle_status,publication_status,source_file_name,source_sha256,source_metadata,offer_count,add_on_count,print_product_count,business_rule_count'
    )
    .eq('version_key', CATALOG_VERSION)
    .eq('data_environment', DATA_ENVIRONMENT)
    .eq('lifecycle_status', 'staging_active')
    .maybeSingle();

  if (versionResult.error) throw versionResult.error;
  const version = versionResult.data;
  if (!version) throw new Error('The active EVS staging catalog was not found.');

  const [offersResult, addOnsResult, printsResult, rulesResult] = await Promise.all([
    supabase
      .from('evs_catalog_offers')
      .select(
        'offer_key,brand,department,category,service_name,offer_name,pricing_mode,base_price_cents,retainer_bps,duration_unit,included_deliverables,non_member_revisions,member_revisions,turnaround,tax_group,retainer_rule,quote_trigger,notes,workbook_status,min_quantity,manual_approval,checkout_eligible'
      )
      .eq('catalog_version', CATALOG_VERSION)
      .eq('data_environment', DATA_ENVIRONMENT)
      .order('department')
      .order('category')
      .order('service_name')
      .order('offer_name'),
    supabase
      .from('evs_catalog_add_ons')
      .select(
        'add_on_key,department,eligibility,display_name,pricing_mode,price_cents,rate_bps,rule_text,tax_group,workbook_status,manual_approval,checkout_eligible,membership_discount_eligible'
      )
      .eq('catalog_version', CATALOG_VERSION)
      .eq('data_environment', DATA_ENVIRONMENT)
      .order('department')
      .order('eligibility')
      .order('display_name'),
    supabase
      .from('evs_catalog_print_products')
      .select(
        'product_key,product_type,size_or_package,pricing_mode,customer_price_cents,checkout_mode,tax_group,production_note,manual_approval,checkout_eligible,membership_discount_eligible'
      )
      .eq('catalog_version', CATALOG_VERSION)
      .eq('data_environment', DATA_ENVIRONMENT)
      .order('product_type')
      .order('size_or_package'),
    supabase
      .from('evs_catalog_business_rules')
      .select('rule_key,rule_name,required_behavior,workbook_status')
      .eq('catalog_version', CATALOG_VERSION)
      .eq('data_environment', DATA_ENVIRONMENT)
      .order('rule_key')
  ]);

  const failed = [offersResult, addOnsResult, printsResult, rulesResult].find(
    (result) => result.error
  );
  if (failed?.error) throw failed.error;

  const offers = offersResult.data || [];
  const addOns = addOnsResult.data || [];
  const printProducts = printsResult.data || [];
  const businessRules = rulesResult.data || [];
  if (
    offers.length !== version.offer_count ||
    addOns.length !== version.add_on_count ||
    printProducts.length !== version.print_product_count ||
    businessRules.length !== version.business_rule_count
  ) {
    throw new Error('The active EVS staging catalog is incomplete.');
  }

  return jsonResponse({
    catalogVersion: version.version_key,
    dataEnvironment: version.data_environment,
    lifecycleStatus: version.lifecycle_status,
    publicationStatus: version.publication_status,
    source: {
      authority: version.source_metadata?.authority || 'workbook',
      fileName: version.source_file_name,
      sha256: version.source_sha256
    },
    counts: {
      offers: version.offer_count,
      addOns: version.add_on_count,
      printProducts: version.print_product_count,
      businessRules: version.business_rule_count
    },
    offers,
    addOns,
    printProducts,
    businessRules
  });
}

async function quoteResponse(payload: JsonRecord) {
  requireCatalogVersion(payload);
  const offerKey = String(payload.offerKey || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,159}$/.test(offerKey)) {
    throw new Error('A valid EVS offer key is required.');
  }
  const baseQuantity = integer(payload.baseQuantity ?? 1, 'Base quantity', 1, 999);
  const addOns = quoteItems(payload.addOns, 'Add-ons');
  const printItems = quoteItems(payload.printItems, 'Print items');

  const supabase = serviceClient();
  const { data, error } = await supabase.rpc('evs_quote_catalog_v1', {
    p_offer_key: offerKey,
    p_base_quantity: baseQuantity,
    p_add_ons: addOns,
    p_print_items: printItems,
    p_membership_active: false,
    p_tax_cents: null,
    p_tax_source: null,
    p_catalog_version: CATALOG_VERSION,
    p_data_environment: DATA_ENVIRONMENT
  });
  if (error) throw error;
  if (!data || data.catalog_version !== CATALOG_VERSION || data.offer_key !== offerKey) {
    throw new Error('The canonical EVS quote engine returned an invalid result.');
  }
  return jsonResponse({ quote: data });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return publicError('Method not allowed.', 405);
  if (missingSecrets().length) {
    return publicError('The EVS staging catalog service is not configured.', 503);
  }

  try {
    const payload = await readPayload(request);
    requireCatalogVersion(payload);
    const action = String(payload.action || '').trim();
    if (action === 'catalog') return await catalogResponse();
    if (action === 'quote') return await quoteResponse(payload);
    return publicError('Action must be catalog or quote.');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (
      /must|invalid|duplicate|required|only the evs-launch-v1|too large/i.test(message)
    ) {
      return publicError(message, 400);
    }
    console.error('evs-catalog-preview failed', error);
    return publicError('The EVS staging catalog service is temporarily unavailable.', 503);
  }
});
