# Atelier — open AI creative studio

A full-stack platform for generating, sharing and remixing AI **images and videos** with open-weight models. You get a model hub, a creation studio, a public explore feed, profiles, likes, a credit system and Stripe payments.

## Architecture

The whole web app is **one Cloudflare Worker**, built with **React Router v8 (framework mode)** and the official **`@cloudflare/vite-plugin`**. This matches Cloudflare's own full-stack starter template. The heavy GPU work runs on **RunPod Serverless**, and/or on **ComfyUI** instances connected through the bridge (see [ComfyUI](#comfyui-run-on-your-own-gpu)).

```
                    ┌──────────────────────── Cloudflare Worker "atelier" ────────────────────────┐
 Browser ──HTTPS──▶ │ workers/app.ts                                                               │
                    │   /api/*, /media/*  ──▶ server/  (Hono: auth, credits, jobs, feed, billing)  │
                    │   everything else   ──▶ app/     (React Router: SSR pages, loaders, actions) │
                    │                          └─ loaders call the Hono API in-process             │
                    │   static assets (JS/CSS) served by Workers Static Assets                     │
                    │   cron (off for now) ──▶ reconcile stuck RunPod jobs                         │
                    │ Bindings: D1 (SQLite) · R2 (media)                                           │
                    └──────────────┬───────────────────────────────────────▲─────────────────────┘
                                   │ POST /run  (+ signed webhook URL)      │ webhook: job done
                                   ▼                                        │
                    ┌──────────────────────────────┐   uploads results   ┌──┴──────────────┐
                    │ gpu-worker (RunPod Serverless)│ ─────────────────▶ │ R2 ai-studio-media│
                    │ Python · diffusers · CUDA     │                    └─────────────────┘
                    └──────────────────────────────┘
```

**Why this stack on Cloudflare:**
- **React Router v8 + `@cloudflare/vite-plugin`.** In `npm run dev`, the server code runs inside **workerd**, Cloudflare's actual runtime, with local D1, R2 and cron emulation. Dev therefore behaves like production.
- **One Worker, one origin, one deploy.** There's no CORS and no second service. The session is an HttpOnly cookie, so pages are **server-rendered per user**.
- **Workers Static Assets.** Cloudflare now recommends this over Pages for new full-stack apps. Static files are served from the edge for free and never touch your Worker's CPU.
- **Loaders call the Hono API in-process.** Each business rule exists once, and there's no extra network hop during SSR.
- **SSR plus OG and Twitter tags.** Shared creation links unfurl with a preview image in Discord, X, Slack and iMessage.
- **Progressive enhancement.** Login, signup, logout, the feed filters and search all work as plain HTML forms and links, even before the JavaScript loads.

| Directory | What it is |
|---|---|
| `app/` | React Router app: `root.tsx`, `routes.ts`, `routes/*` (pages with loaders/actions), `components/`, `lib/` |
| `server/` | Hono JSON API: auth, credits ledger, generations, feed, uploads, Stripe, RunPod client |
| `workers/app.ts` | Worker entry: routes `/api` + `/media` to Hono, everything else to React Router, plus the cron handler |
| `migrations/` | D1 schema + model catalogue seed |
| `gpu-worker/` | RunPod serverless handler (Python, diffusers) + Dockerfile |
| `server/comfy/` | ComfyUI workflow templates + placeholder rendering |
| `public/atelier_bridge.txt` | ComfyUI bridge agent, served as `/atelier_bridge.txt` and saved as `atelier_bridge.py`. It uses `.txt` because the zone WAF blocks `.py` URLs. |

### Models shipped

| id | Model | Tasks | Default cost |
|---|---|---|---|
| `flux-schnell` | FLUX.1 [schnell] | text→image | 2 credits/image |
| `sdxl` | Stable Diffusion XL | text→image, image→image | 1 credit/image |
| `wan-2.1-t2v-1.3b` | Wan 2.1 T2V 1.3B | text→video | 12 credits/clip |
| `ltx-video` | LTX-Video | text→video, image→video | 10 credits/clip |

---

## How a generation flows

