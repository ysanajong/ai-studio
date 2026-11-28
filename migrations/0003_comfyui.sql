-- ComfyUI support: jobs can run on a ComfyUI instance via the pull-based bridge agent (bridge/atelier_bridge.py).

-- Which backend serves a model for platform (paid) jobs: 'runpod' or 'comfyui' (operator's bridge pool).
ALTER TABLE models ADD COLUMN backend TEXT NOT NULL DEFAULT 'runpod';
-- Unlisted models don't appear in the hub (e.g. the custom-workflow pseudo model).
ALTER TABLE models ADD COLUMN listed INTEGER NOT NULL DEFAULT 1;

ALTER TABLE generations ADD COLUMN backend TEXT NOT NULL DEFAULT 'runpod';
-- NULL  = platform pool (operator bridges). <user id> = only that user's own bridges ("My ComfyUI").
ALTER TABLE generations ADD COLUMN bridge_user_id TEXT;
-- Bridge that claimed the job.
ALTER TABLE generations ADD COLUMN bridge_id TEXT;
-- Resolved ComfyUI workflow + input/output info handed to the bridge.
ALTER TABLE generations ADD COLUMN job_payload TEXT;
ALTER TABLE generations ADD COLUMN heartbeat_at INTEGER;
CREATE INDEX idx_gen_bridge_queue ON generations(backend, status, bridge_user_id, created_at);

CREATE TABLE bridges (
  id           TEXT PRIMARY KEY,
  user_id      TEXT REFERENCES users(id) ON DELETE CASCADE, -- NULL = platform pool bridge
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,                        -- sha256 of the token; the token itself is never stored
  info         TEXT,                                         -- JSON reported by the agent (ComfyUI version, GPU)
  last_seen_at INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_bridges_user ON bridges(user_id);

-- Pseudo model for user-supplied ComfyUI workflows. Only runnable on the user's own bridge, always free.
INSERT INTO models (id,name,author,kind,tasks,description,license,hf_repo,tags,endpoint,cost,default_params,limits,sort_order,created_at,backend,listed)
VALUES ('comfyui-custom','Custom ComfyUI workflow','You','image','["custom"]',
 'Run any ComfyUI workflow (API format) on your own machine.','—',NULL,'["comfyui"]','none',0,
 '{"width":1024,"height":1024,"steps":20,"guidance":7,"strength":1}',
 '{"maxWidth":4096,"maxHeight":4096,"maxSteps":150,"maxImages":16,"maxFrames":1025}',999,unixepoch()*1000,'comfyui',0);
