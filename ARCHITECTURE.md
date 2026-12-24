# How Twiggy Genie handles an order

The application runs as one Node service. Express serves the compiled React client, the commerce API, and the Streamable HTTP MCP endpoint. Genie connects over HTTP using the official MCP client. It cannot place an order through a private shortcut.

```mermaid
flowchart TD
  Browser[React web app] -->|Cookie| Web[Express API]
  Web -->|Chat stream| Genie[Genie agent]
  Genie <-->|Tool choices| Planner[Full model, hybrid or offline planner]
  External[External MCP client] -->|Bearer token| MCP[POST /mcp]
  Genie -->|Loopback HTTP| MCP
  MCP --> Commerce[Catalogue and commerce]
  Web --> Commerce
  Commerce --> DB[(Postgres or PGlite)]
  Simulator[Order simulator] --> DB
  Simulator --> Events[Per-user events]
  Commerce --> Events
  Events -->|SSE| Browser
```

## Data and ownership

- The seed transaction loads the provided JSON into restaurants and dishes using the original IDs. The catalogue is read into memory once per boot. Changing a seed file alone does not refresh an existing database.
- Each account has one profile and one active cart. A cart line is keyed by user and dish. Orders store immutable item prices and a delivery address snapshot along with mutable status, history and the next scheduled transition.
- Passwords use scrypt with random salts. Session and assistant tokens are random, stored as hashes, revocable and time-limited. The browser uses an HTTP-only cookie. Profile edits and assistant-token issuance require a browser session. New test identities are isolated from account sign-ups.
- Each MCP request validates a bearer token and constructs a stateless SDK server bound to that account. The model cannot select the acting user. Conversations, order lookups and cancellations are scoped to the authenticated owner.
- The commerce service locks the account row and reads the current profile inside cart and checkout transactions. This serializes concurrent edits across clients. SQL parameters carry data. Input and output Zod schemas define the MCP contract.

## How Genie decides

A named dish, cuisine, price, or spice preference provides a search target. An empty cart and “make it two” leaves the target unknown, so the offline planner asks one question. With a single dish it sets the quantity. With multiple lines it asks which dish to edit, remembers the request for one follow-up, and accepts a unique name fragment or position if the cart lines still match. A swap searches first, then changes both lines in one transaction. If the replacement fails, the original cart survives.

In local hybrid mode, the rule-based planner searches through MCP, then sends Qwen the request and up to six eligible choices. It prefers options within the saved budget. The single allowed tool is add_to_cart with an enumerated dish ID. Code rejects unlisted IDs or multiple calls, rebuilds all other arguments from the plan, and invokes MCP. A timeout stops that selection. The model cannot issue checkout calls in this mode. Metrics count completed model requests separately from planning steps.

The full model planner receives tool definitions, a current cart summary, and recent turns. Each turn is bounded to 12 planning steps. The offline planner uses catalogue vocabulary and English and Hinglish patterns. It exercises the same tool transport. Free-form language, unsupported ingredients and arbitrary substitutions are outside its coverage. An assistant outside Genie is responsible for interpreting its own chat.

Diet and allergen restrictions from the profile are always enforced. Recognized dietary restrictions in chat can only narrow the choices. A stated total or ETA binds adds, quantity edits and previews through checkout. An explicit new limit replaces the old one. An explicit chat spending limit is stored on the account before model execution. Successful cart writes and previews may tighten the amount. A second client cannot remove that limit by omitting the field or sending a higher value. Checkout clears it. A saved default budget is a separate threshold for requiring a second approval.

When Genie detects an unverified allergy, it stores a hold on the account and expires pending confirmation IDs before planning. Commerce refuses additions, quantity increases, previews, checkout and group participation. Removal and order tracking remain available. Only a browser session can explicitly correct a mistaken declaration on the profile. Recognizing free-form allergy text is heuristic. Clients must submit known allergies as structured profile data and decline orders when they cannot represent a restriction.

Restaurant descriptions use a template derived from city and cuisine. Free text from the description column is never included in results, even if no known attack wording appears. Dish and restaurant labels also pass text checks in catalogue cards. The raw dataset contains eight injected descriptions. The supplied allergen labels define what the simulator can verify. It has no kitchen or cross-contact data.

## Why the confirmation ID lives in code

A model can misread a request, try the same tool twice, or respond to text from a menu. The transaction checks evidence that an exact basket was previewed. Genie separately checks that the next message approves that preview.

```mermaid
flowchart TD
  Edit[Cart edit] --> Preview[Validate and preview]
  Preview --> Wait[Await approval]
  Wait -->|Decline or change| Edit
  Wait -->|Clear yes| Validate[Lock user and validate ID]
  Validate -->|Invalid or stale| Preview
  Validate -->|Within both thresholds| Commit[Commit order once]
  Validate -->|Over budget or above ₹2,000| Second[Consume ID and issue stage two]
  Second -->|New yes| Recheck[Recheck basket and stage two ID]
  Recheck -->|Valid| Commit
  Recheck -->|Stale| Preview
```

1. Preview validates the restaurant, cart, diet, allergens, and stated limits. It expires earlier pending IDs and records a random ID with a ten-minute TTL, the account, the stage and a fingerprint of both budget settings, the delivery location and sorted dish IDs, quantities and prices.
2. Any successful cart mutation invalidates pending fingerprints, even if the user later restores the same quantities. A new address also changes the fingerprint.
3. Genie will only submit the ID it stored after a preview on the preceding turn. It checks the entire approval message. A change, refusal, or condition clears the pending approval. Direct MCP clients must obtain consent in their own interface. The server cannot observe a third-party conversation.
4. Placement locks the account and checks owner, expiry, prior use, basket, current profile and restaurant. Above the saved budget or ₹2,000 the first attempt consumes its ID and commits a second ID before returning SECOND_CONFIRMATION_REQUIRED. The second attempt undergoes the same checks. An order insert, token consumption, clearing the cart and ending the group link commit together.

## Groups and live delivery

The host starts an invite from a nonempty cart. A random secret in the URL fragment is posted in a JSON body and stored as a hash. A signed-in guest sees the intersection of the guest and host diet and allergen profiles for the selected restaurant. Guests can add one eligible portion per request. They cannot see the host address, token, order or cart through the link. The host can rotate or revoke the link. It expires in 30 minutes or when the cart empties, gets replaced, changes restaurants or checks out. The shared menu checks each contributor individually. It does not certify the entire basket for every guest.

Preparation runs in parallel, so ETA is the longest dish prep time plus the ceiling of three minutes per straight-line kilometre, with a one-minute travel minimum. Area coordinates approximate the destination. The dataset's is_open flag is authoritative.

The simulator checks due orders every second and on tracking requests. It advances from PLACED through ACCEPTED, PREPARING and OUT_FOR_DELIVERY to DELIVERED. Only the first two states allow cancellation. Conditional updates prevent a racing tick from reviving a cancelled order. Persisted deadlines allow catch-up after restart. Cart and order changes are pushed over a separate authenticated event stream. A single service instance owns the event bus.

## Running beyond the demo

Use HTTPS, a persistent database, one service instance and a proxy that allows unbuffered SSE. Keep the evaluation endpoint enabled for judging only. Protect the model API key and set provider limits. Review stored conversation retention and provider data handling before processing real addresses. A multi-instance deployment would need shared rate limiting, conversation coordination and event delivery. This project simulates delivery and charges no money.
