-- The live (2026-12-20) definitions of every table a lead merge moves rows in, and their indexes,
-- copied read-only from the production schema so the merge tests meet the real unique indexes.
-- Loaded by makeDb({ live: true }) in lead-reason-harness.mjs after the reduced tables are dropped.

CREATE TABLE gm_estimates (
  id                       TEXT PRIMARY KEY,
  client_id                TEXT NOT NULL,
  lead_id                  TEXT NOT NULL,
  job_id                   TEXT,
  number                   TEXT NOT NULL,       -- EST-0001, shared by every revision
  revision                 INTEGER NOT NULL DEFAULT 1,
  status                   TEXT NOT NULL DEFAULT 'draft',  -- draft | sent | viewed | changes_requested | accepted | declined | expired | superseded | void
  mode                     TEXT NOT NULL DEFAULT 'single', -- single | tiered
  job_name                 TEXT NOT NULL,
  customer_name            TEXT,
  customer_email           TEXT,
  customer_phone           TEXT,
  customer_address         TEXT,
  valid_until              TEXT,               -- YYYY-MM-DD
  discount_type            TEXT,               -- amount | pct
  discount_value           REAL,               -- cents when amount, percent when pct
  schedule_json            TEXT NOT NULL DEFAULT '[]',  -- [{label, pct, amount_cents}]
  terms_included           TEXT,
  terms_excluded           TEXT,
  customer_notes           TEXT,               -- printed
  internal_notes           TEXT,               -- never printed
  public_token             TEXT NOT NULL,
  sent_at                  TEXT,
  first_viewed_at          TEXT,
  last_viewed_at           TEXT,
  responded_at             TEXT,
  change_request_text      TEXT,
  decline_reason           TEXT,
  accepted_option_id       TEXT,
  accepted_signer_name     TEXT,
  accepted_signature_kind  TEXT,               -- typed | drawn
  accepted_signature_r2_key TEXT,
  accepted_ip              TEXT,
  accepted_user_agent      TEXT,
  accepted_at              TEXT,
  accepted_by_kind         TEXT,               -- customer | contractor
  accepted_by_actor        TEXT,
  content_hash             TEXT,               -- SHA-256 of the exact snapshot accepted
  snapshot_r2_key          TEXT,
  pdf_r2_key               TEXT,
  created_by               TEXT,
  created_at               TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at               TEXT NOT NULL DEFAULT (datetime('now')),
  void_reason              TEXT,
  voided_by                TEXT,
  voided_at                TEXT
, brand_override_json TEXT DEFAULT NULL, link_disabled_at TEXT, link_enabled_at TEXT, company_presign_json TEXT DEFAULT NULL, extra_rule INTEGER, start_date TEXT, end_date TEXT);
CREATE UNIQUE INDEX idx_gm_estimates_token ON gm_estimates (public_token);
CREATE INDEX idx_gm_estimates_client ON gm_estimates (client_id, created_at);
CREATE INDEX idx_gm_estimates_lead ON gm_estimates (lead_id, created_at);
CREATE TABLE gm_invoices (
  id               TEXT PRIMARY KEY,
  client_id        TEXT NOT NULL,
  job_id           TEXT NOT NULL,
  lead_id          TEXT,
  estimate_id      TEXT,                       -- the accepted estimate the schedule came from
  number           TEXT NOT NULL,              -- INV-0001 per client
  step_label       TEXT,                       -- the payment-schedule step (Deposit, Completion...)
  step_pct         REAL,
  status           TEXT NOT NULL DEFAULT 'draft',  -- draft | sent | void
  issue_date       TEXT,                       -- YYYY-MM-DD
  due_date         TEXT,                       -- YYYY-MM-DD
  amount_cents     INTEGER NOT NULL DEFAULT 0, -- sum of gm_invoice_items
  public_token     TEXT NOT NULL,
  sent_at          TEXT,
  first_viewed_at  TEXT,
  created_by       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  void_reason      TEXT,
  voided_by        TEXT,
  voided_at        TEXT
, late_fee_cents INTEGER NOT NULL DEFAULT 0, late_fee_through TEXT, changed_after_send_at TEXT, brand_override_json TEXT DEFAULT NULL, link_disabled_at TEXT);
CREATE UNIQUE INDEX idx_gm_invoices_token ON gm_invoices (public_token);
CREATE INDEX idx_gm_invoices_client ON gm_invoices (client_id, created_at);
CREATE INDEX idx_gm_invoices_job ON gm_invoices (job_id);
CREATE TABLE gm_contracts (
  id                    TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL,
  job_id                TEXT NOT NULL,
  lead_id               TEXT,
  estimate_ids_json     TEXT,                -- accepted estimate ids the contract incorporates
  number                TEXT NOT NULL,       -- CON-0001 per client
  revision              INTEGER NOT NULL DEFAULT 1,
  status                TEXT NOT NULL DEFAULT 'draft',
  -- draft | awaiting_company | company_signed | sent | viewed | homeowner_signed | completed |
  -- changes_requested | declined | expired | void | superseded
  library_version       INTEGER NOT NULL DEFAULT 1,
  template_scope        TEXT NOT NULL DEFAULT 'apex',
  selections_json       TEXT,                -- { area_id: option_id }  (option may be a client-private id)
  answers_json          TEXT,                -- builder answers, placeholder -> value
  flags_json            TEXT,                -- { sold_in_home, is_pool, property_type, pool_safety_feature, property_residential_1_4 }
  rules_json            TEXT,                -- computed: which locked blocks apply and why
  contract_amount_cents INTEGER NOT NULL DEFAULT 0,
  contract_date         TEXT,
  offer_expiry_date     TEXT,
  public_token          TEXT NOT NULL,
  disclaimer_line       TEXT,                -- frozen at company signing
  has_custom_clause     INTEGER NOT NULL DEFAULT 0,
  company_signer_name   TEXT, company_signer_phone TEXT,
  company_signed_at     TEXT, company_signature_kind TEXT, company_signature_r2_key TEXT,
  company_signed_ip     TEXT, company_signed_ua TEXT,
  company_signature_voided_at TEXT, company_signature_void_reason TEXT,
  routed_to_name        TEXT, routed_to_phone TEXT, routed_at TEXT, routed_by TEXT,
  sent_at               TEXT, sent_by TEXT, first_viewed_at TEXT, last_viewed_at TEXT,
  homeowner_signer_name TEXT, homeowner_signed_at TEXT, homeowner_signature_kind TEXT, homeowner_signature_r2_key TEXT,
  homeowner_signed_ip   TEXT, homeowner_signed_ua TEXT, homeowner_initials TEXT, marketing_consent INTEGER,
  lien_signed_at        TEXT, lien_signature_kind TEXT, lien_signature_r2_key TEXT,
  pool_ack_at           TEXT, pool_docs_delivery_json TEXT,
  cancellation_deadline TEXT,                -- YYYY-MM-DD, set when the homeowner signs (L5)
  transaction_date      TEXT,
  snapshot_r2_key       TEXT, content_hash TEXT,
  change_request_text   TEXT, decline_reason TEXT,
  created_by            TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  void_reason           TEXT, voided_by TEXT, voided_at TEXT
, signed_render_r2_key TEXT, signed_render_hash TEXT, contract_price_cents INTEGER DEFAULT NULL, brand_override_json TEXT DEFAULT NULL, link_disabled_at TEXT);
CREATE UNIQUE INDEX idx_gm_contracts_token ON gm_contracts (public_token);
CREATE INDEX idx_gm_contracts_job ON gm_contracts (client_id, job_id);
CREATE TABLE gm_change_orders (
  id                    TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL,
  job_id                TEXT NOT NULL,
  lead_id               TEXT,
  contract_id           TEXT,                 -- NULL on an estimate-only job
  number                TEXT NOT NULL,        -- CO-0001 per client
  status                TEXT NOT NULL DEFAULT 'draft',   -- draft | company_signed | sent | viewed | completed | declined | void
  description           TEXT,
  items_json            TEXT,                 -- [{pricing_id,item_name,qty,unit,rate_cents,amount_cents,kind:'add'|'remove',material_cost_cents,labor_cost_cents,other_cost_cents}]
  amount_cents          INTEGER NOT NULL DEFAULT 0,      -- signed: removals are credits
  price_before_cents    INTEGER NOT NULL DEFAULT 0,
  price_after_cents     INTEGER NOT NULL DEFAULT 0,
  schedule_days         INTEGER NOT NULL DEFAULT 0,
  payment_change        TEXT NOT NULL DEFAULT 'adjust_remaining',  -- adjust_remaining | new_step
  payment_note          TEXT,
  public_token          TEXT NOT NULL,
  company_signer_name   TEXT, company_signed_at TEXT, company_signature_kind TEXT, company_signature_r2_key TEXT, company_signed_ip TEXT, company_signed_ua TEXT,
  routed_to_name TEXT, routed_to_phone TEXT, routed_at TEXT,
  sent_at TEXT, first_viewed_at TEXT,
  homeowner_signer_name TEXT, homeowner_signed_at TEXT, homeowner_signature_kind TEXT, homeowner_signature_r2_key TEXT, homeowner_signed_ip TEXT, homeowner_signed_ua TEXT,
  snapshot_r2_key TEXT, content_hash TEXT, applied_at TEXT, applied_json TEXT,
  decline_reason TEXT, void_reason TEXT, voided_by TEXT, voided_at TEXT,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, link_disabled_at TEXT, brand_override_json TEXT DEFAULT NULL);
