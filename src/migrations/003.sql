-- Session keys are now stored as hashes; old readable ones are dropped.
DELETE FROM sessions;
ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
DELETE FROM meta WHERE key = 'setup_code';

DROP TABLE request_ids;
CREATE TABLE request_ids (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX idx_request_at ON request_ids(at);

DROP TABLE login_tries;
CREATE TABLE tries (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX idx_tries ON tries(kind, key, at);
CREATE INDEX idx_tries_at ON tries(at);

CREATE TABLE login_codes (
  ticket TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  code TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_codes_user ON login_codes(user_id);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_devices_user ON devices(user_id);

CREATE TABLE reset_links (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_links_user ON reset_links(user_id);

ALTER TABLE wa_messages ADD COLUMN meta_id TEXT;
ALTER TABLE wa_messages ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE wa_messages ADD COLUMN sending INTEGER NOT NULL DEFAULT 0;
-- Messages queued by version 1.0 have no template and must not go out later.
UPDATE wa_messages SET status = 'Not sent' WHERE status = 'Queued';
CREATE INDEX idx_wa_meta ON wa_messages(meta_id);
CREATE INDEX idx_wa_lead ON wa_messages(lead_id);
CREATE INDEX idx_wa_rev ON wa_messages(rev);

ALTER TABLE wa_pending ADD COLUMN change TEXT NOT NULL DEFAULT '{}';
ALTER TABLE wa_pending ADD COLUMN hold_until INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_pending_stage ON wa_pending(stage_key, at);
CREATE INDEX idx_pending_lead ON wa_pending(lead_id);

CREATE TABLE wa_early_reports (
  meta_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX idx_early ON wa_early_reports(meta_id);

CREATE INDEX idx_leads_import ON leads(import_id);
CREATE INDEX idx_leads_next ON leads(status, next);
CREATE INDEX idx_undo_lead ON undo(lead_id);
DELETE FROM wa_pending;
DELETE FROM undo;
