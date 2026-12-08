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
| `propose_translation_change` | Store a pending translation edit and reason for editor review; leaves article content unchanged |
| `propose_article_regrouping` | Propose moving an orphaned translation to its matching English article, with optional safe empty-parent cleanup; CMS approval required |
| `get_change_proposal` | Inspect a proposal, its before/after values and whether its source has changed; large bodies are paged |
| `list_change_proposals` | List proposals visible through the current provider, article and language permissions |
| `save_post` / `save_tag` | Create a post/tag, or change its groups, tags and settings (not images or media) |
| `save_translation` | Create a draft translation, or edit one (paginated bodies via `textChunks`) |
| `set_publish_status` | Publish, schedule, unpublish, set expiry (always confirmed) |
| `save_redirect` | Create or change a redirect (always confirmed). Slugs keep only letters, digits, `-` and `_`, lowercased, as in the CMS |
| `save_language` | Create or change a language and its UI strings (always confirmed; not the default language) |

Rules for direct article writes:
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
for prompts to review the results. Editors can review translation edits and regrouping
proposals in the CMS.

## Editorial change proposals

The second workflow phase adds persistent proposals for **existing Post translations**. A
proposal is a request for editor review. Submission creates a `pending` record without
changing the article. The CMS review phase adds approval/application and rejection.
Moving translations uses the separate regrouping contract below. Changing publication state
or dates remains outside the text-edit proposal contract.

1. Fetch the translation and read all its text pages.
2. Call `propose_translation_change` with its current `version`, a `reason` (1–2,000 characters),
   and a `changes` object containing only changed fields. Supported fields are `title`,
   `summary`, `author`, `text`, `slug`, `seoTitle` and `seoString`. Body HTML is sanitized with
   the same allowlist as article saves. A complete body is limited to 900,000 characters;
   proposals for larger existing bodies must be reviewed in the CMS. Slugs use lowercase
   letters, digits and hyphens.
3. Keep the returned proposal `id` and open `reviewUrl` when a CMS URL is configured.
   `applied: false` means the proposal is not confirmed as applied; an `applying` status
   requires recovery before the outcome is known. An identical submission retry against the same source, parent scope and author returns
   that proposal instead of creating a duplicate or replacing it.
4. Use `get_change_proposal` with `id`. Non-body fields include exact before/after values;
   an originally absent field has `before: null`. If body text changed, fetch every `textPage`
   from zero through `text.totalPages - 1` and concatenate each side in order. Pages contain
   at most 20,000 characters per side and may split an HTML element: they are **fragments**,
   unlike `fetch_text`'s block-based pages.
5. Use `list_change_proposals` with `limit` (1–20, default 10) and then `nextCursor`. A page
   can be empty because permission filtering hid its records; follow `nextCursor` anyway.
   Ordering uses submission time plus UUID, so tied timestamps cannot skip proposals.

Example tool arguments (replace the translation ID and version with current values):

```json
{
  "translationId": "<content-id>",
  "version": "<version-from-fetch>",
  "reason": "Align the section heading with the English article for editor review.",
  "changes": { "title": "Proposed translated title" }
}
```

Submitting and reading proposals require a linked Luminary user, readable target and parent,
and existing `Translate` permission on both the article and its language. The submitting
provider and user ID are taken from verified authentication. Proposals for published text
may be submitted without `Publish`: submission cannot publish or change that text.
Application checks the applying editor's current permissions separately.

Each record retains the original groups and language scope. Reads require both original
and current access; a proposal is hidden after access loss, even if its ID is known. Current
source/parent revisions, editable versions, language and media context are compared with the
submission fingerprint to report `stale`. Staleness never modifies the stored before/after
values. An outdated pending proposal cannot be applied; prepare a new one from the current article.

`changedCharacters` estimates the span between the first and last changed characters per
field. It is conservative for separated edits and is not a semantic assessment. `impact`
distinguishes draft from published content. **Every explicit proposal awaits review,
regardless of size.** Existing direct draft saves and confirmed live-save tools retain their
behavior; this phase does not impose a new automatic size threshold on those tools.

