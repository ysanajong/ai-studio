CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT,
  bio           TEXT,
  avatar_key    TEXT,
  credits       INTEGER NOT NULL DEFAULT 0,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE models (
  id             TEXT PRIMARY KEY,           -- slug, e.g. "flux-schnell"
  name           TEXT NOT NULL,
  author         TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('image','video')),
  tasks          TEXT NOT NULL,              -- JSON array: ["txt2img","img2img","txt2vid","img2vid"]
  description    TEXT NOT NULL DEFAULT '',
  license        TEXT NOT NULL DEFAULT '',
  hf_repo        TEXT,
  tags           TEXT NOT NULL DEFAULT '[]', -- JSON array
  endpoint       TEXT NOT NULL,              -- maps to env RUNPOD_ENDPOINT_<ENDPOINT>
  cost           INTEGER NOT NULL,           -- credits per unit (image / clip)
  default_params TEXT NOT NULL DEFAULT '{}', -- JSON
  limits         TEXT NOT NULL DEFAULT '{}', -- JSON: {maxWidth,maxHeight,maxSteps,maxFrames}
  cover_key      TEXT,
  run_count      INTEGER NOT NULL DEFAULT 0,
  enabled        INTEGER NOT NULL DEFAULT 1,
  sort_order     INTEGER NOT NULL DEFAULT 100,
  created_at     INTEGER NOT NULL
);

CREATE TABLE generations (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model_id        TEXT NOT NULL REFERENCES models(id),
  kind            TEXT NOT NULL,
  task            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','canceled')),
  prompt          TEXT NOT NULL,
  negative_prompt TEXT NOT NULL DEFAULT '',
  params          TEXT NOT NULL DEFAULT '{}',
  input_key       TEXT,
  outputs         TEXT NOT NULL DEFAULT '[]', -- JSON array of {key,type,width,height,thumbKey?}
  runpod_job_id   TEXT,
  cost            INTEGER NOT NULL,
  refunded        INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  is_public       INTEGER NOT NULL DEFAULT 0,
  like_count      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  started_at      INTEGER,
  completed_at    INTEGER
);
CREATE INDEX idx_gen_user ON generations(user_id, created_at DESC);
CREATE INDEX idx_gen_feed ON generations(is_public, status, created_at DESC);
CREATE INDEX idx_gen_top ON generations(is_public, status, like_count DESC);
CREATE INDEX idx_gen_active ON generations(status, created_at);

CREATE TABLE likes (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, generation_id)
);

CREATE TABLE credit_ledger (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount     INTEGER NOT NULL,             -- positive = grant, negative = spend
  reason     TEXT NOT NULL,                -- signup | generation | refund | purchase | admin
  ref        TEXT UNIQUE,                  -- idempotency key (stripe session id, generation id...)
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_ledger_user ON credit_ledger(user_id, created_at DESC);