CREATE UNIQUE INDEX idx_gm_change_orders_token ON gm_change_orders (public_token);
CREATE INDEX idx_gm_change_orders_job ON gm_change_orders (client_id, job_id);
CREATE TABLE gm_job_acks (
  id             TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL,
  job_id         TEXT NOT NULL,
  lead_id        TEXT,
  kind           TEXT NOT NULL,          -- before_photos | completion
  status         TEXT NOT NULL DEFAULT 'sent',   -- sent | viewed | signed | declined | void
  public_token   TEXT NOT NULL,
  payload_json   TEXT,                   -- frozen set: photos [{id,note,created_at}] or punch items [{text,done_at}]
  statement      TEXT,                   -- the sentence the homeowner signs
  snapshot_r2_key TEXT, content_hash TEXT,
  sent_at TEXT, first_viewed_at TEXT,
  signer_name TEXT, signed_at TEXT, signature_kind TEXT, signature_r2_key TEXT, signed_ip TEXT, signed_ua TEXT,
  decline_reason TEXT,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
, void_reason TEXT, link_disabled_at TEXT);
CREATE UNIQUE INDEX idx_gm_job_acks_token ON gm_job_acks (public_token);
CREATE INDEX idx_gm_job_acks_job ON gm_job_acks (client_id, job_id);
CREATE TABLE gm_homeowner_responses (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  job_id      TEXT,
  lead_id     TEXT,
  doc_kind    TEXT NOT NULL,          -- contract | change_order | ack_before_photos | ack_completion
  doc_id      TEXT NOT NULL,
  doc_number  TEXT,
  response    TEXT NOT NULL,          -- changes_requested | declined
  reason      TEXT,
  customer_name TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  seen_at     TEXT,
  seen_by     TEXT
);
CREATE INDEX idx_gm_homeowner_responses_client ON gm_homeowner_responses (client_id, seen_at);
CREATE TABLE gm_partners (
  id                TEXT PRIMARY KEY,
  client_id         TEXT NOT NULL,
  name              TEXT NOT NULL,
  tipo              TEXT,                                -- from gm_config.partner_types_json
  contato           TEXT,
  status            TEXT NOT NULL DEFAULT 'Prospectando', -- Prospectando | Ativo | Inativo
  ultima_interacao  TEXT,                                -- ISO date
  proxima_acao      TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
, referral_slug TEXT, lead_id TEXT DEFAULT NULL, card_token TEXT DEFAULT NULL, seller_name TEXT DEFAULT NULL);
CREATE INDEX idx_gmp_client ON gm_partners (client_id);
CREATE UNIQUE INDEX idx_gmp_slug ON gm_partners (referral_slug);
CREATE UNIQUE INDEX idx_gm_partners_client_lead ON gm_partners (client_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE UNIQUE INDEX idx_gm_partners_card_token ON gm_partners (card_token) WHERE card_token IS NOT NULL;
CREATE TABLE gm_booking_requests (
    id               TEXT PRIMARY KEY,
    token            TEXT NOT NULL UNIQUE,
    client_id        TEXT NOT NULL,
    lead_id          TEXT,
    kind             TEXT NOT NULL DEFAULT 'lead' CHECK (kind IN ('lead','general')),
    status           TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','booked','cancelled','expired')),
    answers_json     TEXT,
    slot_date        TEXT,
    slot_time        TEXT,
    end_time         TEXT,
    event_id         TEXT,
    customer_name    TEXT,
    customer_phone   TEXT,
    customer_email   TEXT,
    customer_address TEXT,
    customer_city    TEXT,
    created_by       TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at          TEXT,
    booked_at        TEXT,
    cancelled_at     TEXT
, sms_consent_status TEXT CHECK (sms_consent_status IS NULL OR sms_consent_status IN ('agreed', 'declined')), sms_consent_at TEXT);
CREATE UNIQUE INDEX idx_gm_booking_requests_slot
    ON gm_booking_requests (client_id, slot_date, slot_time) WHERE status = 'booked';
CREATE INDEX idx_gm_booking_requests_lead ON gm_booking_requests (client_id, lead_id);
CREATE TABLE gm_events (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  event_type   TEXT NOT NULL,
  title        TEXT NOT NULL,
  event_date   TEXT NOT NULL,
  start_time   TEXT,
  end_time     TEXT,
  all_day      INTEGER NOT NULL DEFAULT 0,
  location     TEXT,
  description  TEXT,
  job_id       TEXT REFERENCES gm_jobs(id),
  lead_id      TEXT REFERENCES gm_leads(id),
  assigned_to  TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by   TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
, title_overridden INTEGER NOT NULL DEFAULT 0, customer_language TEXT DEFAULT NULL);
CREATE INDEX idx_gm_events_client_date ON gm_events (client_id, event_date);
CREATE INDEX idx_gm_events_job ON gm_events (job_id);
CREATE INDEX idx_gm_events_lead ON gm_events (lead_id);
CREATE TABLE gm_jobs (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL,
  obra            TEXT NOT NULL,                         -- CLIENTE / OBRA
  mes_entrega     TEXT,                                  -- cycle month name
  valor           REAL,                                  -- VALOR ($)
  material        REAL,                                  -- MATERIAL ($)
  mao_de_obra     REAL,                                  -- MÃO DE OBRA ($)
  outros          REAL,                                  -- OUTROS ($)
  inicio          TEXT,                                  -- ISO date
  prazo_previsto  TEXT,                                  -- ISO date
  entrega_real    TEXT,                                  -- ISO date
  status          TEXT NOT NULL DEFAULT 'Em andamento',  -- Em andamento | Concluída | Atrasada | Pausada
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
, vendedor TEXT, custo_administrativo REAL, comissao REAL, imposto REAL, lead_id TEXT REFERENCES gm_leads(id), legacy_closed INTEGER NOT NULL DEFAULT 0, job_name TEXT DEFAULT NULL, contract_price_cents INTEGER DEFAULT NULL, final_total_cents INTEGER DEFAULT NULL, addr_street TEXT, addr_city TEXT, addr_state TEXT, addr_zip TEXT, addr_lat REAL, addr_lon REAL, addr_located TEXT, run_by TEXT);
CREATE INDEX idx_gmj_client ON gm_jobs (client_id);
CREATE UNIQUE INDEX idx_gm_jobs_lead_id ON gm_jobs(lead_id) WHERE lead_id IS NOT NULL;
CREATE TABLE gm_lead_contacts (
  id         TEXT PRIMARY KEY,
  lead_id    TEXT NOT NULL REFERENCES gm_leads(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL,                         -- tenant scope, denormalized
  method     TEXT NOT NULL,                         -- WhatsApp | Phone call | Email | In person | Text message
  result     TEXT,                                  -- No response | Answered | ...
  notes      TEXT,
  logged_at  TEXT NOT NULL DEFAULT (datetime('now'))
, logged_by TEXT, objection TEXT);
CREATE INDEX idx_gmlc_lead ON gm_lead_contacts (lead_id, logged_at);
CREATE INDEX idx_gmlc_client ON gm_lead_contacts (client_id);
CREATE INDEX idx_gmlc_client_logged_by ON gm_lead_contacts (client_id, logged_by);
CREATE TABLE gm_lead_events (
  id          TEXT PRIMARY KEY,
  lead_id     TEXT NOT NULL,
  client_id   TEXT NOT NULL,
  action      TEXT NOT NULL,
  field       TEXT,
  old_value   TEXT,
  new_value   TEXT,
  actor       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
, reason TEXT);
CREATE INDEX idx_gm_lead_events_lead ON gm_lead_events (lead_id, created_at);
CREATE INDEX idx_gm_lead_events_client ON gm_lead_events (client_id, created_at);
CREATE TABLE gm_lead_files (
  id           TEXT PRIMARY KEY,
  lead_id      TEXT NOT NULL REFERENCES gm_leads(id) ON DELETE CASCADE,
  client_id    TEXT NOT NULL,
  r2_key       TEXT NOT NULL,
  file_name    TEXT,
  content_type TEXT NOT NULL,
  caption      TEXT,
  uploaded_by  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gm_lead_files_lead ON gm_lead_files (lead_id, created_at);
CREATE INDEX idx_gm_lead_files_client ON gm_lead_files (client_id);
CREATE TABLE gm_send_log (
  id             TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL,
  kind           TEXT NOT NULL,
  project_id     TEXT,
  lead_id        TEXT,
  channel        TEXT NOT NULL,
  actor_user_id  TEXT,
  actor_name     TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gm_send_log_project ON gm_send_log (client_id, kind, project_id, created_at);
CREATE INDEX idx_gm_send_log_lead ON gm_send_log (client_id, kind, lead_id, created_at);
CREATE TABLE gm_job_value_history (
    id          TEXT PRIMARY KEY,
    client_id   TEXT NOT NULL,
    job_id      TEXT,
    lead_id     TEXT,
    entity      TEXT NOT NULL,
    field       TEXT NOT NULL,
    old_value,
    new_value,
    source      TEXT NOT NULL,
    source_ref  TEXT,
    actor       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gm_job_value_history_job ON gm_job_value_history (client_id, job_id, created_at);
CREATE INDEX idx_gm_job_value_history_lead ON gm_job_value_history (client_id, lead_id, created_at);
CREATE TABLE gm_meta_events (
  id                 TEXT PRIMARY KEY,
  leadgen_id         TEXT NOT NULL UNIQUE,
  page_id            TEXT,
  client_id          TEXT,
  form_id            TEXT,
  ad_id              TEXT,
  status             TEXT NOT NULL DEFAULT 'received',
  error              TEXT,
  attempts           INTEGER NOT NULL DEFAULT 0,
  duplicates         INTEGER NOT NULL DEFAULT 0,
  raw_event          TEXT,
  raw_lead           TEXT,
  lead_id            TEXT,
  event_created_time TEXT,
  received_at        TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at         TEXT,
  processed_at       TEXT
);
CREATE INDEX idx_gm_meta_events_status ON gm_meta_events (status, received_at);
CREATE INDEX idx_gm_meta_events_page ON gm_meta_events (page_id, status);
CREATE TABLE gm_thumbtack_events (
  id              TEXT PRIMARY KEY,
  negotiation_id  TEXT NOT NULL UNIQUE,
  business_id     TEXT,
  client_id       TEXT,
  status          TEXT NOT NULL DEFAULT 'received',
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  duplicates      INTEGER NOT NULL DEFAULT 0,
  raw_event       TEXT,
  lead_id         TEXT,
  received_at     TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at      TEXT,
  processed_at    TEXT
);
CREATE INDEX idx_gm_tt_events_status ON gm_thumbtack_events (status, received_at);
CREATE TABLE leads_grid_events (
  id              TEXT PRIMARY KEY,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  who             TEXT NOT NULL,
  role            TEXT NOT NULL,
  login_ref       TEXT,
  client_id       TEXT NOT NULL,
  mode            TEXT NOT NULL,
  action          TEXT NOT NULL,
  column_key      TEXT,
  lead_id         TEXT,
  detail          TEXT,
  row_count_after INTEGER,
  session_ref     TEXT,
  device_id       TEXT,
  previewing      INTEGER NOT NULL DEFAULT 0,
  ip              TEXT,
  country         TEXT,
  region          TEXT,
  city            TEXT,
  asn             TEXT,
  ua              TEXT
);
CREATE INDEX idx_lge_created        ON leads_grid_events (created_at);
CREATE INDEX idx_lge_client_created ON leads_grid_events (client_id, created_at);
CREATE INDEX idx_lge_device_created ON leads_grid_events (device_id, created_at);
CREATE INDEX idx_lge_action_created ON leads_grid_events (action, created_at);
CREATE INDEX idx_lge_who_created    ON leads_grid_events (who, created_at);
CREATE TABLE gm_base_ouro (
  id                   TEXT PRIMARY KEY,
  client_id            TEXT NOT NULL,
  cliente              TEXT NOT NULL,
  telefone             TEXT,
  servico_anterior     TEXT,                             -- SERVIÇO ANTERIOR / ANO (free text)
  status               TEXT NOT NULL DEFAULT 'Não contatado', -- Não contatado | Contatado | Interessado | Reativado | Sem interesse
  data_contato         TEXT,                             -- ISO date
  oferta               TEXT,                             -- OFERTA APRESENTADA
  observacoes          TEXT,
  reactivated_lead_id  TEXT REFERENCES gm_leads(id),
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gmb_client ON gm_base_ouro (client_id);
CREATE TABLE gm_lead_other_log (
  id         TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL,
  lead_id    TEXT,
  field      TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  status     TEXT NOT NULL DEFAULT 'open',
  handled_at TEXT
);
CREATE INDEX idx_gm_other_log_field ON gm_lead_other_log (field, status, created_at);
CREATE TABLE gm_notes (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  parent_type TEXT NOT NULL CHECK (parent_type IN ('lead','job')),
  parent_id   TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gm_notes_parent ON gm_notes (parent_type, parent_id, created_at);
CREATE INDEX idx_gm_notes_client ON gm_notes (client_id);