1. The user hits **Generate**. The browser sends `POST /api/generations`, with the session cookie and a same-origin check.
2. The API validates and clamps the params against the model's limits, then computes the price. It deducts credits atomically (`UPDATE … WHERE credits >= cost`), inserts a `queued` row and calls RunPod `/run`. The call carries a **signed webhook URL**: an HMAC of the generation id.
3. The RunPod worker loads the model (cached on a network volume) and generates the output. It uploads results straight to R2 under `gen/<id>/` and returns the keys.
4. RunPod POSTs the result to `/api/webhooks/runpod/<id>?sig=…`. The API verifies the signature and accepts only keys under that generation's prefix, then marks the generation `completed`.
5. The studio polls `GET /api/generations/:id` every 3 seconds. If a job is more than 20 seconds old, that poll also asks RunPod directly, as a webhook fallback.
6. A **cron** (`triggers.crons` in `wrangler.jsonc`) reconciles stuck RunPod jobs and times out zombies (15 min for images, 45 min for video). **It's off for now**, because there's no RunPod account yet. Re-enable it with `"crons": ["*/5 * * * *"]` once RunPod is in use. Stale ComfyUI jobs don't need the cron: they're expired, and their credits refunded, whenever their owner creates a job or opens their library.
7. Any failure, cancel or timeout **refunds credits exactly once**, using an idempotent ledger keyed on `refund:<id>`.

Media is served same-origin from `/media/<key>` with HTTP range support, which video seeking needs, plus immutable caching and a locked-down CSP.

---

## Production: ai-atelier.sanajong.net

| Resource | Value |
|---|---|
| Cloudflare account | sanajong holding (`3bc45ac2240cb1e3b7571ddb1dffc6a0`) |
| Worker | `ai-studio`, custom domain `ai-atelier.sanajong.net` (`workers.dev` disabled) |
| D1 | `ai-studio` (`c1817f96-a1ce-4ed5-95e4-3f6b3153c090`), Western Europe; migrations 0001–0003 applied |
| R2 | `ai-studio-media` |
| Deploys | Workers Builds from GitHub `ysanajong/ai-studio`, branch `main` |

Secrets on the Worker: `JWT_SECRET` and `WEBHOOK_SECRET` are required. `RUNPOD_API_KEY` and the Stripe keys are optional; they're needed for cloud GPUs and payments respectively.

New migrations: `npm run db:migrate`. It applies to the remote `ai-studio` database, and wrangler skips migrations already recorded in `d1_migrations`.

---

## Local development (no GPU needed)

```bash
npm install
cp .dev.vars.example .dev.vars        # RUNPOD_API_KEY=mock by default
npm run db:migrate:local
npm run dev                           # http://localhost:5173
```

With `RUNPOD_API_KEY=mock`, the API renders a placeholder image into local R2 and completes the job instantly. You can then exercise the whole product loop (signup, credits, generate, feed, likes, remix, library) without RunPod.

Other useful commands:
- `npm run typecheck`: generates the Worker runtime types and route types, then runs `tsc`.
- `npm run preview`: serves a production build locally in workerd.
- Fire the cron locally: `curl "http://localhost:5173/cdn-cgi/handler/scheduled"`.

---

## Production deployment

### 1. Cloudflare resources

```bash
npx wrangler login
npx wrangler d1 create ai-studio        # copy database_id into wrangler.jsonc
npx wrangler r2 bucket create ai-studio-media
npm run db:migrate                      # applies schema + model catalogue to remote D1
```

### 2. R2 API token for the GPU worker

In the Cloudflare dashboard, go to **R2 → Manage R2 API Tokens → Create**. Choose **Object Read & Write**, scoped to `ai-studio-media`. Note the **Access Key ID**, the **Secret Access Key** and your **Account ID**.

### 3. Build and push the GPU worker image

```bash
cd gpu-worker
docker build --platform linux/amd64 -t <dockerhub-user>/atelier-gpu:1 .
docker push <dockerhub-user>/atelier-gpu:1
```

### 4. RunPod Serverless endpoints

1. **Storage → Network Volume**: create a volume of about 150 GB in one datacenter. Model weights are cached in `/runpod-volume/huggingface`, so cold starts don't re-download them.
2. **Serverless → New Endpoint** ×2, both using the same image:

   | Endpoint | GPU | Env `PRELOAD_MODEL` | Notes |
   |---|---|---|---|
   | `atelier-image` | 24 GB (L4 / A5000 / 4090) | `flux-schnell` | FLUX on 24 GB needs `ENABLE_CPU_OFFLOAD=1`. On 48 GB+ (L40S/A6000), leave it off. |
   | `atelier-video` | 48–80 GB (L40S / A100 / H100) | `ltx-video` | Video is VRAM-hungry |

