# finn-mcp

MCP server (stdio) for [FINN Torget](https://www.finn.no/recommerce/forsale/search), the Norwegian second-hand marketplace on finn.no, part of Vend. Search Torget, read listings, check what things sell for, and manage your own ads: list them, see their statistics, mark as sold, hide, show again, delete, edit title, description and price, and draft and publish new ads.

Ported from [thrugz/dba-mcp](https://github.com/thrugz/dba-mcp). DBA.dk runs on FINN's own "recommerce" platform, so the endpoints are the same; what changed is the host, the language (Norwegian labels, conditions and accessory words), NOK, Oslo time, BankID, and FINN's image CDN.

FINN has no public API for Torget. This uses the same endpoints FINN's own web pages call, for one person, on demand. FINN's terms do not allow systematic data collection, so there is no background polling, requests are serialised with at least 1.5 s between them, and search results are cached for 5 minutes.

## Install

```sh
cd finn-mcp
npm install
npm run build
```

## Log in (only needed for your own ads)

```sh
node dist/index.js login
```

Your browser (Chrome, Brave, Edge, Vivaldi or Chromium, whichever is installed; on Linux or Windows set `FINN_MCP_BROWSER`) opens on FINN's login page with a fresh, throwaway profile. Log in as you usually do. When FINN shows you as logged in, the session cookies are saved encrypted (AES-256-GCM) in `~/.config/finn-mcp/session.enc`, the key is in the macOS Keychain (item `finn-mcp` / `session-key`) or a 0600 key file elsewhere, and the browser closes. Nothing is typed for you and no password is stored.

`node dist/index.js status` checks the session; `node dist/index.js logout` deletes it. When FINN ends the session, the tools say so and you run `login` again.

Search, listings and price checks work without logging in.

## Register with Claude Code

```sh
claude mcp add finn -- node /path/to/finn-mcp/dist/index.js
```

With the write tools:

```sh
claude mcp add finn -e FINN_ENABLE_WRITE=1 -- node /path/to/finn-mcp/dist/index.js
```

For Claude Desktop, add the same command to `claude_desktop_config.json` under `mcpServers`.

## Tools

| Tool | What it does | Login |
| --- | --- | --- |
| `finn_search` | Search Torget: text, category, price range, condition, private/dealer, for sale/give away/wanted, county, municipality or district, new today, Fiks ferdig only, sort (relevance, newest, price) | no |
| `finn_get_listing` | One listing in full: price, Fiks ferdig and its shipping line, condition and attributes, the seller's description, place, category, last edited, images. Takes a FINN code or URL (old `finnkode=` URLs too) | no |
| `finn_filters` | Look up category, location, brand and condition values (with hit counts) for `finn_search` | no |
| `finn_price_check` | Median, middle half and range of asking prices for comparable listings, with examples. Leaves out straps, covers, chargers and wanted ads; `mustContain` keeps it to one model | no |
| `finn_my_ads` | Your ads by status: active, drafts, expired, ended, or all | yes |
| `finn_my_ad` | One of your ads: full text, price, dates, statistics, allowed actions | yes |
| `finn_messages` | Your conversations grouped by ad: who (BankID verified, rating), last message, unread count | yes |
| `finn_conversation` | One conversation in full, oldest first (does not mark it read) | yes |
| `finn_send_message` | Reply in a conversation (write) | yes |
| `finn_ad_action` | Mark as sold, undo sold, hide from search, show again, delete (write) | yes |
| `finn_edit_ad` | Change title, description or price (write) | yes |
| `finn_draft_ad` | Start or change a private draft of a new ad: title, description, price or give away, category, the category's own fields (brand, condition, ...), images from local files or a folder, postcode. Returns FINN's check and the fields with their allowed values (write, draft only) | yes |
| `finn_publish_ad` | Publish a draft exactly as stored, through FINN's whole flow: delivery (pick-up only by default, or Fiks ferdig shipping with a package size; the buyer pays the freight), then the free package. Never buys a paid package or extra (write) | yes |

Skill: [`skills/finn-sell`](skills/finn-sell/SKILL.md) is the full selling workflow for Claude: what are you selling, add photos (it reads them), researched price, Norwegian ad, draft, publish after your yes. Copy the folder to `~/.claude/skills/finn-sell` (Claude Code) or upload it as a skill in Claude. The same flow, shorter, is the MCP prompt `sell_item`.

Write tools are registered only with `FINN_ENABLE_WRITE=1`. `finn_draft_ad` saves a private draft (only you see it; delete it with `finn_ad_action`). The others always preview first: without `confirm: true` they show exactly what will change or be sent (for edits, FINN's own validation runs as a dry run) and change nothing. The server tells the client to set `confirm` only after you said yes to that exact change.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `FINN_ENABLE_WRITE=1` | off | Register the write tools |
| `FINN_MCP_DIR` | `~/.config/finn-mcp` | Where `session.enc` lives |
| `FINN_MCP_KEY` | Keychain item `finn-mcp`/`session-key` (macOS), else a `key` file, created on first login | Session encryption key, 64 hex chars |
| `FINN_MCP_NO_KEYCHAIN=1` | | Use a `key` file (0600) instead of the Keychain |
| `FINN_MCP_BROWSER` | first found of Chrome, Brave, Edge, Vivaldi, Chromium (macOS) | Path to the browser executable `login` opens |

## Status of the parts

Verified by tests (31, `npm test`): listing page parsing against a FINN-shaped page, search parameter mapping, Norwegian number and Oslo date formatting, price statistics, the cookie jar and encrypted session file, the CSRF-protected ad actions, expired-login detection, the statistics parser, the messages list, conversation and send payload, and the new-ad steps (draft, image upload, publish payload, category fields, delivery, free package).

Verified live on finn.no (10/12 2026, no login): the search API with its filters (category, county/municipality/district, condition 1 to 5, private/dealer, trade type, Fiks ferdig, new today) and sorts, `finn_filters` values, listing pages (title, price, Fiks ferdig line, attributes, description, place, category, last edited, images), and price checks. The category ids are the same as on DBA (e.g. `2.93.3215.43` is Bærbar PC on FINN and Bærbare computere on DBA).

Not yet verified on finn.no: everything behind the login. Every account path this uses (`/my-items`, `/my-items/api/*`, `/recommerce/create/*`, `/create-item/start`, `/recommerce/statistics/*`, `/recommerce/delivery/*`, `/recommerce/choose-products`, `/messages/api/*`) answers on finn.no and asks for login, and the delivery API's parameter is even called `finnkode`. The request shapes were mapped on DBA.dk, the same platform, and are unchanged. Expect small differences, for example in the package step: if FINN offers no free package for an ad, `finn_publish_ad` buys nothing and stops. Run `finn-mcp login` and `status` first, then try the write tools on an ad you don't mind, and check the result on finn.no.

See [docs/DESIGN.md](docs/DESIGN.md) for the endpoints and decisions.

## Licence

MIT, see [LICENSE](LICENSE) (copyright of the original dba-mcp author is kept). Not affiliated with FINN, DBA or Vend. Use it for your own account, lightly, and within FINN's terms.
