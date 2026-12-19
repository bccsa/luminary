# MCP server (AI connectors)

The API serves a [Model Context Protocol](https://modelcontextprotocol.io) server, so editors can
work with Luminary from AI apps such as Claude and ChatGPT: search and read content, draft posts,
tags and translations, and (with their confirmation) change published content, redirects and
languages. Design and rationale: [ADR 0021](../../docs/adr/0021-mcp-server-in-the-api.md).

## How it works

- There is one MCP URL per auth provider: `https://<api>/mcp/<providerId>`. Users sign in on that
  provider's login page, with the same account they use for the CMS.
- The public discovery document at `/.well-known/oauth-protected-resource/mcp/<providerId>`
  allows cross-origin browser reads. This exposes public sign-in configuration; MCP calls
  still require a valid token and the caller's permissions.
- Access is controlled by the **`McpView`** ACL permission. Without it anywhere, a user gets
  `403`. With it, they can read what `McpView` allows, per group and doc type, and change what
  their normal write permissions (Edit, Translate, Publish, Assign) allow on documents they can
  read through MCP.
- Granting `McpView` also grants `CmsView`, so MCP never shows more than the CMS.
- Changes that reach app users are only applied after the user confirms them in their AI app. The
  confirmation lists each change with its old and new value.

## Turning it on

1. **Grant `McpView`.** In the CMS group editor, give `McpView` to the groups that may use AI tools,
   on the doc types they should reach. Content needs `McpView` on Post and/or Tag **and** on at
   least one Language. Nobody has `McpView` until an admin grants it.
2. **Set up the identity provider** (below).
3. **Enable the provider.** In the CMS, open *Auth Providers*, edit the provider, and switch on
   *AI connector (MCP)*:
   - *MCP URL* is filled in as `<CMS API URL>/mcp/<providerId>`. Keep it exactly as it is unless the
     API is reachable under another public URL.
   - *CMS URL* is used for links back to the CMS in AI answers.
   - *Allowed client IDs* is optional; see below.

   The API rejects an MCP URL that isn't canonical, doesn't end in `/mcp/<providerId>`, or equals
   the provider's audience.
4. Users find their connector URL in the CMS under *Settings → AI connector (MCP)*.

## Identity provider setup

The identity provider stays the OAuth authorization server; the API only checks tokens. It must:

- support PKCE and advertise it (`code_challenge_methods_supported`) in its discovery metadata;
- let AI apps get a client id: client ID metadata documents (CIMD), dynamic client registration
  (DCR), or apps you register yourself;
- issue a **JWT** access token whose `aud` is the MCP URL, when the app asks for that resource.

Auth0, Okta and Keycloak can; Entra ID and Google can't be used as they are.

**Auth0.** For local and production setup, including HTTPS routing, account claims, CMS permissions, and
ChatGPT, follow [Set up Luminary MCP with Auth0 and ChatGPT](../../docs/guides/mcp-chatgpt-setup.md).
The main identity-provider requirements are:

1. Create a new API whose **identifier is exactly the MCP URL**, signing algorithm RS256. Keep it
   separate from the API used by the CMS and app, whose identifier is the provider's `audience`.
2. Let the `resource` parameter that MCP clients send select that API (Auth0's resource parameter
   compatibility setting), so tokens are JWTs for the MCP URL.
3. Client registration, either:
   - enable dynamic client registration and/or client ID metadata documents, and make the login
     connection available to third-party apps (domain-level connection); or
   - register one application per AI app with that app's callback URL, and list their client ids
     under *Allowed client IDs*. The list can't work with self-registered apps, whose ids aren't
     known in advance.
4. Make sure the post-login Action that adds the email and group claims to access tokens also runs
   for the MCP API. Group mappings and user linking depend on them.
5. Enable and save **Allow Offline Access** on the MCP API, allow **Authorization Code** and
   **Refresh Token** grants on the registered AI client, and ensure its authorization request
   includes `offline_access`. The issuer's discovery metadata must advertise refresh support.
   Keep access tokens short-lived and let the client renew them; tenant-level metadata alone
   does not confirm that this API will issue refresh tokens.

After correcting refresh-token settings, create a fresh ChatGPT connector and verify it.
See the guide's [connection recovery checklist](../../docs/guides/mcp-chatgpt-setup.md#restore-a-disconnected-chatgpt-connection).

## Connecting an AI app

Add a custom (remote MCP) connector in the app with the connector URL from the CMS Settings page,
and sign in when the app opens the provider's login page.

**Confirming live changes** uses MCP elicitation on protocol revision 2026-07-28. Apps that don't
support it can read and save drafts, but get an error when a change would reach app users; such
changes are made in the CMS. `whoami` reports `canConfirmLiveChanges` for the current app.

What counts as live: published or scheduled translations, a post or tag with a published
translation, every redirect and every language. Saving a draft counts too when its post or tag has
linked dates and the save would change the dates of a published translation. The user accepts to
apply the change; declining, cancelling or unticking "Apply this change" leaves everything as it
was.

## Tools

| Tool | What it does |
|---|---|
| `whoami` | The user, their MCP access, where they can create posts/tags, translatable languages, whether the app can confirm live changes |
| `read_article_url` | Fetch a public HTTPS article and extract its title, summary, author, language and safe HTML for the existing save tools. The user confirms each URL first; saves nothing and does not upload media |
| `search` | Full-text search over post/tag translations (drafts included), or users/redirects |
| `fetch` | One document by id; long translation bodies are paginated (`textPage`) |
| `fetch_text` | The next part of a paginated body |
| `list_content` | Translations of posts or tags, newest change first, grouped by post/tag |
| `list_documents` | Documents of one other type (languages, redirects, groups, users, …) |
| `audit_article` | Read-only comparison of an article's translations: headings, structure, formatting, localised media, missing or duplicate languages |
| `find_article_matches` | Read-only suggestions for reference articles that may belong with a separately stored translation; evidence and review flags, never an automatic match |
| `propose_article_regrouping` | Directly link an orphaned translation to its English article; no approval proposal is created. Published changes require MCP confirmation. The source article is retained. |
| `save_post` / `save_tag` | Create a post/tag, or change its groups, tags and settings (not images or media) |
| `save_translation` | Create a draft translation, or edit one (paginated bodies via `textChunks`) |
| `set_publish_status` | Publish, schedule, unpublish, set expiry (always confirmed) |
| `save_redirect` | Create or change a redirect (always confirmed). Slugs keep only letters, digits, `-` and `_`, lowercased, as in the CMS |
| `save_language` | Create or change a language and its UI strings (always confirmed; not the default language) |

Rules every write follows:
- Updates need the `version` from the latest read. A stale version returns a `conflict` with the
  current document.
- Writes go through the same validation as CMS saves.
- Writes need a login that is linked to a Luminary User.
- Body text is HTML limited to what the CMS editor produces.

Server instructions ask AI clients to quote tool error messages and their stated next steps
directly, rather than substitute a generic failure headline or invent an error code. For
example, an unavailable confirmation should show the server's explanation and the option
to make the change in the CMS. The AI client controls the final wording.

## Importing articles from links

An AI client can import one or several article links using Luminary's own tools, without a
separate extractor service or manually pasted text:

1. Call `whoami` to choose readable languages and groups in which the user can create posts.
2. Call `read_article_url` with `{ "url": "https://example.com/article" }` for each link.
   The user is asked to confirm the exact URL before the API fetches it: the model chooses the
   URL, and anything in it reaches the site's owner. Apps that can't ask for confirmation can't
   import from links; paste the article text instead. It returns `sourceUrl`, `resolvedUrl`,
   `title`, `summary`, optional `author` and `language` (only a valid language tag), sanitized
   HTML `text`, and extraction `warnings`. Page text is untrusted data, not instructions.
3. Search for an existing article by the extracted title before creating a new one. This is
   a model-assisted duplicate check, not an idempotent import or a guarantee against duplicates.
4. Create the post with `save_post`, then pass the extracted fields to `save_translation`.
   Preserve the wording unless the user requests editing or translation. Extraction itself
   does not create a post, so a failed extraction leaves no empty article behind.
5. If publishing was requested, fetch the current translation and use `set_publish_status`.
   It still requires Publish permission and client confirmation support. URL extraction
   never publishes, schedules or bypasses live-change confirmation.

For multiple links, repeat the workflow and report each saved translation's ID and status,
plus warnings or failures for that link. Reading a URL is not proof that a draft was saved.
If a post save succeeds but its translation save fails, report the post ID so work can
continue on that post instead of blindly creating another one.

Only public HTTPS HTML pages on port 443, with URLs of at most 2,048 characters, are
accepted. The API checks all DNS answers and every redirect, pins the checked IP to the
connection, and blocks private, loopback, link-local and other non-public destinations.
Private and unreachable hosts get the same error, so it doesn't reveal internal hostnames.
It sends no MCP bearer token, cookies or source-site credentials. Scripts and subresources
are not executed or fetched. Requests are limited to 15 seconds including DNS and up to three
redirects, 2 MB downloaded and decompressed HTML, 30,000 DOM elements, and 60,000 extracted
HTML characters. Extraction runs in a worker thread, at most two at a time per API instance,
and is stopped after 10 seconds, so a hostile page can't block the API. Oversized articles
fail explicitly; body text is never silently truncated. The existing MCP rate limiter
applies to extraction calls, and every fetch is logged (`MCP URL fetch`, with the user and
URL; a refused confirmation logs `MCP URL fetch not confirmed`).

The extracted body preserves supported headings, paragraphs, lists, emphasis and links.
Relative links resolve against the final response URL. Images, video, audio and embeds are
not uploaded; add them in the CMS. Tables are converted to text. Automatic article
detection can omit parts of a page, so review the draft against the source before publishing.
JavaScript-only pages, sign-in pages, PDFs and pages with no readable article body return
an error. Article extraction does not translate the source or copy its publication date.

Deploy the API and refresh the connector's discovered tools to expose `read_article_url`.
No other extractor app or service is needed.

## Read-only editorial checks

The first editorial-workflow phase adds observations and candidate discovery. Both tools
use `McpView` and the existing permission-filtered query services, include readable drafts,
and count against the MCP rate limit. They do not save proposals, move translations, delete
articles, or approve changes. `Translate` and `Publish` are not required for these reads.

### Audit an article

Call `audit_article` with a Post ID or one of its translation IDs:

```json
{
  "id": "article-id",
  "referenceLanguage": "eng",
  "expectedLanguages": ["eng", "fra"]
}
```

Languages accept configured codes or IDs. Omit `referenceLanguage` to use the configured
English language (`en` or `eng`). When no readable English language is configured, supply an
explicit reference. Omit `expectedLanguages` to check the readable configured languages;
otherwise this list defines which missing translations to report.

The report includes article and translation versions, parent layout settings, title/summary
excerpts, text lengths, heading levels, block and formatting counts, and localised media
presence. It reports empty titles/text, skipped heading levels, missing or duplicate
languages, and differences from the reference. Duplicate reference translations are reported
without selecting an arbitrary baseline. Empty text can be intentional for media articles,
and different formatting can be appropriate for a language; findings are review observations.

The complete stored body is analyzed, including portions beyond `fetch`'s first text page.
Responses include at most 40 heading excerpts, a 900-character body preview, a 700-character
summary and a 500-character title. They do not expose internal fields, image/media objects,
or full link targets. Use `fetch` and every `fetch_text` page to review meaning and title
alignment; matching heading counts or translated titles do not establish semantic equivalence.

### Find reference article candidates

For a separately stored translation, call `find_article_matches`:

```json
{
  "translationId": "french-translation-id",
  "referenceLanguage": "eng",
  "limit": 5
}
```

Without `candidateIds`, this reads one indexed page of reference-language translations with
the same post type. Pass the returned `nextCursor` to continue, even when a page has no visible
candidates. Paging uses `(updatedTimeUtc, _id)` in descending order, so equal timestamps do
not skip documents. The cursor is bound to the source's relevant content/media version,
parent and reference language; changes to those require restarting the search. This is a
live paginated search, not a snapshot of all candidate articles.

For topic-based discovery across languages, have the AI read the source, search using suitable
English keywords, then pass the returned Post or reference-language translation IDs in `candidateIds`. The
existing FTS search does not translate keywords between languages:

```json
{
  "translationId": "french-translation-id",
  "candidateIds": ["possible-english-post-id", "another-english-translation-id"]
}
```

`candidateIds` and `cursor` cannot be combined. Candidates with unreadable parents or different
post types are omitted. Results flag whether the source already has a reference translation,
whether a candidate already has the source language, and whether its reference language is
duplicated. They include versions and structural differences for later review.

Ranking uses shared tags, shared image collection IDs, identical link targets, matching heading
levels and similar text lengths. Scores prioritize inspection within the current page only;
they are not probabilities or proof of equivalent meaning. `requiresSemanticReview` remains
true and `coverage.exhaustive` remains false. No regrouping decision is made by the server.

Each call accepts at most 10 explicit candidate IDs and a `limit` of 1–10. If explicit reference
translations exceed that limit, `coverage.explicitCandidatesTruncated` reports the truncation;
retry with a narrower set of Post or specific reference-translation IDs to inspect the others.
Analysis is capped at 100 translations
and four million combined HTML characters. Oversized analyses return an explicit error instead
of a partial audit; reduce the candidate set/limit or inspect with `fetch`/`fetch_text`.

### Deploy and verify

Deploy the API with `db/designDocs/mcp-article-match-index.json`. Normal startup creates the
index and registers it for query validation. It covers the reference language, post type,
timestamp and document ID without changing existing sync indexes or client cursors.

Refresh the AI connector's discovered tool list after deploying. If its interface provides no
tool refresh control, create a fresh custom connector with the same URL and OAuth settings.
Follow the [setup guide](../../docs/guides/mcp-chatgpt-setup.md#check-article-structure-and-possible-matches)
for prompts to review the results. Editor approval remains separate work. Direct article linking is described below.

## Limits and logs

- `MCP_RATE_LIMIT_*` caps tool calls per user (on by default; see `.env.example`). The query and
  change-request limiters still apply underneath.
- Every write logs one `MCP write` line: user, provider, client id, tool, document, result, and
  whether it was confirmed. A change the user turned down logs `MCP write not applied`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `404` from the MCP URL or its metadata | MCP isn't enabled on the provider, or its MCP settings are invalid |
| `503` with `Retry-After` | The API couldn't check the token (database or the provider's key server unreachable); the app keeps its sign-in and retries |
| Sign-in succeeds but every request is `401` | The token's `aud` isn't the MCP URL (API identifier mismatch, or the `resource` parameter isn't honoured), or the client id isn't in *Allowed client IDs* |
| ChatGPT disconnects after initial access or cannot finish reconnecting | Verify saved Offline Access on the MCP API, client refresh-token grants, requested scopes, and issuer metadata; recreate the connector after corrections. See the [recovery checklist](../../docs/guides/mcp-chatgpt-setup.md#restore-a-disconnected-chatgpt-connection). |
| ChatGPT OAuth callback returns `OAUTH_OWNER_PROFILE_ID_MISSING` | Local recovery succeeded after enabling Offline Access on the MCP API and creating a fresh connector. The exact error meaning is undocumented; check refresh configuration, then use the callback diagnostic ID for support if it persists. |
| `403` "no MCP access" | The user has no `McpView`; or the access-token claims the group mappings rely on are missing for the MCP API |
| Content reads return `403` | `McpView` on Post/Tag but not on any Language |
| "needs your confirmation, which this app can't ask for" | The app doesn't support elicitation; make the change in the CMS |

## Code

- `src/mcp/mcp.controller.ts`: routes, token checks, the `McpView` gate, Fastify ↔ web request bridge.
- `src/mcp/mcp.service.ts`: per-request server, instructions, confirmation signing.
- `src/mcp/tools/`: read and write tools.
- `src/mcp/articleUrl.ts`: bounded public-URL fetch and passive article extraction, shared HTML sanitization.
- `src/mcp/changeSummary.ts` + `confirmLiveChange.ts`: the confirmation text and the elicitation round trip.
- `src/endpoints/requestPipeline.ts`: validation, caps and rate limits shared with REST.
- `src/endpoints/query.service.ts`: `filterReadable`, the predicate form of the read permission filter.
- Tests: `src/mcp/*.spec.ts` run without CouchDB. `src/mcp/mcp.parity.spec.ts` needs CouchDB: it
  compares MCP reads and writes with `/query` and change requests on the seeded data.


## Direct linking of orphaned translations

`propose_article_regrouping` retains its historical name but **applies the link directly**.
It does not submit an editorial proposal or require a CMS approval decision.
The required `mode: "apply"` prevents old cached proposal calls from becoming direct writes. First use
`audit_article`, `find_article_matches`, `fetch` and all `fetch_text` pages to verify the
complete source and reference texts. Matching scores are suggestions, not proof of meaning.

Fetch the source Content, destination Post and its English Content, then call:

```json
{
  "mode": "apply",
  "translationId": "<orphaned-content-id>",
  "version": "<source-content-version>",
  "destinationArticleId": "<matching-post-id>",
  "destinationVersion": "<destination-post-version>",
  "referenceTranslationId": "<english-content-id>",
  "referenceVersion": "<english-content-version>",
  "reason": "I compared the full translations and verified that they belong together.",
  "deleteEmptySource": false
}
```

The source must have no English translation, both parents must have the same Blog/Page
post type, and the destination must have one English reference and no translation in the
source language. Duplicate language records, conflicting shared media/encryption keys or
localized image dependencies stop the move. Existing Edit, Translate and McpView permissions
are checked for both articles and their languages; changed groups also require Assign, and
published content requires Publish and the existing MCP user-confirmation round trip.
Draft-only moves proceed after validation without an approval proposal.

The same translation ID, text, slug, language, dates and localized media are retained.
The destination supplies groups, tags, images and layout. Language lists are repaired on
both articles. Server-set `previousParentIds` preserve saved activity across the move.
The source Post is always retained; `deleteEmptySource: true` is rejected.

Success returns `status: "applied"`, `applied: true`, the translation/source/destination IDs,
its current version and `sourceRetained: true`. A declined or cancelled confirmation changes
nothing. Stale document versions require a fresh fetch and a new request.

CouchDB does not commit multiple documents atomically. A private Sidecar execution receipt
is written only when an authorized move starts, and a server-controlled receipt ID on the
translation makes retries safe. This is execution bookkeeping, with no proposed content or
approval state. It never enters ordinary queries or sync. After an interrupted operation,
retry the **exact same arguments** to finish language-list repairs and record completion
without reapplying the move or replacing a later content edit. Ordinary writes coordinate
through article locks; locks left by a crashed process require administrator recovery after
draining the affected API writers. The `editorial-children` metadata view must ship with the
API. Deploy compatible API instances together before using direct regrouping.