3. Set these environment variables on both endpoints:

   ```
   R2_ACCOUNT_ID=...
   R2_ACCESS_KEY_ID=...
   R2_SECRET_ACCESS_KEY=...
   R2_BUCKET=ai-studio-media
   HF_TOKEN=...                 # needed for gated repos you accept on huggingface.co
   ```

4. Attach the network volume. Then tune the endpoint: set **Idle timeout** to about 60 s and **Max workers** to suit your budget. Set **Active workers** to 1 if you want zero cold starts.
5. Copy each endpoint's **ID**.

Test a worker from the RunPod console using `gpu-worker/test_input.json`.

### 5. Configure and deploy the Worker

Edit `wrangler.jsonc` → `vars`:

```jsonc
"APP_URL": "https://yourdomain.com",          // your public origin (or https://atelier.<you>.workers.dev)
"RUNPOD_ENDPOINT_IMAGE": "<image endpoint id>",
"RUNPOD_ENDPOINT_VIDEO": "<video endpoint id>"
```

Then set the secrets and deploy:

```bash
npx wrangler secret put JWT_SECRET          # openssl rand -hex 32
npx wrangler secret put WEBHOOK_SECRET      # openssl rand -hex 32
npx wrangler secret put RUNPOD_API_KEY
npx wrangler secret put STRIPE_SECRET_KEY        # optional
npx wrangler secret put STRIPE_WEBHOOK_SECRET    # optional
npm run deploy                                    # builds, then `wrangler deploy`
```

To use a custom domain, open **Workers & Pages → atelier → Settings → Domains & Routes → Add custom domain**.

**CI/CD:** connect the repo under **Workers & Pages → atelier → Settings → Build** (Workers Builds). Set the build command to `npm run build` and the deploy command to `npx wrangler deploy`. Every push to `main` then deploys.

### 6. Stripe (optional)

In Stripe, go to **Developers → Webhooks → Add endpoint** and enter `https://yourdomain.com/api/billing/webhook`. Subscribe it to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Put the signing secret in `STRIPE_WEBHOOK_SECRET`.

Credit packs live in `server/routes/billing.ts`. If no Stripe key is set, the pricing page shows "Coming soon".

---

## Why React Router v8 (and not TanStack Start)?

Both are good choices on Cloudflare, and both run through the same `@cloudflare/vite-plugin`. I picked React Router for these reasons:
- **Maturity.** It has the Remix lineage and has been in production for years. v8 went stable in June 2026, while TanStack Start only reached 1.0 in October 2026.
- **Loaders and actions built on web-standard `Request`/`Response`.** These map one-to-one onto a Worker's `fetch` handler.
- **Progressive enhancement through `<Form>` and actions.** Login, signup and filters work before or without JavaScript.

TanStack Start would win on a few points:
- **Type-safe, validated search params.** This app has many URL filters.
- **Built-in TanStack Query.** It suits polling job status.
- **RPC-style server functions.**

Switching is contained: `server/` (Hono) and the GPU side are framework-independent. Only `app/` would change.

## ComfyUI: run on your own GPU

Atelier can send jobs to a **ComfyUI** instance running on any machine: your desktop, an office GPU box, or a rented server. A Cloudflare Worker can't reach `localhost:8188` on your PC, so a small **bridge agent** runs next to ComfyUI and **pulls** jobs from Atelier over outbound HTTPS. You don't need port forwarding, a tunnel, or to expose ComfyUI to the internet.

```
 your machine                                              Cloudflare
┌───────────────────────────────────────────┐            ┌────────────────────────────┐
│ ComfyUI :8188  ◀──localhost──▶ atelier_bridge.py ──HTTPS (outbound only)──▶ /api/bridge/* │
└───────────────────────────────────────────┘            └────────────────────────────┘
   claim (long-poll) → run workflow → upload outputs → complete
```

There are two ways to use it:

| Mode | Who | What runs | Cost |
|---|---|---|---|
| **My ComfyUI** | Any user | Built-in templates for SDXL, FLUX schnell, LTX-Video and Wan, **plus any custom workflow** pasted in API format | Free: it's their GPU |
| **Platform pool** | Operator (admin) | Models with `backend = 'comfyui'`, using the built-in templates only | Normal credits |

### Connect your ComfyUI (users)

