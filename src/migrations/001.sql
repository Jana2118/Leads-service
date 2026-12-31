CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL,
  color TEXT NOT NULL,
  target INTEGER NOT NULL DEFAULT 0,
  pass_salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  last_seen INTEGER NOT NULL
);

CREATE TABLE login_tries (
  email TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  first_at INTEGER NOT NULL
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  name TEXT NOT NULL,
  desc TEXT NOT NULL,
  unit TEXT NOT NULL,
  rate INTEGER NOT NULL,
  gst INTEGER NOT NULL
);

CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  wa TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  lang TEXT NOT NULL DEFAULT '',
  best_time TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  designation TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  pin TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  req TEXT NOT NULL DEFAULT '',
  budget TEXT NOT NULL DEFAULT '',
  timeline TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  campaign TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  temp TEXT NOT NULL DEFAULT 'warm',
  owner TEXT NOT NULL DEFAULT '',
  sales_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  rnr INTEGER NOT NULL DEFAULT 0,
  fu INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  competitor TEXT NOT NULL DEFAULT '',
  next INTEGER,
  hold_till INTEGER,
  added INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  import_id TEXT,
  exp_value INTEGER,
  deal_value INTEGER,
  quoted_at INTEGER,
  won_at INTEGER,
  final_value INTEGER,
  payment TEXT NOT NULL DEFAULT '',
  invoice TEXT NOT NULL DEFAULT ''
);

CREATE TABLE lead_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  by TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT NOT NULL,
  n_from INTEGER,
  n_to INTEGER
);

CREATE TABLE appointments (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  start INTEGER NOT NULL,
  dur INTEGER NOT NULL,
  owner TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  map_link TEXT NOT NULL DEFAULT '',
  meet_link TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  agenda TEXT NOT NULL DEFAULT '',
  carry TEXT NOT NULL DEFAULT '[]',
  rem_cust INTEGER NOT NULL DEFAULT 1,
  rem_staff INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT ''
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  title TEXT NOT NULL,
  lead_id TEXT NOT NULL DEFAULT '',
  to_id TEXT NOT NULL,
  by_id TEXT NOT NULL,
  due INTEGER,
  done INTEGER,
  at INTEGER NOT NULL
);

CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  by_id TEXT NOT NULL,
  rows INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  dup INTEGER NOT NULL,
  junk INTEGER NOT NULL,
  lead_ids TEXT NOT NULL DEFAULT '[]',
  undone INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sheets (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  every INTEGER NOT NULL,
  last INTEGER,
  rows INTEGER NOT NULL DEFAULT 0,
  on_flag INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE wa_messages (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  to_name TEXT NOT NULL,
  to_phone TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  lead_id TEXT,
  send_after INTEGER,
  payload TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE wa_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stage_key TEXT NOT NULL,
  lead_id TEXT NOT NULL,
  history_id INTEGER,
  at INTEGER NOT NULL,
  owner_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE reminders_sent (
  reminder_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  event_at INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (reminder_id, person_id, target_id, event_at)
);

CREATE TABLE deleted (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (kind, id)
);

CREATE TABLE request_ids (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  set_cookie TEXT,
  at INTEGER NOT NULL
);

CREATE TABLE change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  by_id TEXT,
  what TEXT NOT NULL
);

CREATE TABLE undo (
  token TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  lead_rev INTEGER NOT NULL,
  snapshot TEXT NOT NULL
);

CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_leads_phone ON leads(phone);
CREATE INDEX idx_leads_owner ON leads(owner);
CREATE INDEX idx_leads_sales ON leads(sales_id);
CREATE INDEX idx_leads_status ON leads(status);
CREATE INDEX idx_leads_rev ON leads(rev);
CREATE INDEX idx_history_lead ON lead_history(lead_id, at);
CREATE INDEX idx_appts_lead ON appointments(lead_id);
CREATE INDEX idx_appts_owner ON appointments(owner, start);
CREATE INDEX idx_appts_rev ON appointments(rev);
CREATE INDEX idx_tasks_to ON tasks(to_id);
CREATE INDEX idx_tasks_by ON tasks(by_id);
CREATE INDEX idx_tasks_lead ON tasks(lead_id);
CREATE INDEX idx_tasks_rev ON tasks(rev);
CREATE INDEX idx_users_rev ON users(rev);
CREATE INDEX idx_deleted_rev ON deleted(rev);
CREATE INDEX idx_request_at ON request_ids(at);
CREATE INDEX idx_wa_status ON wa_messages(status, send_after);
CREATE INDEX idx_change_at ON change_log(at);