Storage uses the existing singleton `DbService` and a dedicated `editorialProposal` document
type. Ship `db/designDocs/editorial-proposal-index.json` with the API; normal startup creates
the provider/time/UUID index. Ordinary `/query`, by-ID document reads, change requests and
socket updates exclude proposals. Existing client sync contracts therefore remain unchanged
(ADR 0005). A proposal insert never runs the article-processing pipeline or creates public
edit-history records containing the proposed text. Restart the API after adding the index
asset, then refresh the connector's discovered tools.

## CMS proposal review

Open **Article proposals** in the CMS sidebar, or `/editorial-proposals/<proposal-id>`.
The page lists proposals by status, compares complete before/after values and loads every
changed body page before offering approval. Body text is rendered as escaped text; a toggle
shows the original formatting markup. Neither the reason nor article HTML can execute code
in the review page. Rejection requires a comment; approval requires explicit confirmation.

The dedicated CMS endpoints use the normal CMS API audience and `AuthGuard`:

| Request | Purpose |
|---|---|
| `GET /editorial-proposals?apiVersion=0.0.0&limit=20&cursor=…` | Bounded provider-scoped list; follow `nextCursor` even after an empty filtered page |
| `GET /editorial-proposals/<id>?apiVersion=0.0.0&textPage=0` | Complete metadata, review permissions, conditional `reviewVersion`, non-body changes and one body page |
| `POST /editorial-proposals/<id>/review` | `{apiVersion, version: reviewVersion, decision: "apply" or "reject", comment}` |

The CMS detail request adds `fullText=true` on page zero and receives both complete body
values in one response. The proposal body-size limits still apply. This avoids repeatedly
reading the same large proposal and source documents for a full CMS comparison. MCP tools
retain bounded 20,000-character pages and cannot request this CMS option.

Provider and reviewer IDs come from verified CMS authentication; unknown decision fields
are rejected. Responses are `no-store` and these actions use a per-identity rate-limit bucket.
They run immediately online, outside the offline change queue. Interactive HTTP errors retain
the server message, including outdated-version and permission failures.

Review requires a linked user, `CmsView` and `Translate` on the original and current article
and language scopes. A reviewer needs no `McpView`. Applying a change to published content
also requires `Publish`; the normal change-request validation runs again, including the
existing all-translations permission check for linked-date articles. Existing permissions
also allow the proposer to review their own proposal; there is no separate approver role.

Approval applies only the recorded translation fields. Publication state and dates remain
unchanged, and sibling dates are not propagated by an editorial approval. Processing still
sanitizes HTML, validates slugs, computes FTS/word counts and records the applying editor.
A slug collision that would force draft status or silently rename the slug stops the
approval. Slug reversions that remove an existing redirect require the normal article editor.

The server conditionally changes `pending` to `applying` before writing, so simultaneous
approve/reject decisions cannot both succeed. It rechecks the article/parent fingerprint
immediately before saving and writes the target with the checked CouchDB `_rev`, with
conflict retries disabled. A newer article revision therefore prevents this proposal from
overwriting that edit. Related documents are not part of a multi-document transaction.

CouchDB cannot commit a proposal record and an article atomically. The article write includes
a server-owned `editorialApproval` receipt. Ordinary saves preserve it. If saving the final
proposal status fails after the article was written, retrying approval uses that receipt to
finish the status update without applying the patch again or overwriting later CMS edits.
Another proposal cannot replace an unresolved receipt, and deletion of that translation
waits for approval recovery. For an uncertain failure, retain `applying`, reload and use
**Finish approval**; the initiating reviewer can retry an operation that has not yet written.
The final states are `applied` and `rejected`, with reviewer, time and comment retained.