1. Start ComfyUI as usual.
2. In Atelier, open **Settings → ComfyUI connections → Create connection** and copy the command it shows.
3. Download the bridge from the link on that page, or with `curl -o atelier_bridge.py https://ai-atelier.sanajong.net/atelier_bridge.txt`. The source is `public/atelier_bridge.txt`. Then run the command:
   ```bash
   python atelier_bridge.py --server https://your-atelier.com --token atb_…   # add --comfy http://127.0.0.1:8188 if non-default
   ```
   The bridge uses only the Python standard library (3.9+). If you run it with ComfyUI's own Python, it also reports image sizes and makes video thumbnails, because it can then use Pillow and PyAV.
4. In **Create**, switch **Run on → My ComfyUI**. A green dot means the bridge is connected.
   - Built-in models run with their templates. The model files must match the names in `server/comfy/workflows.ts`.
   - **Custom ComfyUI workflow:** in ComfyUI, use *Workflow → Export (API)* and paste the JSON. You can optionally use placeholders, which Atelier fills from the studio controls:
     `{{prompt}} {{negative_prompt}} {{seed}} {{steps}} {{cfg}} {{width}} {{height}} {{batch_size}} {{denoise}} {{frames}} {{fps}} {{input_image}}`.
     If you use `{{input_image}}`, an upload box appears. The bridge uploads your image to ComfyUI and substitutes its file name.
   - Every Save Image / Save Video output (PNG, JPEG, WebP, GIF, MP4, WebM, MOV) is uploaded back to Atelier.

Cancelling in Atelier interrupts ComfyUI within about 10 seconds. Stopping the bridge (Ctrl+C or SIGTERM) interrupts the current job and **hands it back to the queue**, so a restart or another bridge finishes it. If the bridge stops heartbeating for 3 minutes, or nobody claims a job for 20 minutes, the job fails and any credits are refunded.

### Serve platform jobs from your own GPUs (operators)

1. Make yourself an admin: `npx wrangler d1 execute ai-studio --remote --command "UPDATE users SET is_admin = 1 WHERE username = 'you'"`.
2. In **Settings → ComfyUI connections**, tick **Platform pool**, create the connection, and run the bridge on each GPU box. You can run several bridges; each one claims jobs atomically.
3. Route a model to the pool: `UPDATE models SET backend = 'comfyui' WHERE id = 'sdxl';`. Switch it back to `'runpod'` at any time. You can mix the two: for example, images on your 4090 and video on RunPod.

### Security model

- Bridge tokens (`atb_…`) are random 256-bit secrets. Only their SHA-256 hash is stored, they're shown once, and they can be revoked in Settings.
- A personal bridge only ever receives jobs **from its own user**. Platform bridges only receive built-in template workflows. Custom workflows are never sent to anyone else's machine.
- Prompt text is substituted as data in a single pass. A prompt that contains `{{seed}}` stays literal text, and nothing is ever evaluated.
- Uploads from bridges are limited to the job's own `gen/<id>/` prefix, at most 32 files of 95 MB each. Only listed media types are accepted.
- Keep ComfyUI bound to localhost: the bridge doesn't need it exposed.

---

## Adding a new model

1. **Worker**: in `gpu-worker/src/models.py`, add a `load_x()` and a `run_x()` function, and register both in `REGISTRY`. Rebuild and push the image, then bump the endpoint's image tag in RunPod.
2. **Catalogue**: add a migration such as `migrations/0003_add_x.sql`:
   ```sql
   INSERT INTO models (id,name,author,kind,tasks,description,license,hf_repo,tags,endpoint,cost,default_params,limits,sort_order,created_at)
   VALUES ('my-model','My Model','Me','image','["txt2img"]','…','MIT','me/my-model','[]','image',2,
           '{"width":1024,"height":1024,"steps":28,"guidance":4}','{"maxWidth":1536,"maxHeight":1536,"maxSteps":50,"maxImages":4}',50,unixepoch()*1000);
   ```
   `endpoint` selects which RunPod endpoint runs the model. To isolate a heavy model, give it a new group such as `'hunyuan'` and add `RUNPOD_ENDPOINT_HUNYUAN` to `vars` in `wrangler.jsonc`.
3. Run `npm run db:migrate`. The model then appears in the hub and the studio automatically.

You can set a cover image with `UPDATE models SET cover_key = 'covers/my-model.webp'` after uploading that object to R2.

---

## API reference

