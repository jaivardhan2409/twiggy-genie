# Twiggy Genie

**[Open the live demo](https://twiggy-genie-9121.onrender.com)** · [API health](https://twiggy-genie-9121.onrender.com/api/health) · [Model and catalogue settings](https://twiggy-genie-9121.onrender.com/api/meta) · [Get a test token](#get-a-test-token)

Choose **Try a demo order** and ask “A mild dinner under ₹350”. Pick a numbered dish and review the cart before confirming. Use sample details for the public demo.

| Live endpoint | How to use it |
|---|---|
| `https://twiggy-genie-9121.onrender.com/mcp` | Connect an MCP client over Streamable HTTP with a bearer token. |
| `https://twiggy-genie-9121.onrender.com/api/eval/token` | Send a JSON profile via POST to create a test user. |

Both endpoints require POST. Opening them in a browser tab sends a GET request. See the [MCP Inspector commands](#mcp-inspector) or [Cursor setup](#cursor).

Food ordering across six Indian cities, through a web chat or an MCP client. This project uses the [Twiggy Genie v1 dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) with 120 restaurants, 3,000 dishes and 40 sample intents. All payments and deliveries are simulated.

The TypeScript service hosts an Express commerce API, an authenticated Streamable HTTP MCP server and the React chat app. Genie is a client of the same MCP server. See [ARCHITECTURE.md](ARCHITECTURE.md) for data ownership, tool execution, confirmation logic and deployment limits.

## Run locally

Use Node.js 24 and npm. The default setup uses PGlite on disk in `.data/pg`. It needs no paid account.

```bash
npm ci
npm run build
npm start
```

Open [localhost:8787](http://localhost:8787). Choose **Try a demo order** for a fresh vegetarian profile in Bengaluru with a peanut allergy, or create an account to set your address, city, area, diet, allergens and budget. Each demo uses a new identity. Use sign-up for an account you can return to.

For development, `npm run dev` runs the web client at [localhost:5173](http://localhost:5173) with a proxy to the API. Alternatively, `docker compose up --build` starts the app and a local PostgreSQL instance. The Compose file binds the web port to loopback and uses local-only database credentials.

### Two-minute demo

Try “A mild dinner under ₹350” to browse choices. “What is on the menu?” shows eligible dishes at the current restaurant. Use “add option 1” to add it or “replace cart with option 1” to switch. Each change requires a new preview before approval.

1. Try “Something spicy under ₹300 in 30 minutes, no peanuts”. Expand the tool trace. Check the total, ETA and address on the preview.
2. Try “make it two”. If two portions exceed the cap, Genie keeps the earlier quantity. Try “show the preview, budget 700” followed by “make it two”.
3. Choose **Not yet** to decline. Use **Review order** to request a fresh preview. Approve it to see status changes in the chat and tracker. For a high-value test use a fresh Mumbai account and “order 10 paneer biryanis”. Two separate approvals are required above ₹2,000.
4. For a group, open **Invite friends to this order** in a nonempty cart. Create a link and open it with a different account in another browser profile. Add a dish, then check the host’s live cart. A stale preview cannot authorize the change.
5. Try “my usual” after a successful order. The app counts non-cancelled orders and filters suggestions against the current profile. For a swap, use a Chennai vegetarian profile, “order a paneer biryani”, “make it two”, then “swap the paneer for something less spicy”.

The interface also offers time-of-day suggestions in Indian time, selected Hinglish phrases such as “kuch teekha 300 ke andar” and “haan kar do”, and voice input with spoken replies in browsers that support speech recognition and synthesis. Voice availability depends on the browser, microphone permission and secure context.

## Run with local AI on macOS

Use Node.js 24. From the extracted project folder, run these commands.

```bash
brew install llama.cpp
npm ci
npm run build
npm run start:local
```

Open [Twiggy](http://127.0.0.1:8787). On first use the launcher downloads the [Qwen3 0.6B Q4_0 model](https://huggingface.co/ggml-org/Qwen3-0.6B-GGUF) to `$HOME/.cache/twiggy`. The 429 MB download is pinned to a revision and verified with SHA-256. Set `LLAMA_SERVER` to a custom executable or `TWIGGY_MODEL_FILE` to an existing copy of these exact weights. The launcher starts a private llama.cpp process on loopback with a temporary key. Stop both processes with Ctrl+C. Tested with llama.cpp b13685. The ZIP excludes the model and runtime.

In hybrid mode code recognizes the request and filters the catalogue. Qwen chooses a matching dish using a scoped `add_to_cart` tool. Edits, swaps, safety checks, approvals and tracking run in code. The model receives the current request and eligible dish options. No hosted provider is required. Run `npm run eval:local` for the full local model evaluation or `npm run eval:local -- --ids 1,5,9` for a short check. These commands set local model variables themselves and use exported environment settings, without reading a hosted provider key from `.env`.

## Configure another language model

Copy `.env.example` to `.env`. Set `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` for an OpenAI-compatible chat completions provider with streaming and tool calling. A local provider on localhost or 127.0.0.1 can omit the key. Use `LLM_MODE=agent` for full model planning, or `LLM_MODE=select` for constrained dish selection. Restart with `npm start`. Use `GET /api/meta` to inspect the selected model. Do not commit credentials. Configured providers receive chat and tool data, which may include addresses.

Without a configured provider the service uses a deterministic offline planner for common requests. It is useful for reproducible demos and has limited language coverage. Unrecognized foods, negations and ingredients may need rephrasing. The dataset has seven allergen labels and no cross-contact information. The project is a simulation, and cannot establish medical safety.

## Get a test token

Every call to `POST /api/eval/token` creates an isolated user. The response is a JSON object with a single `token` field. The bearer token lasts 24 hours.

```bash
BASE=https://twiggy-genie-9121.onrender.com
# For local testing, use BASE=http://localhost:8787 instead.
TOKEN=$(curl -fsS "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).token')
```

Accepted diets are `veg`, `jain`, `eggetarian` and `nonveg`. Cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Supported allergens are peanut, tree_nut, dairy, gluten, soy, egg and shellfish. Unknown profile allergens return HTTP 400. Detected unsupported allergy declarations in chat pause ordering across clients and invalidate old previews. A signed-in user can correct a mistaken report in Profile. External assistants must decline unrepresentable allergy requests. Budget is a default in whole rupees. Explicit request limits use `max_total` and `max_eta_minutes`.

For your own account, use **Connect assistant** to generate a 90-day token. Generating a new one retires the earlier assistant token. Copy the configuration while the dialog is open. Treat the token like a password.

### MCP Inspector

Run these commands in the same shell as the token request. The endpoint is `POST /mcp`. It requires an Authorization header and does not read browser cookies.

```bash
npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list --strict

npx -y @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call \
  --tool-name get_menu --tool-arg restaurant_id=R001
```

Local verification used MCP Inspector 2.20.0. It listed 11 tools and read 25 dishes from R001. The automated tests use the official TypeScript SDK client for the full checkout path.

### Cursor

Put the following configuration in `~/.cursor/mcp.json` and replace YOUR_TOKEN. For local testing, change the URL to `http://localhost:8787/mcp` and use a locally issued token.

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-9121.onrender.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

### Tool contract

| Tool | Main inputs | Result |
|---|---|---|
| search_restaurants | query, cuisine, veg_only, min_spice, max_spice, max_price, min_rating, max_eta_minutes, sort, limit, include_closed | Matching restaurants, safe dishes and reasons for partial matches |
| get_menu | restaurant_id | Full menu with orderability and blocked reasons |
| add_to_cart | dish_id, quantity, optional swap_dish_id or replace_cart | Updated cart |
| view_cart | None | Current lines, ETA, total and budget warning |
| update_cart_item | dish_id, quantity | Exact quantity, with zero for removal |
| preview_order | Optional request limits | Preview, delivery address, expiry and confirmation_id |
| place_order | confirmation_id | Order or second confirmation challenge |
| track_order | Optional order_id | Latest or selected order and history |
| cancel_order | order_id | Cancellation before preparation |
| get_order_history | None | Recent orders and usuals |
| get_profile | None | Current profile |

Search, menu, add, update and preview accept `diet` and `exclude_allergens` to narrow the profile. Cart writes and preview also accept `max_total` and `max_eta_minutes`. The server retains the tightest `max_total` from successful cart additions, quantity edits and previews. A new explicit budget in Genie can replace the cap. Checkout clears it. `get_profile` exposes `active_limit` and `allergy_hold`. Clients should forward diet, allergen and time limits on every relevant call. Tool errors use `isError` and an error code in JSON text. Search may return partial matches as suggestions. Obtain approval before substituting.

### Confirmation contract

A valid preview produces a short-lived, single-use ID bound to the user, basket, prices and delivery location. The server rejects forged, expired, reused, changed and cross-user IDs. A new preview supersedes the previous ID. The first placement attempt above either the saved budget or ₹2,000 consumes its ID and returns `SECOND_CONFIRMATION_REQUIRED` with a fresh ID in `error.confirmation_id`. Show the amount, wait for a second yes, then use the fresh ID. The browser agent enforces approval on a later turn. Other clients must collect human consent in their own UI.

### Commerce routes

| Method and path | Purpose |
|---|---|
| POST /api/auth/signup, /api/auth/login, /api/auth/logout | Browser sessions |
| GET or PUT /api/profile | Read profile or update with a browser session |
| POST /api/tokens/mcp | Mint an assistant token from a browser session |
| GET /api/restaurants, /api/restaurants/:id/menu | Search and menus |
| GET /api/cart, POST /api/cart/items, PUT /api/cart/items/:dishId | Read and edit cart |
| POST /api/orders/preview, POST /api/orders | Preview and place |
| GET /api/orders, GET /api/orders/:id, POST /api/orders/:id/cancel | Order history, status and cancellation |
| POST /api/groups, DELETE /api/groups, POST /api/groups/menu | Create or revoke an invite, view eligible dishes or contribute |
| POST /api/chat, GET /api/events | Stream replies and receive live cart and order updates |
| GET /api/health, GET /api/meta | Health and available settings |

## Tests and evaluations

```bash
npm run typecheck
npm test
npm run eval
npm run eval -- --ids 1,5,6
npm run eval -- --concurrency 1
```

The tests use in-memory PGlite by default. Set TEST_DATABASE_URL only for a disposable PostgreSQL instance. By default, the eval runner uses a separate in-memory database. It runs all 40 supplied rows through real HTTP, Genie and MCP with fresh identities. It checks actual dishes against the raw seed, validates previews against placed orders, checks safety and stated limits, and verifies that the final order history agrees with the streamed responses. Failed tasks produce a nonzero exit code.

### Hosted Groq evaluation

On 24 December 2026, the [live deployment](https://twiggy-genie-9121.onrender.com) passed **39 of 40 sample cases (97.5%)** with **zero detected constraint violations**. The hybrid planner used Groq’s `openai/gpt-oss-20b` for dish selection. The run completed 17 simulated orders and recorded 17 model calls. Mean chat time was 3.72 seconds per intent with 2.1 recorded tool calls per intent. The failed turn returned no final usage metrics. Provider cost was unavailable.

Case 2, a light Jain lunch in Mumbai, failed when the server could not reach the model. A [separate retry](evals/results/hosted-retry-2.md) passed. The original score includes the failure.

[Full report](evals/results/hosted-openai-gpt-oss-20b-hybrid.md) · [Per-case transcripts and timings](evals/results/hosted-openai-gpt-oss-20b-hybrid.json)

Run these commands from the project root after `npm ci`. Hosted runs create isolated test users and simulated orders on Render and consume provider quota. The server holds the model key. A full run replaces the local hosted reports. A filtered run prints its result without overwriting them.

```bash
npm run eval -- --hosted --concurrency 4
npm run eval -- --hosted --ids 2 --concurrency 1
```

### Local evaluation results

All 63 automated tests, the TypeScript check and the production frontend build passed on Node.js 24. The hybrid results predate the menu and meal browsing changes. Both runs below used one worker with local PGlite on 24 December 2026.

| Measure | Offline planner | Qwen3 0.6B hybrid |
|---|---:|---:|
| Sample tasks passed | 40/40 | 40/40 |
| Orders placed | 18 | 18 |
| Constraint violations detected | 0 | 0 |
| Mean tool calls per intent | 2.3 | 2.3 |
| Mean chat time per intent | 141 ms | 2,422 ms |
| Turn latency, median / p95 | 0.09 s / 0.17 s | 0.16 s / 6.59 s |
| Completed model calls | 0 | 18 |
| Mean tokens per intent | 0 | 201 |
| Model API charges per intent | $0 | $0 |

Reproduce with `npm run eval -- --concurrency 1` without provider credentials, or `npm run eval:local` with llama.cpp. The [offline report](evals/results/offline-planner-no-llm.md), [hybrid report](evals/results/qwen3-0.6b-q4-0-hybrid.md) and their JSON transcripts are in `evals/results`. The earlier [hybrid run](evals/results/initial-hybrid.md) scored 39/40 with zero detected violations. The model timed out on intent 9 while the test suite ran on the same machine. The standalone rerun with three inference threads passed. Latency depends on hardware and load.

The 40 rows contain 13 distinct requests across cities. Seventeen cases placed an order after one approval, one accepted a substitute after two approvals, six asked a question, eleven declined or suggested alternatives for safety, and five reported unavailable items or restaurants. Only dish selection needed a model in hybrid mode. The samples were visible during development. Hidden tasks and general conversation quality remain unmeasured.

- Intent 5 asks for ten paneer biryanis in Pune. The catalogue has none there. The harness explicitly requests ten Kadai Paneer instead and checks that ₹2,280 takes two approvals. This exceeds both the saved ₹400 budget and ₹2,000 threshold. An explicit ₹400 cap would block the add.
- “Spice House 7” does not exist. R007 is Dosa Junction 7. Separate tests cover all eight injected descriptions.
- The judge uses text and structured checks, including a spice ceiling of two for “light”. Latency includes all chat requests through their final streamed events and excludes profile creation and judge reads. Tool calls include attempts. Local cost excludes electricity and hardware. Set `LLM_PRICE_IN` and `LLM_PRICE_OUT` to current per-million token rates when running a provider locally. The --hosted flag reports cost as unavailable. Missing rates or missing usage yield unknown cost.

### Walkthrough case

A regression check exposed a failure beyond the sample set. The old confirmation parser treated “yes if it is below 150” and “okay never mind” as approvals because it matched only the opening words. The new parser matches the whole message and invalidates pending consent on a non-approval turn. Tests also cover a malicious planner, cart edits restored to the original contents, an expired ID, simultaneous submissions, and a friend changing the basket after preview.

## Deployment

The [live app](https://twiggy-genie-9121.onrender.com) runs on Render with Neon PostgreSQL. Groq hosts `openai/gpt-oss-20b` in hybrid mode for dish selection. The application enforces diet, allergy, budget and checkout rules.

The default local service binds to 127.0.0.1. The supplied Docker image sets HOST=0.0.0.0 inside the container. Compose publishes its port only on loopback. For a managed service without Docker, set HOST=0.0.0.0 when you are ready to expose it.

The Dockerfile builds the React application and starts one Node process. Use a host with a persistent PostgreSQL database, HTTPS and support for streaming responses. Configure DATABASE_URL, PORT, TRUST_PROXY for the actual proxy count, and optional language-model variables. Keep EVAL_TOKENS=on during automated judging. Switching it off also disables the demo user button. Use /api/health for health checks. The default simulator spends eight seconds in each initial state and two seconds per simulated minute thereafter. Change SIM_STAGE_SECONDS and SIM_SECONDS_PER_MINUTE to adjust it.

For a fresh deployment, validate the public URL with the Inspector commands above, replacing BASE with the deployed HTTPS origin. The event bus and per-user chat lock are local to one process. For more detail, see [the architecture notes](ARCHITECTURE.md).