Deploy all API instances with this review implementation before enabling the updated CMS.
Existing pending proposals require no migration. MCP can submit/list/inspect proposals and
report their current outcome; approval endpoints are not exposed as MCP tools. Automatic
routing of direct saves by edit size remains separate work.

## Regrouping orphaned translations

`propose_article_regrouping` creates a proposal with `kind: "regroup_translation"`. It moves
one existing **Post translation** when approved in the CMS; submission is additive and
changes no article. Existing proposals without `kind` retain their text-edit behavior.

The source must have no English translation. Source and destination must share the Post
type (Blog or Page). The destination must contain the selected, unique English translation
and have no translation in the source language. Duplicate language records on either
article must be resolved first. Match scores are evidence only: an editor must verify the
full translations' meaning before approving.

Fetch the source Content, destination Post and selected English Content, then submit:

```json
{
  "translationId": "<orphaned-content-id>",
  "version": "<source-content-version>",
  "destinationArticleId": "<matching-post-id>",
  "destinationVersion": "<destination-post-version>",
  "referenceTranslationId": "<english-content-id>",
  "referenceVersion": "<english-content-version>",
  "reason": "These are translations of the same article; I compared their complete text.",
  "deleteEmptySource": true
}
```

`deleteEmptySource` defaults to false. The CMS shows both articles, their groups/tags,
inherited layout and image changes, and the requested cleanup. Approval requires the normal
review checkbox; cleanup additionally requires its own checkbox and the REST decision's
`confirmSourceRemoval: true`. MCP cannot supply a review decision or perform deletion.

Creation needs readable source/destination/reference documents and Edit/Translate access
to both articles. Inspecting all involved languages requires their read/Translate grants.
Application rechecks the live permission graph: Edit on every source/destination group,
Translate on both articles and involved languages, Publish on both articles if any involved
translation is published, Group Assign on both scopes if membership changes, and Delete on
all source groups when cleanup is requested. Stored original scopes remain required after
the move. No permission or separate approver role is granted by this feature.

The move retains the Content ID, language, title, body, slug, publication state/dates and
localised image/audio/video fields. Parent-derived groups, tags, images and layout become
the destination's. Shared media URLs/buckets must match, and encrypted collections need
valid equivalent parent-owned keys; plaintext keys never leave the server. A localized
image that depends on different parent image data/storage blocks the operation. The server
will not silently edit content or generate a new slug during regrouping.

Source/destination revisions, child revisions and language scopes are bound into the
proposal fingerprint. Limits are 100 translations per parent and 250 distinct groups/tags
in the reviewed plan. Child checks use the fresh `editorial-children` metadata view rather
than loading every article body. The checked Content revision is saved once with the
existing approval receipt; both parents' published-language lists are then repaired with
fresh conditional writes. A changed visibility scope emits an eviction at the committed
move's timestamp, so it cannot remove an equally new moved copy on a client with both grants.

Cleanup rechecks the actual source children, including ones hidden from the submitting
client. It deletes only the unchanged empty Post, never cascades to translations or runs
S3 deletion. It retains a parent that has children, images, shared media, a known private
sidecar, or incoming references. The `editorial-references` view covers `parentId`, `postId`,
`contentId`, `tags`, `relatedPosts`, `relatedContent`, `references` and HTML links containing
UUID or `post-…` path/query components. Derived tag caches and audit records do not block
cleanup; affected tag caches are repaired. Other legacy ID formats are retained for manual
link review. External links and references in other databases are outside this index.

The final response separates move success (`applied`) from `regroup.cleanup` (`deleted` or
`retained`) and supplies `cleanupReason`. A retained parent is a successful move. If an
operation is interrupted after the Content write, **Finish approval** uses its receipt to
repair remaining metadata/cleanup without moving it again or overwriting later text edits.

Reader activity is preserved without rewriting private activity records. The moved Content
receives server-owned `previousParentIds`; completion shares those identities with its new
siblings, and later translations inherit them. The app uses current or former parent IDs
for likes/history and viewed-content ranking, still applying normal language, publication
and access filters. Highlights and reading positions keep the unchanged Content ID. Old
clients ignore the additive field and need an app update to follow former parent IDs.
History is bounded to 128 distinct former IDs; oversized combinations require maintainer
review. Aliases deliberately do not count as incoming references for source cleanup.