The browser uses the session cookie. Programmatic clients can send `Authorization: Bearer <token>` instead, using the `token` returned by signup or login.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/signup` | – | `{email, username, password}` → `{token}` (grants `SIGNUP_CREDITS`) |
| POST | `/api/auth/login` | – | `{login, password}` → `{token}` + session cookie |
| POST | `/api/auth/logout` | – | Clears the session cookie |
| GET / PATCH | `/api/auth/me` | ✓ | Profile, credits / update `displayName`, `bio`, `avatarKey` |
| GET | `/api/auth/me/ledger` | ✓ | Credit history |
| GET | `/api/models[?kind&q&sort=popular]` | – | Model hub |
| GET | `/api/models/:id` | – | Model detail |
| POST | `/api/generations/estimate` | – | `{modelId, params}` → normalised params + cost |
| POST | `/api/generations` | ✓ | `{modelId, prompt, negativePrompt?, task?, inputKey?, isPublic?, params, target?: 'cloud'\|'mine', workflow?, kind?}` |
| GET | `/api/generations[?status=active&kind&before]` | ✓ | My library |
| GET | `/api/generations/:id` | opt | Detail. The owner sees private and in-flight jobs. |
| PATCH | `/api/generations/:id` | ✓ | `{isPublic}` |
| POST | `/api/generations/:id/cancel` | ✓ | Cancel and refund |
| DELETE | `/api/generations/:id` | ✓ | Delete, including R2 objects |
| POST / DELETE | `/api/generations/:id/like` | ✓ | Like / unlike |
| GET | `/api/feed?sort=new\|top&kind&model&user&q&cursor&days` | opt | Public feed |
| GET | `/api/users/:username` | – | Public profile + stats |
| POST | `/api/uploads` | ✓ | multipart `file` (PNG, JPEG or WebP, ≤10 MB) → `{key, url}` |
| GET | `/api/billing/packs` | – | Credit packs |
| POST | `/api/billing/checkout` | ✓ | `{packId}` → Stripe Checkout URL |
| POST | `/api/billing/webhook` | Stripe sig | Grants purchased credits (idempotent) |
| POST | `/api/webhooks/runpod/:id?sig=` | HMAC | RunPod job completion |
| GET | `/media/*` | – | R2 media with range support |
| GET / POST | `/api/bridge/connections` | ✓ | List / create ComfyUI bridge connections (`{name, platform?}` → token, shown once) |
| DELETE | `/api/bridge/connections/:id` | ✓ | Revoke a bridge |
| POST | `/api/bridge/claim` | bridge token | Long-poll (≤25s) for the next job → `200 {job}` or `204` |
| POST | `/api/bridge/jobs/:id/heartbeat` | bridge token | Keep-alive → `{canceled}` |
| PUT | `/api/bridge/jobs/:id/files/:name` | bridge token | Upload one output file (raw body) |
| POST | `/api/bridge/jobs/:id/complete` / `fail` | bridge token | Finish the job |

---

## Security notes

- Passwords use PBKDF2-SHA256 with 100k iterations and a per-user salt. Sessions are HS256 JWTs (30 days), stored in an `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS).
- CSRF: a state-changing API request that carries the session cookie must have a same-origin `Origin` header.
- Credits can't go negative: the deduction is a conditional `UPDATE`. Grants and refunds are idempotent through unique ledger refs.
- Neither the RunPod nor the Stripe webhook can be forged: they use an HMAC-signed URL and a Stripe signature with a 5-minute tolerance. The GPU worker can only write keys under its own `gen/<id>/` prefix.
- Uploads are restricted by MIME type and size, and stored under `uploads/<userId>/`. Generation input keys must belong to the caller.
- Media is served with `nosniff` and a sandboxing CSP, so uploaded files can't run script on your origin.
- Media keys are unguessable random ids. Private generations are hidden from the feed and the API, but anyone who has a media URL can still fetch it. If you need hard privacy, put private outputs behind signed URLs.
- **Before launch, add the following:**
  - Prompt and output moderation, e.g. a safety-checker model in the worker or a text classifier in the API.
  - Rate limiting on `/auth/*`, e.g. Cloudflare WAF rate-limiting rules.
  - Email verification, so new accounts can't farm signup credits.

## Roadmap ideas

- LoRA uploads and training jobs (a third RunPod endpoint)
- Upscaling and background removal as "tools" (`task: "upscale"`)
- Collections, follows, comments
- Workflow / ComfyUI graph support for power users
- Admin dashboard (the `is_admin` flag already exists)
