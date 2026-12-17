# phone-claw

phone-claw connects a Twilio phone number to an ElevenLabs Conversational AI agent and gives that agent one authenticated universal CLI tool for web search, GitHub, Gmail through Himalaya CLI, Otter transcripts, configured RSS feeds, archived conversation memory, and explicit Claude Code escalation.

This repo is public-safe. Real API keys, account IDs, phone numbers, webhook tokens, tunnel tokens, CLI auth files, local deploy config, and private feed URLs stay in ignored files or provider secret stores.

## Repository Layout

- `cloudflare-worker/` - public Worker for Twilio, ElevenLabs tool webhooks, diagnostics, proxying, and the visualizer.
- `fastify-app/` - private Fastify bridge that runs on EC2 and executes local CLI-backed tools.
- `shared/` - code shared by the Worker and Fastify bridge, including web search.
- `visualizer-app/` - React Router source for the password-protected live conversation dashboard.
- `setup-and-testing-scripts/` - ElevenLabs configuration, export, and live smoke-test scripts.
- `docs/` - architecture, EC2, bridge-security notes, and the easy VM/bridge setup guide.
- `elevenlabs-setup/` and `twilio-setup/` - provider setup notes, public-safe config snapshots, and sample ElevenLabs prompt templates.
- `.env.example` - the public environment template, placeholders only (copy it to `.env`).

## Runtime Architecture

```text
Inbound phone call
  -> Twilio number
  -> Cloudflare Worker /twilio/inbound
  -> ElevenLabs register-call API
  -> ElevenLabs live agent
  -> run_cli webhook calls to Cloudflare Worker /cli/run
  -> Worker proxies through Cloudflare Tunnel
  -> EC2 Fastify bridge on 127.0.0.1:8000
  -> local CLIs, configured RSS files, Claude Code, and Cloudflare D1
```

The Worker is the public HTTPS edge. The EC2 bridge is private because Cloudflare Workers cannot spawn local binaries such as `himalaya`, `otter`, `gh`, or `claude`. Every tool call is bearer-token authenticated at the Worker, and bridge-backed routes are authenticated again with `CLI_BRIDGE_TOKEN`.

## What Runs Where