### Coordinating writes and deploying regrouping

Deploy **all API instances together**, draining article writers while upgrading; older
instances do not participate in the new coordination protocol. Package and apply both
`db/designDocs/editorial-children.json` and `editorial-references.json` through normal startup
before exposing the new tool. Deploy the updated app so reader activity follows former
article IDs, then refresh connector discovery. Existing pending text-edit
proposals require no migration, and normal client DTO changes remain additive (ADR 0005).

Article change requests and regrouping acquire private, conditional CouchDB sidecar locks
in sorted order. They cover modified parents/tags and supported relationship/link IDs, with
a 256-ID ceiling per operation. Validation runs before lock allocation and access is checked
again inside the locks. Ordinary requests cannot change an existing Content parent or
language; parent moves are allowed only by the server-controlled regrouping validator.
Busy coordination returns HTTP 503 rather than a rejected ack, keeping ordinary client edits
queued. An already retired source produces a permanent conflict instead of resurrecting it.

Locks have IDs `sidecar-<article-id>-editorialMutationLock`, type `sidecar`, and a private
variant absent from the public SidecarType enum. They cannot be queried, synced or fetched
through `/sidecar`. They are released on handled outcomes and **never expire or get stolen**,
including by another attempt at the same proposal. After successful removal, `retiredInto`
and `retiredBy` remain on the private lock record to prevent stale clients recreating or
adding links to the deleted source ID. Never delete these retirement guards during recovery.

### Maintainer recovery after an API process stops mid-write

A hard process stop or failed lock release can leave a lock intentionally held. This affects
the locked articles/references, not every article. Do not repeatedly force approval or clear
a lock while another writer might still run.

1. Drain/stop **all** API instances and any direct database writers before changing lock state.
2. In CouchDB, inspect the affected `sidecar-…-editorialMutationLock` documents. `data.owner`
   is the proposal ID for a reviewed operation, or a request UUID for an ordinary save.
   Inspect the matching proposal, the current Content `editorialApproval` receipt, parent
   membership and any completed cleanup. Do not assume a failed response means no write occurred.
3. Using the latest CouchDB revision, set only the stranded lock's `data` to `{}` and save.
   Preserve its `_id`, type, parent fields, `retiredInto` and `retiredBy`. Do not modify HLS
   encryption sidecars. Review and resolve incomplete ordinary saves before resubmitting them.
4. Restart the API instances. For an `applying` proposal, use **Finish approval** in the CMS;
   it checks the saved receipt and completes the remaining stages. Ordinary pending edits
   remain in their client queue and can be retried after reviewing the current article.

## Limits and logs

- `MCP_RATE_LIMIT_*` caps tool calls per user (on by default; see `.env.example`). The query and
  change-request limiters still apply underneath.
- Every write logs one `MCP write` line: user, provider, client id, tool, document, result, and
  whether it was confirmed. A change the user turned down logs `MCP write not applied`.
- Proposal submissions log `MCP editorial proposal submitted` with provider, user, client,
  proposal and target IDs and retry status. Article bodies and reasons are not logged.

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
- `src/editorial/editorialProposal.service.ts`: private proposal storage and permission checks.
- `src/mcp/changeSummary.ts` + `confirmLiveChange.ts`: the confirmation text and the elicitation round trip.
- `src/endpoints/requestPipeline.ts`: validation, caps and rate limits shared with REST.
- `src/endpoints/query.service.ts`: `filterReadable`, the predicate form of the read permission filter.
- Tests: `src/mcp/*.spec.ts` run without CouchDB. `src/mcp/mcp.parity.spec.ts` needs CouchDB: it
  compares MCP reads and writes with `/query` and change requests on the seeded data.
