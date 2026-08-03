-- Under Da Umbrella / EVS local prototype schema.
-- Local-only SQLite schema. No real customer data, no real payment records, no Google Calendar event creation.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guest_access_links (
  id TEXT PRIMARY KEY,
  guest_email TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  converted_user_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  portal_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  brand_context TEXT NOT NULL,
  selected_path TEXT NOT NULL,
  status TEXT NOT NULL,
  workspace_path TEXT,
  portal_access_level TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  selected_service TEXT NOT NULL,
  appointment_start TEXT,
  appointment_end TEXT,
  availability_status TEXT,
  approval_status TEXT NOT NULL,
  payment_status TEXT NOT NULL,
  final_balance_status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS booking_holds (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  slot_start TEXT NOT NULL,
  slot_end TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  grace_expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_requests (
  id TEXT PRIMARY KEY,
  booking_id TEXT,
  mode TEXT NOT NULL,
  request_status TEXT NOT NULL,
  public_status TEXT NOT NULL,
  private_details_exposed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  brand TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  rule_key TEXT,
  prototype_price_cents INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS pricing_configuration (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  config_json TEXT NOT NULL,
  prototype_only INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS selections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  selection_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS add_ons (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  add_on_key TEXT NOT NULL,
  label TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_products (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  deposit_rate REAL NOT NULL DEFAULT 0,
  production_period TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_bundle_rules (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  minimum_quantity INTEGER NOT NULL,
  discount_percent REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  cart_type TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  order_type TEXT NOT NULL,
  status TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL,
  tax_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  receipt_number TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  pdf_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS discounts (
  id TEXT PRIMARY KEY,
  promotion_id TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  percent REAL NOT NULL,
  status TEXT NOT NULL,
  exclusions_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS promotion_claims (
  id TEXT PRIMARY KEY,
  promotion_id TEXT NOT NULL,
  customer_id TEXT,
  status TEXT NOT NULL,
  redemption_status TEXT NOT NULL,
  membership_tier TEXT,
  associated_order_id TEXT,
  expires_at TEXT,
  claimed_at TEXT NOT NULL,
  redeemed_at TEXT,
  canceled_at TEXT
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  monthly_amount_cents INTEGER NOT NULL,
  discount_percent REAL NOT NULL,
  status TEXT NOT NULL,
  renewal_date TEXT,
  canceled_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_filename TEXT NOT NULL,
  category TEXT NOT NULL,
  file_kind TEXT NOT NULL,
  dimensions TEXT,
  resolution_metadata TEXT,
  format TEXT,
  color_profile TEXT,
  file_size INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  publication_status TEXT NOT NULL,
  payment_lock_status TEXT NOT NULL,
  download_permissions TEXT NOT NULL,
  upload_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS file_versions (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  stored_filename TEXT NOT NULL,
  checksum TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS derivatives (
  id TEXT PRIMARY KEY,
  source_file_id TEXT NOT NULL,
  preset_key TEXT NOT NULL,
  stored_filename TEXT,
  status TEXT NOT NULL,
  decision TEXT NOT NULL,
  generated_from_master INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS download_requests (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  customer_id TEXT,
  use_case TEXT NOT NULL,
  preset_key TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  event_type TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  snapshot_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  message_body TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  customer_id TEXT,
  project_id TEXT,
  notification_type TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agreements (
  id TEXT PRIMARY KEY,
  brand TEXT NOT NULL,
  version TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  document_id TEXT NOT NULL,
  pdf_path TEXT NOT NULL,
  placeholder_legal_text INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agreement_acceptance (
  id TEXT PRIMARY KEY,
  agreement_id TEXT NOT NULL,
  customer_id TEXT,
  guest_id TEXT,
  order_id TEXT,
  ip_metadata TEXT,
  device_metadata TEXT,
  accepted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_jobs (
  id TEXT PRIMARY KEY,
  email_type TEXT NOT NULL,
  sender_identity TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  marketing INTEGER NOT NULL DEFAULT 0,
  required_service_email INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  outbox_path TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS production_tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_type TEXT NOT NULL,
  status TEXT NOT NULL,
  due_at TEXT,
  checklist_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