| Layer | What is set up | Why it exists |
| --- | --- | --- |
| Twilio | The phone number sends inbound calls and call/media-stream callbacks to the Worker. | Twilio owns PSTN telephony and bridges caller audio to ElevenLabs. |
| ElevenLabs | `Andrew Assistant Agent`, Twilio telephony audio format `ulaw_8000`, Jessi voice, two-hour max call duration, the universal `run_cli` tool, and the built-in `end_call` tool. | This is the voice agent and tool-calling brain. |
| Cloudflare Worker | `webhooks.aifurman.com` handles Twilio webhooks, tool auth, web search, GitHub/CLI proxy routes, visualizer APIs, Twilio diagnostics, and conversation archive triggers. | Public, low-latency HTTPS surface with secrets in Worker secret storage. |
| Cloudflare KV | `TWILIO_EVENT_LOGS` stores recent Twilio call and Media Stream diagnostic events. | Lets `/twilio/events` explain dropped/static/busy calls without combing provider UI by hand. |
| Cloudflare Tunnel | Exposes the EC2 Fastify bridge to the Worker without opening a public bridge port. | Keeps CLI credentials off the public internet. |
| AWS EC2 | Runs `phoneclaw-bridge.service` on `127.0.0.1:8000`, `phoneclaw-cloudflared.service`, and authenticated CLIs under the `phoneclaw` service user. | Durable host for local CLIs, Claude Code jobs, RSS feed config, and service-user credential state. |
| AWS S3 | Not currently used by phone-claw. There is no committed S3 bucket, S3 route, CloudFront distribution, or S3-backed visualizer asset path. | The visualizer is embedded into the Worker bundle. If S3 is added later, document bucket purpose, IAM policy, data class, and retention here. |
| AWS CLI | Installed/authenticated on the EC2 bridge with `AWS_PROFILE=phoneclaw-personal`. | Available to confirmed Claude Code jobs or operator workflows; no ElevenLabs tool directly wraps arbitrary AWS CLI commands today. |
| Cloudflare D1 | Optional conversation archive database (`phoneclaw-conversations`) via `CONVERSATION_D1_DATABASE_ID`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN`. | Stores summaries, transcript JSON, keywords, tool calls, and tool results for conversation memory. |
| GitHub | Public repo plus bridge-side authenticated `gh` session. | Powers issue/PR summaries, file reads, issue creation/update, and common read-only GitHub CLI actions. |
| Gmail/Himalaya | Himalaya CLI authenticated on EC2. | Gives the agent Gmail list/read/archive/draft/reply/forward/emergency-send capabilities without putting Gmail credentials in Cloudflare. |
| Otter/Otter CLI | Otter CLI authenticated on EC2. | Lets the agent list, fetch, and search Otter transcript JSON. |
| Tavily, DuckDuckGo, Wikipedia | Web search provider chain. | Tavily is preferred; DuckDuckGo and Wikipedia are no-key fallbacks when provider responses fail or return empty results. |
| Configured RSS feeds | Feed URLs in `RSS_FEEDS_CONFIG_PATH` or `RSS_FEEDS_JSON` on EC2. | Lets the agent read generic public or private RSS/Atom feeds without putting publisher-specific scraping in phone-claw. |

## Cloudflare Setup

The Worker exposes:

- Twilio routes: `POST /twilio/inbound`, `POST /twilio/outbound`, `POST /twilio/stream-status`, `POST /twilio/call-status`, `GET /twilio/events`, and `GET|POST /twilio/test-say`.
- ElevenLabs tool routes: `POST /web-search`, GitHub routes, `/cli/*` proxy routes, RSS routes, Claude Code route, and conversation-history routes.
- Visualizer routes: `GET /visualizer`, `GET /visualizer/api/bootstrap`, `GET /visualizer/api/conversations/:conversation_id`, and `POST /visualizer/api/archive-latest`.
- Legacy/future command route: `POST /agent-command`; current Claude Code work should use `claude_code`.

Important Worker secrets:

```bash
wrangler secret put ELEVENLABS_API_KEY
wrangler secret put COMMAND_BRIDGE_TOKEN
wrangler secret put WEB_SEARCH_TOKEN
wrangler secret put TAVILY_API_KEY
wrangler secret put TWILIO_WEBHOOK_TOKEN
wrangler secret put ALLOWED_CALLER_NUMBERS
wrangler secret put OUTSIDE_COVERAGE_MESSAGE
wrangler secret put CLI_BRIDGE_URL
wrangler secret put CLI_BRIDGE_TOKEN
wrangler secret put VISUALIZER_PASSWORD
```

The Worker handles `web_search` directly. It proxies bridge-backed routes to `CLI_BRIDGE_URL` with `CLI_BRIDGE_TOKEN`; it never executes shell commands itself.

## AWS EC2 Setup

The EC2 bridge runs directly on Ubuntu, without Docker:

- `phoneclaw-bridge.service`: Fastify app bound to localhost.
- `phoneclaw-cloudflared.service`: tunnel connector from Cloudflare to localhost.
- CLI binaries: `himalaya`, `otter`, `gh`, `aws`, `railway`, `vercel`, `wrangler`, and `claude`.
- Host-local config/secrets under `/etc/phoneclaw/`, `/home/phoneclaw/.config/`, `/home/phoneclaw/.otterai/`, `/home/phoneclaw/.claude/`, and `/home/phoneclaw/.aws/`.

Security baseline:

- No public HTTP/HTTPS port for the bridge.
- AWS security group and UFW restrict SSH to Andrew's current IP.
- Fastify requires `CLI_BRIDGE_TOKEN` for all CLI/Claude/conversation-history routes.
- CLI tools run as a non-admin `phoneclaw` service user.
- Write tools are confirmation-gated in both the prompt and backend.

See [docs/VM_BRIDGE_SETUP_GUIDE.md](docs/VM_BRIDGE_SETUP_GUIDE.md) for the short how-to, plus [docs/EC2_BARE_METAL_BRIDGE.md](docs/EC2_BARE_METAL_BRIDGE.md) and [docs/CLI_BRIDGE_SECURITY.md](docs/CLI_BRIDGE_SECURITY.md).

## ElevenLabs Setup

`npm run elevenlabs:tools:configure` previews the migration to one `run_cli` application tool and the [Markdown command guide](elevenlabs-setup/prompt-templates/universal-cli.md). After deploying the matching bridge, pass `-- --apply` to update the live agent. The script uses shared tool IDs, preserves unrelated settings, and creates a private rollback backup outside the repository. See [migration instructions](docs/UNIVERSAL_CLI.md).
Current important settings:

- Agent: `Andrew Assistant Agent`.
- Telephony audio: ASR `ulaw_8000`, TTS `ulaw_8000`.
- Voice: Jessi, with `supported_voices: []` to reduce voice drift.
- Max duration: `7200` seconds.
- Built-in system tool: `end_call`.
- Webhook tools use bearer auth, `pre_tool_speech=auto`, and typing sounds for slower calls.

Use:

```bash
npm run elevenlabs:audio:check
npm run elevenlabs:tools:configure
npm run elevenlabs:agent:export
```

Sample prompt snippets for VM CLI tools and common command patterns live in [elevenlabs-setup/prompt-templates/](elevenlabs-setup/prompt-templates/). They are meant to be pasted into an ElevenLabs agent prompt when bootstrapping or refreshing capability sections. See also [elevenlabs-setup/README.md](elevenlabs-setup/README.md).

## Legacy Tool Compatibility Reference

The new agent uses only `run_cli` and the command guide. The table below documents deprecated URLs for older clients during migration; existing behaviors are available as `phoneclaw` CLI commands. Public calls hit the Worker before the private bridge. Disable compatibility routes after clients migrate.

| Tool | Endpoint | Runs on | Purpose and guardrails |
| --- | --- | --- | --- |
| `web_search` | `/web-search` | Cloudflare Worker | Current facts, news, docs, markets, and schedules. Uses Tavily, then DuckDuckGo, then Wikipedia. Adds WTI market enrichment and FIFA World Cup soccer schedule enrichment when relevant. |
| `github_summary` | `/github-summary` | EC2 bridge via `gh` | Read-only issue/PR triage with `scope`, `repo`, `owner`, and `organization` filters. |
| `github_cli_ls` | `/github-cli/ls` | EC2 bridge via `gh` | Read-only repository root/folder/tree listing. Returns a `gh_equivalent`. |
| `github_cli_cat` | `/github-cli/cat` | EC2 bridge via `gh` | Read-only file content fetch by exact path/ref, capped by `max_bytes`. |
| `github_issue_create` | `/github-issues/create` | EC2 bridge via `gh` | Creates an issue only after exact repo/title/body confirmation and `confirmed=true`. |
| `github_issue_update` | `/github-issues/update` | EC2 bridge via `gh` | Updates title/body/state/labels/assignees only after exact confirmation and `confirmed=true`. |
| `github_cli_common` | `/cli/github/common` | EC2 bridge via `gh` | Read-only `repo_list`, `repo_view`, `issue_list`, `issue_view`, `pr_list`, `pr_view`, `search_issues`, and `search_prs`. `repo_list` defaults to recently pushed accessible repositories across personal, collaborator, and organization access, with owner filters such as `andrewfurman` or `cover-node`. |
| `himalaya_email_list` | `/cli/himalaya/email-list` | EC2 bridge via Himalaya CLI | Lists/searches Gmail envelopes. Paginated by default; `all_pages=true` is capped for count/complete-list questions. |
| `himalaya_email_read` | `/cli/himalaya/email-read` | EC2 bridge via Himalaya CLI | Reads one envelope by id. Returns compact decoded headers/body excerpt; raw source is opt-in. |
| `himalaya_email_images` | `/cli/himalaya/email-images` | EC2 bridge via Himalaya CLI | Dedicated read-only image inspector for one envelope. Returns image attachment/embedded-image metadata, HTML image references, dimensions/hashes when available, and base64 only when explicitly requested. |
| `image_inspect` | `/cli/image/inspect` | EC2 bridge via Himalaya and/or public HTTPS fetch + Vercel AI Gateway | Generic read-only vision/OCR. Exactly one source: email `id`/`envelope_id` (same as email-image-inspect) or public https `url` (private/localhost blocked; image/* size/content-type capped). Calls `PHONECLAW_VISION_MODEL` through AI Gateway. Requires `AI_GATEWAY_API_KEY` on the bridge. |
| `himalaya_email_image_inspect` | `/cli/himalaya/email-image-inspect` | EC2 bridge via Himalaya + Vercel AI Gateway | Compatibility alias for email-source `image_inspect`. Reuses Himalaya image extraction and the same AI Gateway vision path. |
| `himalaya_email_archive` | `/cli/himalaya/email-archive` | EC2 bridge via Himalaya CLI | Moves one or more confirmed envelopes to the archive folder. Requires `confirmed=true`. |
| `himalaya_draft_create` | `/cli/himalaya/draft-create` | EC2 bridge via Himalaya CLI | Saves a new email draft. Requires confirmation; never sends. |
| `himalaya_draft_reply` | `/cli/himalaya/draft-reply` | EC2 bridge via Himalaya CLI | Compatibility reply-draft tool. Prefer `create_reply_all_draft` for reply-all. |
| `himalaya_email_forward` | `/cli/himalaya/email-forward` | EC2 bridge via Himalaya CLI | Compatibility forward-draft tool. Prefer `create_forward_draft`. |
| `create_reply_all_draft` | `/cli/himalaya/create-reply-all-draft` | EC2 bridge via Himalaya CLI | Saves a reply-all draft with Andrew's message above the quoted original thread; preserves original HTML when available. Requires confirmation; never sends. |
| `create_forward_draft` | `/cli/himalaya/create-forward-draft` | EC2 bridge via Himalaya CLI | Saves a forward draft with Andrew's message above the original email; preserves original HTML inline and does not attach `.eml`. Requires confirmation; never sends. |
| `himalaya_email_send` | `/cli/himalaya/email-send` | EC2 bridge via Himalaya CLI | Emergency-only send. Requires exact verbal preview plus `emergency=true`, `previewed=true`, and `confirmed=true`. |
| `sendgrid_email_send` | `/cli/sendgrid/email-send` | EC2 bridge via SendGrid API | Normal assistant outbound from `@aifurman.com` (for example `info@`, `reminders@`, `research@`). Defaults To to `aifurman@gmail.com`, always keeps owner in To or CC, and requires `previewed=true` plus `confirmed=true`. Does not use Gmail SMTP, so sends stay out of personal Gmail Sent. |
| `otter_speeches_list` | `/cli/otter/speeches-list` | EC2 bridge via Otter CLI | Lists recent Otter speeches/transcripts. |
| `otter_speech_get` | `/cli/otter/speech-get` | EC2 bridge via Otter CLI | Fetches raw transcript JSON for a speech id/otid, capped for voice use. |
| `otter_speech_search` | `/cli/otter/speech-search` | EC2 bridge via Otter CLI | Searches transcript segments by query and optional speaker. |
| `rss_list_feeds` | `/cli/rss/feeds` | EC2 bridge | Lists configured RSS/Atom feeds from host-local config with private URLs redacted. |
| `rss_recent_entries` | `/cli/rss/recent` | EC2 bridge | Lists recent feed entries. Use 10 for quick lists, 25 for spoken browsing, 100 for scanning, 200 for high-default processing, 1000 only when explicitly requested. |
| `rss_search_entries` | `/cli/rss/search` | EC2 bridge | Searches configured feeds by keyword and optional date range. Same limits as recent entries. |
| `rss_get_article_text` | `/cli/rss/article-text` | EC2 bridge | Returns article text from feed content fields for an exact entry id or URL. Reports `full_article_available` and `access_note` when text is only an excerpt. |
| `rss_refresh_feeds` | `/cli/rss/refresh` | EC2 bridge | Refreshes bridge feed cache only when explicitly requested. |
| `url_fetch` | `/cli/url-fetch` | EC2 bridge | Fetches public HTTP/HTTPS pages and can submit simple confirmed HTTP POST form/unsubscribe requests with optional URL-encoded payloads, custom headers, cookies, and basic CSRF handling. Blocks localhost/private-network destinations and requires confirmation for unsubscribe/preference-style links and all POSTs. |
| `conversation_history_search` | `/conversation-history/search` | EC2 bridge plus Cloudflare D1 | Searches archived calls by keyword/date and returns compact summaries and keywords. |
| `conversation_history_get` | `/conversation-history/get` | EC2 bridge plus Cloudflare D1 | Gets one archived conversation with capped transcript/tool excerpts when requested. |
| `claude_code` | `/cli/claude-code` | EC2 bridge via Claude Code | Explicit escalation only. Supports `auth_status`, `start_session`, `submit_task`, `steer_session`, and `job_status`. Task submission and steering are confirmation-gated; run jobs are async. Confirmed unsubscribe/preference-center browser work can be delegated to Claude Code with Playwright when `url_fetch` cannot verify the page statically. |
| `end_call` | ElevenLabs built-in | ElevenLabs | Ends the live call after a clear goodbye or "done for now" intent. |

## Himalaya CLI Behavior

Himalaya runs only on the EC2 bridge. The Worker validates the ElevenLabs bearer token and forwards the request; Fastify validates `CLI_BRIDGE_TOKEN` and then calls fixed Himalaya wrappers, not arbitrary shell text.

Email read tools are safe by default:

- `himalaya_email_list` returns compact envelope metadata: id, subject, from, to, date, flags, and attachment presence.
- `himalaya_email_read` returns decoded headers and a bounded body excerpt.
- `himalaya_email_images` is separate from normal reading. It exports one email, parses MIME image parts and HTML `<img>` references, and returns bounded metadata. It does not return base64 image bytes unless `include_data=true`.
- Raw email source requires `include_raw=true`.

Email write tools are split by risk:

- Draft and archive tools require exact voice confirmation.
- Reply-all and forward drafts preserve original content inline and do not send.
- `himalaya_email_send` is separate, emergency-only, preview-gated, confirmation-gated, and timeout-bounded so SMTP hangs do not silently look successful.

## SendGrid Assistant Outbound

Use SendGrid for dedicated assistant emails from `aifurman.com`. Himalaya remains for Gmail inbox, drafts, archive, and emergency Gmail SMTP sends.

- `sendgrid_email_send` posts to the SendGrid Mail Send API on the EC2 bridge using `SENDGRID_API_KEY` from `/etc/phoneclaw/bridge.env`.
- Default from is `SENDGRID_DEFAULT_FROM` (`info@aifurman.com`); from-addresses must stay on `@aifurman.com`.
- Default recipient is `SENDGRID_DEFAULT_TO` (`aifurman@gmail.com`).
- Safety: `SENDGRID_OWNER_EMAIL` (`aifurman@gmail.com`) must appear in To or CC on every send; if missing, the bridge auto-adds it to CC and notes that in the response.
- Requires verbal preview plus `previewed=true` and `confirmed=true` before the API call (not emergency-only).

## Outlook (read-only plus drafts, via saved Outlook web sessions)

Work Outlook runs the [andrewfurman/outlook-web-cli](https://github.com/andrewfurman/outlook-web-cli) **binary** (Rust, v1.0.0 or newer). `fastify-app/outlook-tools.mjs` calls it as `outlook-web-cli <command> --json '<snake_case body>'` (plus `--yes` only for a confirmed draft), parses its JSON (it exits 1 with JSON when `ok` is false), and resolves the voice aliases (`covernode.io`, `covernodeoutlook`, `covernodework`, `ad-ga.com`, `adgaoutlook`, `adgawork`, email addresses) to `covernode` / `adga` before calling. The child process gets `HOME`, `PATH` and `OUTLOOK_*` variables only, never the bridge's API keys.

Install the binary on the bridge (no Node dependency any more):

```bash
cargo install --locked --git https://github.com/andrewfurman/outlook-web-cli
sudo install -m 0755 ~/.cargo/bin/outlook-web-cli /usr/local/bin/outlook-web-cli
# or copy a release build (cargo build --locked --release) to /usr/local/bin/outlook-web-cli
```

Bridge settings (`/etc/phoneclaw/bridge.env`, all optional):

- `OUTLOOK_WEB_CLI_BIN`: path to the binary (default `outlook-web-cli` on `PATH`; the bridge uses `/usr/local/bin/outlook-web-cli`).
- `OUTLOOK_INLINE_IMAGE_HOSTS`: hosts draft inline images may be fetched from (default: our CloudFront host).
- `OUTLOOK_WEB_CONFIG_DIR`: config directory, if not `~/.config/outlook-web-cli`.

Each mailbox signs in with its saved **Outlook web session** in `/home/phoneclaw/.config/outlook-web-cli/sessions/` (mode 0600). That session is Outlook web's refresh token plus the Microsoft sign-in cookies, renewed silently the way the web app does, so calls don't depend on Chrome. Tokens are for `outlook.office.com` (Outlook REST API) and are never logged.

`/home/phoneclaw/.config/outlook-web-cli/config.json` names the accounts and the two signed-in Chrome sessions on the EC2 VM (Xvfb :1) the sessions were imported from. If a saved session ever stops working, the binary re-imports from them automatically:

```json
{
  "accounts": [
    { "name": "covernode", "aliases": ["covernode.io", "covernodeoutlook", "covernodework"], "email_domain": "covernode.io",
      "cdp_port": 9230, "mailbox_url": "https://outlook.cloud.microsoft/mail/" },
    { "name": "adga", "aliases": ["ad-ga.com", "adgaoutlook", "adgawork"], "email_domain": "ad-ga.com",
      "cdp_port": 9231, "mailbox_url": "https://outlook.cloud.microsoft/mail/andrew@ad-ga.com/" }
  ]
}
```

`deploy/phoneclaw-outlook-keepalive.timer` runs `outlook-web-cli auth refresh --all --rotate` (as `phoneclaw`) every 6 hours to renew tokens and sign-in cookies. Check lifetimes with `phoneclaw outlook session` (or `outlook-web-cli auth status`). The sign-in cookie lasts until about three months after the last interactive sign-in. When it runs out, sign in again in the Chrome session over noVNC; the next call or keepalive picks it up.

`outlook messages` lists one folder, the Inbox unless `folder` says otherwise, and every item carries `folder` and `is_draft`. To check whether a reply went out, list `folder: "sent"`: a saved reply sits in Drafts with `is_draft: true` until it is sent, and must not be reported as sent.

PhoneClaw CLI examples (JSON by default):

```bash
# Status check (signed in vs needs_sign_in)
phoneclaw outlook status --json '{"account":"adga"}'
phoneclaw outlook session

# List recent Inbox messages (limit, unread, from, since, search)
phoneclaw outlook messages --json '{"account":"covernode","limit":5}'
# Another folder: inbox (default), sent, drafts, deleted, archive, junk
phoneclaw outlook messages --json '{"account":"adga","folder":"sent","limit":5}'
phoneclaw outlook messages --json '{"account":"adga","unread":true}'
phoneclaw outlook messages --json '{"account":"adga","search":"invoice"}'

# Read one message body by id (plain text extraction)
phoneclaw outlook read --json '{"account":"adga","id":"<message-id>"}'

# Search mail
phoneclaw outlook search --json '{"account":"covernode","query":"meeting notes"}'

# Attachments, including screenshots pasted into the body (inline cid images like image001.png).
# Nothing is written to disk: data comes back as base64 in the response. include_data adds it to
# the list (files up to max_data_bytes, default 250 KB). index / content_id / attachment_id return
# one attachment; offset + length return a byte range of it (for callers with small output limits).
phoneclaw outlook attachments --json '{"account":"adga","id":"<message-id>"}'
phoneclaw outlook attachments --json '{"account":"adga","id":"<message-id>","index":0}'
phoneclaw outlook attachments --json '{"account":"adga","id":"<message-id>","index":0,"offset":0,"length":15000}'
# Describe an image and transcribe all its text (DeepSeek V4.1 Flash on OpenRouter, pinned to
# Baseten fast; see below). Default: the first image; or pick by index or content_id.
phoneclaw outlook attachment-inspect --json '{"account":"adga","id":"<message-id>"}'
phoneclaw outlook attachment-inspect --json '{"account":"adga","id":"<message-id>","index":1,"prompt":"What totals are shown?"}'

# Calendar agenda in America/New_York
phoneclaw outlook agenda --json '{"account":"covernode","today":true}'
phoneclaw outlook agenda --json '{"account":"adga","start_date":"2026-10-01","end_date":"2026-10-07"}'

# When are coworkers free (Outlook's Scheduling Assistant; no calendar sharing needed).
# today / tomorrow or start_date / end_date (dates, or YYYY-MM-DDTHH:MM); day_start / day_end
# (default 09:00-17:00 Eastern), min_minutes (default 30), weekends. The account defaults to
# the one matching the email domain.
phoneclaw outlook freebusy --json '{"emails":"pat@covernode.io,sam@covernode.io","tomorrow":true}'
phoneclaw outlook freebusy --json '{"emails":"pat@ad-ga.com","start_date":"2026-11-17T11:00","end_date":"2026-11-18","min_minutes":45}'
```

Image analysis for `outlook attachment-inspect` runs on OpenRouter: **DeepSeek V4.1 Flash 1017**
(`deepseek/deepseek-v4.1-flash-1017`), pinned to **Baseten's fast endpoint** (`baseten/fast`, no
fallback to other providers), with reasoning off.

- **Why:** speed. Baseten fast runs at ~558 tok/s. In live tests on real screenshots it answered
  in 0.8 to 1.4 s with a complete, accurate transcription.
- **Cost:** $0.60 / $2.40 per million input/output tokens, about 2x the standard providers. That
  is still well under a cent per screenshot: $0.0016 (1,117 in / 394 out tokens) and $0.0031
  (681 in / 1,114 out) in the 2026-11-12 tests. With reasoning `low`, the same screenshot took
  3.6 s and $0.0085.
- **Reliability:** if Baseten's shared pool briefly rate-limits (HTTP 429), the client retries
  twice before giving up, since the pin doesn't fall back.
- **Changing it** (in `/etc/phoneclaw/bridge.env`, then `sudo systemctl restart phoneclaw-bridge`):
  `OPENROUTER_VISION_MODEL` sets the model. `OPENROUTER_VISION_PROVIDER` sets the pinned endpoint
  (comma-separated; empty = unpinned, normal OpenRouter routing). `OPENROUTER_VISION_REASONING`
  is `off` (default), `low`, `medium` or `high`. Without `OPENROUTER_API_KEY` the command falls
  back to the AI gateway (`AI_GATEWAY_API_KEY`, `PHONECLAW_VISION_MODEL`). The Gmail image
  commands keep using the AI gateway unless `PHONECLAW_VISION_PROVIDER=openrouter`.

Pulling a screenshot back to your machine over SSM. Nothing is written on the bridge. SSM's inline
output is ~24 KB, so the script runs `phoneclaw outlook attachments` against the running bridge
for 13.5 KB byte ranges (`offset`/`length`) and joins them locally. The bridge keeps the
attachment in memory for 5 minutes, so Outlook is only asked once per image:

```bash
# List attachments, then save one by index
INSTANCE_ID=<bridge-instance-id> AWS_PROFILE=<profile> deploy/ssm-outlook-attachment.sh adga '<message-id>'
INSTANCE_ID=<bridge-instance-id> AWS_PROFILE=<profile> deploy/ssm-outlook-attachment.sh adga '<message-id>' 0 ./image001.png
```

On-VM verification (bridge host, as `phoneclaw`):

```bash
sudo -u phoneclaw node /opt/phoneclaw/bin/phoneclaw.mjs outlook status --json '{"account":"adga"}'
sudo -u phoneclaw node /opt/phoneclaw/bin/phoneclaw.mjs outlook messages --json '{"account":"covernode","limit":5}'
sudo -u phoneclaw node /opt/phoneclaw/bin/phoneclaw.mjs outlook read --json '{"account":"adga","id":"<message-id>"}'
sudo -u phoneclaw node /opt/phoneclaw/bin/phoneclaw.mjs outlook agenda --json '{"account":"covernode","today":true}'
```

### Work account drafts (save only, never send)

Like Outlook web: Reply / Reply all open a draft in the thread with the quoted original below your text, and New message saves to Drafts. Both need `--confirmed`, use the Outlook session's `Mail.ReadWrite` token, and never call send.

```bash
# Reply or Reply all to a message id from `outlook messages` / `outlook read`
phoneclaw outlook draft-reply --json '{"account":"adga","id":"<message-id>","reply_all":true,"body":"Thanks, Halie. All 79 are linked now."}' --confirmed
# HTML body instead of plain text
phoneclaw outlook draft-reply --json '{"account":"adga","id":"<message-id>","body_html":"<p>Thanks!</p>"}' --confirmed
# New message
phoneclaw outlook draft-new --json '{"account":"covernode","to":"Name <a@b.com>, c@d.com","cc":"e@f.com","subject":"Hi","body":"..."}' --confirmed
# Inline images: reference them as <img src="cid:shot1"> and list them; each is fetched
# from an OUTLOOK_INLINE_IMAGE_HOSTS host (default: our CloudFront) and attached inline.
phoneclaw outlook draft-new --json '{"account":"adga","to":"a@b.com","subject":"Hi","body_html":"<img src=\"cid:shot1\">","inline_images":[{"url":"https://dmvr3d99h35se.cloudfront.net/x.png","content_id":"shot1"}]}' --confirmed
# Moves a draft to Deleted Items; refuses anything that isn't a draft.
phoneclaw outlook draft-delete --json '{"account":"adga","id":"<draft-id>"}' --confirmed
```

### Work accounts through the generic email commands

`phoneclaw himalaya email-list` and `email-read` accept `account` values that route to the Outlook backend above instead of Himalaya/Gmail: `covernode` or `adga`, plus aliases such as `cover node`, `AD-GA`, `covernode.io`, `ad-ga.com` or the full address. Omitting `account` still means personal Gmail. `phoneclaw himalaya accounts` lists the available accounts.

```bash
phoneclaw himalaya accounts
phoneclaw himalaya email-list --json '{"account":"covernode","unread":true,"limit":5}'
phoneclaw himalaya email-list --json '{"account":"adga","query":"invoice"}'
phoneclaw himalaya email-read --json '{"account":"adga","id":"<message-id>"}'
```

Work accounts can save drafts but never send: `outlook draft-reply` / `outlook draft-new` (and the generic `himalaya draft-reply`, `reply-all-draft` and `draft-create` with a work `account`) save to that account's Outlook Drafts, like Outlook web's Reply, Reply all and New message. Send, forward, archive, image and mark-as-read commands with a work `account` return `work_account_read_only` and never fall back to Gmail. Outlook work tenants generally block IMAP/basic auth, so no Himalaya IMAP account is configured.

## URL Fetching

`url_fetch` is for exact URLs, not general search. It is useful when the agent needs to inspect a link from an email, fetch a full webpage, verify whether an unsubscribe/preference page loaded, or submit a simple confirmed form POST without a browser.

The tool is intentionally constrained:

- `GET`, `HEAD`, and `POST` are supported.
- POST can include URL-encoded form fields, a raw/JSON body, custom headers, cookies, an explicit CSRF token, or `extract_csrf=true` to collect a simple CSRF token/cookies from a prior GET.
- Every POST is treated as state-changing and requires Andrew's explicit verbal confirmation plus `confirmed=true`.
- Only `http` and `https` URLs are supported.
- Localhost, private IP ranges, and private DNS results are blocked before fetch and after each redirect.
- Response bodies, readable text, raw HTML, redirects, and extracted links are capped.
- Unsubscribe, opt-out, preference, and subscription-management URLs require Andrew's explicit confirmation before the tool is called with `purpose="unsubscribe"` and `confirmed=true`.
- When the response looks JavaScript-heavy, `needs_browser=true` and `answer_text` tell the agent to fall back to `claude_code` with Playwright/headless browser automation.

For interactive unsubscribe or preference-center pages, the agent uses the existing generic `claude_code` async job tool rather than a separate browser-job API:

- Find the exact email and relevant unsubscribe/preference URL with Himalaya tools.
- Repeat the sender, URL domain, and intended action, then ask Andrew to confirm.
- Try `url_fetch` for static verification, already-complete pages, or simple confirmed POST form submissions.
- If the page needs JavaScript, complex buttons/forms, screenshots, or multi-step interaction, start an async `claude_code` run job that tells Claude Code to use Playwright/headless browser on EC2.
- Report the returned `job_id`; later use `claude_code` `job_status` to say whether the page showed a clear unsubscribe/preference-saved success state.

## Conversation Memory

When `CONVERSATION_D1_DATABASE_ID`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN` are set on the bridge, phone-claw archives ElevenLabs conversations into Cloudflare D1 (`phoneclaw-conversations`).

- The Worker asks the bridge for recent summaries before a call and passes them to ElevenLabs as `recent_conversation_context`.
- The Worker triggers best-effort archiving on terminal Twilio call status.
- `deploy/phoneclaw-conversation-archive.timer` is the EC2 retry backstop for late ElevenLabs transcript finalization.
- `conversation_history_search` and `conversation_history_get` expose the archive to the agent without dumping full transcripts into every call.

## Live Visualizer

`GET /visualizer` serves a password-protected React Router dashboard from the Worker. It shows live/recent conversations, archived summaries, transcript turns, tool calls/results, Twilio diagnostics, and action links for GitHub issues, Gmail drafts, and RSS articles.

The visualizer is built with:

```bash
npm run visualizer:build
npm run worker:deploy
```

It is embedded into `cloudflare-worker/visualizer-assets.generated.mjs`; it is not served from S3.

## Universal CLI interface

The agent now uses one `run_cli` application tool. It can execute any installed CLI with literal arguments; new CLIs need installation/configuration and command-guide examples, not additional Fastify endpoints or ElevenLabs tool schemas.

Existing email, GitHub, RSS, Otter, conversation history, SendGrid, web search/fetch and async Claude workflows are available as `phoneclaw` commands. The specialized tool names and URLs listed above describe compatibility routes, which are deprecated. Built-in call controls such as `end_call` remain separate.

Key stats: `phoneclaw keystats get [--json '{"only":["oil","odds","llm"]}']` returns Brent/WTI oil (CNBC futures), Kalshi 2028 presidential odds and OpenRouter's top LLMs by tokens and by share of spend in one read-only call, with a short spoken summary. Public keyless sources; each section fails independently.

See [Universal CLI setup and migration](docs/UNIVERSAL_CLI.md) and the [agent's Markdown command guide](elevenlabs-setup/prompt-templates/universal-cli.md). Agent configuration previews by default; apply it only after deploying the matching bridge.

## Local Development

```bash
npm install
cp .env.example .env
npm start
```

Common checks:

```bash
npm run check
npm run worker:check
npm run web-search:fallbacks:test
npm run elevenlabs:web-search:test
npm run elevenlabs:rss:conversation:test
npm run elevenlabs:end-call:test
npm run elevenlabs:claude-steering:test
```

See [Automated call and functionality testing](docs/AUTOMATED_CALL_TESTING.md) for PR validation, isolated live previews, and real Twilio calls.

## Google Photos CLI (bridge)

The bridge has [`google-photos-web-cli`](https://github.com/andrewfurman/google-photos-web-cli) at `/usr/local/bin/google-photos-web-cli`, signed in as the `phoneclaw` user from the signed-in `pc-chrome-google` Chrome (DevTools on `127.0.0.1:9233`). The session is saved in `/home/phoneclaw/.config/google-photos-web-cli/.env` (mode 0600).

`deploy/google-photos-keepalive.mjs` keeps it signed in, every 10 minutes (a copied Google sign-in stops working roughly 15-20 minutes after Chrome rotates its cookies, so a 6-hour check isn't enough): it runs `google-photos-web-cli auth status`, and only if that fails it reads the Google cookies from that Chrome, imports them with `auth cookies` from a private temp file that is deleted right away, and checks again. `--force` re-imports even when the session works. It prints no cookies.

```bash
sudo cp deploy/phoneclaw-google-photos-keepalive.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now phoneclaw-google-photos-keepalive.timer
sudo -u phoneclaw -H google-photos-web-cli auth status
sudo -u phoneclaw -H google-photos-web-cli search --person "Jane Doe" --limit 5
```

If Chrome itself is signed out, sign in to Google again through the noVNC desktop.

## Slack CLI (bridge-backed)

The EC2 bridge has `slackcli` installed at `/usr/local/bin/slackcli` and authenticated (browser-session tokens) to the CoverNode workspace under the `phoneclaw` user. The protected `phoneclaw slack ...` commands wire Slack reads and two-step-gated sends into the universal CLI.

Reads (no confirmation needed):

```bash
cd /opt/phoneclaw
export PHONECLAW_CLI_URL=http://127.0.0.1:8000
export CLI_BRIDGE_TOKEN=...   # already set for the service; export it in your shell

node bin/phoneclaw.mjs slack auth
node bin/phoneclaw.mjs slack conversations --json '{"limit":10}'
node bin/phoneclaw.mjs slack read --json '{"channel":"#all-covernode","limit":5}'
node bin/phoneclaw.mjs slack thread --json '{"channel":"#all-covernode","thread_ts":"1234567890.123456"}'
node bin/phoneclaw.mjs slack search --json '{"query":"deploy","limit":10}'
node bin/phoneclaw.mjs slack unread
node bin/phoneclaw.mjs slack user-info --json '{"user":"@andrew"}'
```

Safe send test to a DM with yourself (two-step preview → confirm):

```bash
cd /opt/phoneclaw
export PHONECLAW_CLI_URL=http://127.0.0.1:8000
export CLI_BRIDGE_TOKEN=...

# 1) Preview only — prints confirmation_id and does NOT send
PREVIEW_ID=$(node bin/phoneclaw.mjs slack send --json '{"to":"@andrew","text":"PhoneClaw Slack CLI test (#158)"}' | jq -r '.confirmation_id')
echo "Preview id: $PREVIEW_ID"

# 2) Confirm with the same content and that id — actually sends
node bin/phoneclaw.mjs slack send --json "{\"to\":\"@andrew\",\"text\":\"PhoneClaw Slack CLI test (#158)\",\"previewed\":true,\"confirmation_id\":\"$PREVIEW_ID\"}" --confirmed
```

Notes:
- The preview expires after ~2 minutes or if the content changes. Any change requires a new preview.
- The bridge invokes SlackCLI with `HOME=/home/phoneclaw`. Never print or log Slack tokens.

## PR And Merge Policy

All non-trivial changes should go through a pull request before merging to `main`.

Before merging a PR that changes agent behavior, tool schemas, tool endpoints, Twilio/ElevenLabs routing, or the EC2 bridge, run the most relevant automated ElevenLabs bot test. For RSS changes, run `npm run elevenlabs:rss:conversation:test`; for end-call behavior, run `npm run elevenlabs:end-call:test`; for Claude Code steering changes, run `npm run elevenlabs:claude-steering:test`; for GitHub, email, logging, search, or audio changes, run the matching `elevenlabs:*:test` script. After the test, review the resulting ElevenLabs transcript and bridge/Worker logs for tool errors, timeouts, or dropped media streams.

## Secret Handling

Do not commit:

- `.env`
- `.dev.vars`
- `wrangler.toml`
- `.wrangler/`
- provider API keys, auth tokens, recovery codes, account credentials, SSH keys, private feed URLs, or CLI auth files

Use `.env.example` and `cloudflare-worker/wrangler.example.toml` as templates only. Commit variable names, comments, and placeholders in the templates; put real values in your ignored `.env` or protected EC2 configuration files. The templates include the automated Twilio test settings. Never put account recovery codes in application configuration.
