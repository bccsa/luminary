# Set up Luminary MCP with Auth0 and ChatGPT

This guide connects Luminary to ChatGPT so you can search documents, read their contents,
and create or edit drafts using your existing CMS permissions. It covers local development
through ngrok and production using the HTTPS address of your hosted API.

MCP means **Model Context Protocol**: the interface ChatGPT uses to call Luminary's tools.
The MCP server is already part of the Luminary API. Setting up the connection does not
require creating another server application.

Choose the section for your environment:

- **Local development:** follow [steps 1 through 14](#1-start-the-local-api-and-cms).
- **Deployment maintainers:** follow [Production setup](#production-setup) to enable MCP on the hosted API.

Menu labels can vary between Auth0 and ChatGPT versions.

## Before you start

For the local setup, you need:

- A working local Luminary API, CMS, and CouchDB database, with dependencies installed.
- Administrator access to the Auth0 tenant used by that CMS.
- A CMS user with permission to configure auth providers, users, and groups.
- An ngrok account and the ngrok command-line tool.
- A ChatGPT account or workspace that allows custom MCP plugins. Creating a plugin and
  using its write tools also depend on your ChatGPT plan and workspace settings.

For initial project installation, use the [local setup wizard](../../scripts/README.md).
For the server's tools and implementation details, see [MCP server documentation](../../api/docs/mcp.md).

### Keep these accounts and credentials separate

| Item                        | What it is used for                                                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Auth0 administrator account | Configure the tenant, API, connections, and login Action.                                                            |
| CMS user account            | Sign into Luminary through ChatGPT. Use the same Google or other login you use for the CMS.                          |
| ngrok authtoken             | Connect the ngrok program on your computer to your ngrok account. This is a secret.                                  |
| MCP URL                     | Tell ChatGPT where Luminary's MCP endpoint is. The URL is public configuration.                                      |
| OAuth access token          | Issued automatically by Auth0 after sign-in. ChatGPT sends it to Luminary; you do not paste it into the plugin form. |

### Example configuration

These are the public configuration values used in the local development setup. Replace
them when configuring a different tenant, provider, or public address.

| Setting                   | Development example                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------- |
| Local API                 | `http://localhost:3000`                                                               |
| Local CMS                 | `http://localhost:4175`                                                               |
| Auth0 tenant domain       | `dev-tx6saf3juplbvgex.us.auth0.com`                                                   |
| Existing CMS API audience | `https://luminary-development-api`                                                    |
| Luminary auth provider ID | `7445538d-c038-4d99-a0a5-2bfd188c9be6`                                                |
| Public API address        | `https://aflame-flier-mashed.ngrok-free.dev`                                          |
| Full MCP URL              | `https://aflame-flier-mashed.ngrok-free.dev/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6` |
| Auth0 Action secret name  | `mcpDomain`                                                                           |

The **full MCP URL** must match in four places:

1. The new MCP API's **Identifier** in Auth0.
2. The `mcpDomain` secret in the Auth0 login Action.
3. The **MCP URL** in the Luminary auth provider's settings.
4. The server URL entered when creating the ChatGPT plugin.

Include `/mcp/<provider ID>` every time. Use the same spelling and scheme, without
surrounding quotation marks, spaces, or an extra trailing slash.

## 1 Start the local API and CMS

Start CouchDB using your existing local development setup. Run the API and CMS in separate
terminals, from their respective package folders.

**API terminal**, starting from the repository root:

```bash
cd api
npm run start:dev
```

**CMS terminal**, starting from the repository root:

```bash
cd cms
npm run dev
```

Open `http://localhost:4175/`, sign in, and confirm that the CMS finishes loading.
The API normally listens on port `3000`.

Run one API development instance. If startup reports `EADDRINUSE` for port `3000`, another
process already owns the port; identify that instance before starting another one.

**Checkpoint:** the CMS opens successfully and the API reports that it has started.

## 2 Confirm the provider and Auth0 tenant

1. In the CMS, open **Auth Providers** and edit the provider used for your CMS sign-in.
2. Note its **Domain**, **Client ID**, **Audience**, and user claim mappings.
3. Identify the provider's document ID. This is the final part of the suggested URL in its
   **AI connector (MCP)** section: `/mcp/<provider ID>`.
   Turning on the toggle in the form reveals the suggested URL. Complete and save its
   public URL settings in step 10.
4. Sign into the Auth0 dashboard and select the tenant whose domain matches the CMS provider.

For the development example, use `dev-tx6saf3juplbvgex.us.auth0.com`.
If the dashboard shows another tenant, use its tenant selector or sign into the account
that owns the correct tenant.

Continue using the existing CMS provider, client ID, and CMS API audience. The next steps
add a separate MCP API within the same Auth0 tenant.

**Checkpoint:** the tenant you are configuring is the one the CMS already uses.

## 3 Install ngrok and save its authtoken

ngrok gives your local API a public HTTPS address that ChatGPT can reach. ChatGPT cannot
connect directly to your computer's `localhost:3000`.

1. Install the ngrok agent using the [official installation instructions](https://ngrok.com/docs/start).
2. Check the installation:

    ```bash
    ngrok version
    ```

3. In the ngrok dashboard, find **Your Authtoken**.
4. Create a private configuration folder:

    ```bash
    mkdir -p "$HOME/.config/luminary-mcp"
    chmod 700 "$HOME/.config/luminary-mcp"
    ```

5. Run this command in a Bash terminal:

    ```bash
    read -rs -p "Paste ngrok authtoken, then press Enter: " mcp_ngrok_token
    ```

6. At the prompt, paste the actual token and press Enter. The terminal hides what you type.
   Keep the prompt text in the command as written; the token is entered afterward.
7. Save the token, remove the shell variable, and restrict access to the saved file:

    ```bash
    ngrok config add-authtoken "$mcp_ngrok_token" --config "$HOME/.config/luminary-mcp/ngrok.yml"
    unset mcp_ngrok_token
    chmod 600 "$HOME/.config/luminary-mcp/ngrok.yml"
    ```

The token is now stored on your computer in `~/.config/luminary-mcp/ngrok.yml`.
Keep that file outside the repository.

If you are reusing the temporary installation from the earlier local setup, replace `ngrok`
in these commands with `/tmp/luminary-mcp-tools/ngrok`. Files under `/tmp` may disappear
after a restart; an installed agent and the configuration folder above are easier to reuse.

**Checkpoint:** ngrok confirms that it saved the authtoken. No token is needed in ChatGPT.

## 4 Start a tunnel for the MCP routes

Expose the MCP endpoint and its public OAuth discovery document. The policy below returns
`404` for other API paths through this tunnel.

Create the policy file with this command. If your provider ID differs from the example,
replace it in **both paths** before running the command.

```bash
cat > "$HOME/.config/luminary-mcp/traffic-policy.json" <<'JSON'
{
  "on_http_request": [
    {
      "expressions": [
        "req.url.path != \"/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6\" && req.url.path != \"/.well-known/oauth-protected-resource/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6\""
      ],
      "actions": [
        {
          "type": "deny",
          "config": {
            "status_code": 404
          }
        }
      ]
    }
  ]
}
JSON
```

In a third terminal, start ngrok:

```bash
ngrok http http://127.0.0.1:3000 \
  --config "$HOME/.config/luminary-mcp/ngrok.yml" \
  --traffic-policy-file "$HOME/.config/luminary-mcp/traffic-policy.json" \
  --inspect=false
```

Keep this terminal running. Copy the public HTTPS address ngrok displays, then append
`/mcp/<provider ID>` to form your full MCP URL. Use your actual address in the remaining steps.

The tunnel forwards requests to the API; Auth0 sign-in and Luminary permissions protect the
MCP tools. The route restriction follows ngrok's [Traffic Policy](https://ngrok.com/docs/gateway/traffic-policy/getting-started/agent-endpoints)
and [Deny action](https://ngrok.com/docs/gateway/traffic-policy/actions/deny) configuration.

**Checkpoint:** ngrok shows a public HTTPS address forwarding to `http://127.0.0.1:3000`.

## 5 Create the MCP API in Auth0

The MCP server already exists in Luminary. This Auth0 API registration tells Auth0 which
service the new access tokens are intended for.

1. In the correct Auth0 tenant, open **Applications → APIs → Create API**.
2. Enter:

    | Field             | Value                      |
    | ----------------- | -------------------------- |
    | Name              | `Luminary MCP Development` |
    | Identifier        | Your full MCP URL          |
    | Signing algorithm | `RS256`                    |

3. Create the API. Use a JWT access-token profile, such as **Auth0**, if that option is shown.
4. In this API's **Settings**, enable **Allow Offline Access**. Confirm you are editing the
   MCP API whose Identifier is the full MCP URL. A client requesting `offline_access` needs
   this setting to obtain refresh tokens, which renew access after an access token expires.
5. Find **Default Permissions for Third-Party Applications** and set:

    | Setting               | Value for this development setup |
    | --------------------- | -------------------------------- |
    | User-Delegated Access | `All`                            |
    | Client Access         | `Unauthorized`                   |

6. Save the settings, then reopen the MCP API to confirm **Allow Offline Access** remains enabled.

An access token is a temporary pass for calling Luminary. A refresh token lets ChatGPT obtain
another pass without asking the user to sign in again. Auth0 can advertise refresh-token
support in its tenant metadata while Offline Access is disabled for this particular API.
Discovery metadata and a successful first sign-in therefore do not establish that refresh
tokens are being issued.

User-delegated access means ChatGPT acts for a signed-in user. `All` here covers the Auth0
API's current and future permissions; Luminary still checks its own document permissions.
`McpView` is configured in the CMS, not as an Auth0 role or API scope.

See Auth0's [third-party API access settings](https://auth0.com/docs/get-started/applications/application-access-to-apis-client-grants)
and [refresh-token requirements](https://auth0.com/docs/secure/tokens/refresh-tokens/get-refresh-tokens).

**Checkpoint:** the API Identifier is the full MCP URL, distinct from the CMS API audience,
and **Allow Offline Access** is enabled and saved on that MCP API.

## 6 Enable resource selection and automatic client registration

ChatGPT sends a `resource` parameter to identify the MCP API. It also needs to register
itself as an OAuth client. This setup uses **CIMD**, short for Client ID Metadata Documents.

1. Open Auth0 **Settings → Advanced** for the tenant.
2. Enable **Resource Parameter Compatibility Profile**.
3. Enable **Client ID Metadata Document Registration**.
4. Enable **Dynamic CIMD Registration** underneath it.
5. Save the tenant settings.

The resource setting makes Auth0 select the MCP API from the URL ChatGPT supplies.
The CIMD settings let Auth0 discover and register ChatGPT from its published client metadata.
See Auth0's [resource parameter guidance](https://support.auth0.com/center/s/article/mcp-audience-error-with-auth0)
and [CIMD setup instructions](https://auth0.com/blog/registering-mcp-clients-with-cimd-in-auth0/).

**Checkpoint:** the tenant's OAuth discovery document reports
`"client_id_metadata_document_supported": true`:

```text
https://dev-tx6saf3juplbvgex.us.auth0.com/.well-known/oauth-authorization-server
```

Use your tenant domain if it differs from the example.

## 7 Make your CMS sign-in connection available to ChatGPT

The connection is the sign-in method, such as Google or email and password. Select the
method you actually use for the CMS.

For **Google sign-in**:

1. Open **Authentication → Social**.
2. Select **google-oauth2**.
3. Open **Settings** and locate **Promote Connection to Domain Level**, usually under Advanced.
4. Enable it and save.

For **email and password**, open **Authentication → Database**, select the connection
you use, such as **Username-Password-Authentication**, and enable the same setting.

Promoting a connection makes it available to third-party applications in this tenant,
including dynamically registered clients. See [Auth0's domain-level connection guide](https://auth0.com/docs/authenticate/identity-providers/promote-connections-to-domain-level).

**Checkpoint:** the connection used for CMS sign-in is available at domain level.

## 8 Add the Luminary account claims Action

Luminary needs the token's account details to find the existing CMS user. The example
below matches these CMS provider settings under **User field names**:

| CMS field     | Claim path                                |
| ------------- | ----------------------------------------- |
| User ID claim | `https://luminary-dev.com/metadata.sub`   |
| Email claim   | `https://luminary-dev.com/metadata.email` |
| Name claim    | `https://luminary-dev.com/metadata.name`  |

Check the existing mappings before changing anything. If your provider uses another
namespace or claim names, adapt the Action to those mappings. Avoid replacing an unrelated
Action used by another application.

### Create the Action and its configuration value

1. Open **Actions → Library → Create Action → Build from scratch**.
2. Name it **Luminary Account Claims**.
3. Select **Login / Post Login** and a supported Node.js runtime.
4. In the editor, open **Secrets** using the key icon and add:

    | Field | Value             |
    | ----- | ----------------- |
    | Name  | `mcpDomain`       |
    | Value | Your full MCP URL |

Despite the name, `mcpDomain` holds the **entire URL**, including `/mcp/<provider ID>`.
Enter the value **without quotation marks**. Quotation marks would become part of the
stored value and prevent the audience comparison below from matching.

The MCP URL itself is public configuration. Storing it in the Action's Secrets panel is a
convenient way to reference it from the code.

### Add the code and attach the Action

Replace the editor's handler with this code. Change the CMS audience string if yours differs.

```javascript
exports.onExecutePostLogin = async (event, api) => {
    const audience = event.resource_server?.identifier;
    const luminaryAudiences = ["https://luminary-development-api", event.secrets.mcpDomain];

    // Add account details only to tokens intended for Luminary's APIs.
    if (!audience || !luminaryAudiences.includes(audience)) {
        return;
    }

    api.accessToken.setCustomClaim("https://luminary-dev.com/metadata", {
        sub: event.user.user_id,
        email: event.user.email,
        name: event.user.name || event.user.nickname || event.user.email,
    });
};
```

1. Save and **Deploy** the Action.
2. Open **Actions → Triggers → Post Login**. Some dashboard versions call this **Flows → Login**.
3. Add **Luminary Account Claims** between **Start** and **Complete**.
4. Click **Apply**.

Deploying puts the code into an executable version; attaching it and clicking Apply makes
it part of sign-in. See Auth0's [Action creation and deployment instructions](https://auth0.com/docs/customize/actions/write-your-first-action).

**Checkpoint:** the deployed Action is present in the Post Login trigger. The secret name
in the editor and `event.secrets.mcpDomain` match exactly.

## 9 Grant MCP access in the CMS

Grant access to the intended users through their CMS groups. For this development example,
the editor belongs to **Super Admins** and works on **Public Content** in English and French.

### Check group membership first

1. Confirm that the user's CMS record belongs to the intended editor group.
2. Review provider-less **Auto Group Mappings**. These are global defaults assigned even to
   unauthenticated visitors.
3. Keep privileged groups such as **Super Admins** out of global defaults. If one is present,
   first ensure authorized administrators have explicit membership, then remove it from the
   default mapping. Public defaults can remain **Public Users**.

This matters when testing permissions: a globally assigned administrator group can make
an unlinked or restricted account appear to have broad access.

### Grant access to posts and tags

1. Open **Groups → Public Content**.
2. In **Accessors for Public Content**, find or add a direct entry for the intended editor
   group, such as **Super Admins**, using **+**.
3. Use **Add / Remove** to include **Post** and **Tag** if needed.
4. Use the permission editor beside each type to enable **McpView**.
5. Save the changes on the outer group editor.

Grey entries marked **via another group** show inherited access. Use a direct editable
entry when adding these permissions. Closing a permission popup alone does not save the
outer group document.

### Grant access to languages

1. Open **Groups → Languages**.
2. Add or edit the same editor group's direct accessor entry.
3. Enable **McpView** for **Language**.
4. Save the outer group editor.

Post or Tag access and Language access are both needed to read translated content.
`McpView` also grants `CmsView`; normal **Edit**, **Translate**, **Publish**, and **Assign**
permissions still govern writes. Grant only the permissions the editor needs for the task.

**Checkpoint:** the intended editor group has MCP access to the relevant content and languages.

## 10 Enable MCP on the existing auth provider

1. Open **Auth Providers** in the CMS and edit the provider identified in step 2.
2. Enable **AI connector (MCP)**.
3. Set:

    | Field              | Value                                                      |
    | ------------------ | ---------------------------------------------------------- |
    | MCP URL            | Your full public MCP URL                                   |
    | CMS URL            | `http://localhost:4175` for this local setup               |
    | Allowed client IDs | Leave empty for the automatic CIMD registration used here. |

4. Save the provider.
5. Open CMS **Settings → AI connector (MCP)** and copy its connector URL.

Use the public ngrok URL for **MCP URL**, even if the suggested value starts with
`http://localhost:3000`. The CMS URL is used for links back to the editor; localhost links
are useful only on the computer running this development CMS.

The optional client allowlist is for a deliberately restricted set of OAuth clients.
When apps register themselves, entering the CMS SPA client ID here would reject their tokens.

**Checkpoint:** the CMS Settings card shows the same full MCP URL as the Auth0 MCP API Identifier.

## 11 Check the public endpoint

Open this discovery URL in a browser, substituting your public address and provider ID:

```text
https://aflame-flier-mashed.ngrok-free.dev/.well-known/oauth-protected-resource/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6
```

It should return JSON containing:

```json
{
    "resource": "https://aflame-flier-mashed.ngrok-free.dev/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6",
    "authorization_servers": ["https://dev-tx6saf3juplbvgex.us.auth0.com/"]
}
```

Additional fields are normal. If ngrok shows a browser warning, choose **Visit Site**.

You can also check the protected endpoint from a terminal:

```bash
curl --include 'https://aflame-flier-mashed.ngrok-free.dev/mcp/7445538d-c038-4d99-a0a5-2bfd188c9be6'
```

Without a token, the expected response is **401 Authentication required**, with a
`WWW-Authenticate` header pointing to the discovery document. This confirms that the
endpoint is reachable and requires sign-in. With the tunnel policy above, other paths,
including the public site's root, return `404`.

**Checkpoint:** discovery returns JSON, and the protected MCP URL requests authentication.

## 12 Create and connect the ChatGPT plugin

Use ChatGPT in a browser. Firefox worked for the local connection when Chrome could not
complete it; either browser can be used when its connection flow works.

1. Open **Plugins** in the intended ChatGPT account or workspace.
2. Select **+ → Add custom MCP server**.
3. Enter the following settings:

    | Field          | Value                                |
    | -------------- | ------------------------------------ |
    | Name           | `Luminary Development`               |
    | Description    | `Search and edit Luminary documents` |
    | Connection URL | Your full MCP URL                    |
    | Authentication | `OAuth`                              |

4. In **Advanced OAuth settings**, use **Client Identifier Metadata Document (CIMD)** for
   client registration. Client ID and secret fields may be hidden in this mode because
   ChatGPT supplies its client metadata automatically; leave them empty if shown.
5. If an editable scopes field is shown, include the following scopes, keeping any other
   scopes required by your deployment:

    ```text
    openid profile email offline_access
    ```

    `openid`, `profile`, and `email` request sign-in identity information. `offline_access`
    requests a refresh token. The MCP API's **Allow Offline Access** setting must also be
    enabled; requesting the scope alone does not enable that API setting.

6. Review the connection warning and select **Create as a plugin**.
7. Complete sign-in when prompted. If the plugin is created before sign-in, open its
   settings and select **Connect**.
8. On the Auth0 page, use the **same Google or other account used for the CMS** and complete
   consent when prompted. Keep the same ChatGPT account and workspace throughout creation
   and authorization.

Use **Luminary Development** for the local connector and **Luminary Production** for the
production connector. The display name does not change the MCP URL or Auth0 settings.

Some interfaces expose creation under **Settings → Apps → Create** and use **Scan Tools**
before **Create**. Follow the equivalent controls shown for your account. See
[OpenAI's connection instructions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

**Checkpoint:** Luminary Development shows a connected account in ChatGPT.

## 13 Verify identity and search

Start a new ChatGPT conversation. Type `@` and select **Luminary Development**, then ask:

> Call `whoami` and show my Luminary identity and MCP permissions.

Check that the result includes your **Luminary user ID**, **name**, and **email**, plus the
expected groups and readable content. An empty profile or an **unlinked login** warning
means account linking is incomplete. Group permissions alone do not prove that the correct
user was recognized. An unlinked account cannot write through MCP.

Then try a title you know exists:

> Search Luminary for "a known document title" and show the results.

Ask ChatGPT to read one result:

> Fetch that document and show its full text. If the text is paginated, fetch the remaining parts.

**Checkpoint:** ChatGPT identifies your CMS user and can search and read permitted documents.

## 14 Verify draft creation in the CMS

Ask ChatGPT:

> Create a blog post titled "MCP Test Draft" with an English draft translation containing
> "This is a test." Keep it unpublished.

Then verify the saved result yourself:

1. Open the CMS connected to the same local API.
2. Select **Posts → Blog** and choose **English** as the working language.
3. Reset existing filters, then select **Publish Status → Draft** or **All**.
4. Search for **MCP Test Draft** and open it.
5. Confirm the title, text, and draft status.

A post and its translation are separate records, so both must be created. A draft can
legitimately have no publication date. The CMS loading code must include undated drafts;
use a checkout containing that fix if an older build hides them.

For later editing tests, change this test draft and read it back in both ChatGPT and the CMS.
Publishing and edits to live content require confirmation when the client supports it;
`whoami` reports this as `canConfirmLiveChanges`. Clients without that support can still
read documents and save drafts, but live changes must be made in the CMS.

## Import articles from URLs

After deploying the API containing `read_article_url`, refresh the connector's discovered
tools. Then try:

> Import this article into Luminary as an English blog draft: https://example.com/article
> Read the URL using `read_article_url`, search for an existing article first, and preserve
> the wording and supported formatting. Show the saved translation ID and any extraction warnings.

Use an actual article URL instead of the example. You can supply several links in the same
prompt; the model repeats extraction and draft creation for each. Luminary fetches and
extracts the content itself; it does not use another app's article extractor. Each extracted
article is saved with the existing `save_post` and `save_translation` tools.

You are asked to confirm each URL before Luminary fetches it. If `whoami` reports
`canConfirmLiveChanges: false`, the app can't import from links; paste the article text instead.

This imports text and metadata. Images and other media still need to be added in the CMS.
Private, JavaScript-only and non-HTML pages are unsupported. Extraction may omit page content,
so check the saved draft against the source. Reading a URL alone does not create a draft.

You can also request publishing in the same prompt. The model must use `set_publish_status`
after draft creation, with the normal permissions and confirmation. If `whoami` reports
`canConfirmLiveChanges: false`, the draft can be saved but publishing must be done in the CMS.
See [URL import behavior and limits](../../api/docs/mcp.md#importing-articles-from-links).

## Check article structure and possible matches

The first editorial-workflow phase is read-only. After deploying its API version, refresh
the connector's discovered tools through the available ChatGPT management controls. If a
refresh control is unavailable, create a fresh custom connector with the same MCP URL and
the OAuth settings from step 12. Confirm `audit_article` and `find_article_matches` are listed.

Use a new chat and explicitly select the intended connector. Start with an article whose
English and French translations you can already read:

> Find "MCP Edited Draft" and use `audit_article` to check its English and French translations.
> Report differences in headings, sections, formatting, text length and localised media.
> Read every text page before assessing whether the titles and meaning align. Explain which
> differences may be intentional. Do not change any documents.

For a translation stored as a separate article, use its translation ID:

> Inspect translation `<translation-id>` and find possible matching English articles. Search
> using suitable English keywords, then use `find_article_matches` with the candidate IDs.
> Read the complete text of likely candidates and show the evidence and uncertainties.
> Flag any existing French translation or duplicate English translation. Do not move,
> merge, delete or edit any documents.

An article missing an English translation is a candidate for investigation; it may be
intentional. These tools report only content visible through your MCP permissions. Shared
tags, links, images or layout help find candidates but do not prove they are translations
of the same article. Title wording needs semantic review, since correct translated titles
normally differ.

Candidate discovery reads a bounded page. Ask the AI to continue using `nextCursor` when
present, even if one page has no candidates. Ranking applies within that page, and results
do not claim an exhaustive or confirmed match. Oversized analyses return an error; the AI
can reduce the candidate set or inspect full text with `fetch` and `fetch_text`.

**Checkpoint:** you can review article findings and suggested matches, and no content has
been changed. See the [tool contracts and limits](../../api/docs/mcp.md#read-only-editorial-checks).

## Submit an article edit for review

The second editorial phase adds proposals: suggested edits stored separately from the
article. Refresh the connector's tools after updating and restarting the API. Confirm
`propose_translation_change`, `get_change_proposal` and `list_change_proposals` are available.

1. Choose a test draft you can read and translate, such as **MCP Edited Draft**. Confirm its
   current title and body in the CMS.
2. In a new chat, select the Luminary connector and send:

   > Fetch the English translation of "MCP Edited Draft" and read all its text pages.
   > Propose a clearer title using `propose_translation_change`, with its current version
   > and a reason for the editor. Submit a proposal only. Do not save, publish or apply
   > the article edit. Show the proposal ID and its status.

3. Confirm the response reports `pending` and `applied: false`. Reload the article in the
   CMS: its original title and text should remain unchanged.
4. Ask:

   > List my visible change proposals, then read proposal `<proposal-id>` using
   > `get_change_proposal`. Show the reason, before and after values, and whether the
   > article has changed since the proposal was submitted. Retrieve every text page if
   > the proposal changes the body. Do not apply anything.

5. To check outdated proposals, edit the test draft yourself in the CMS. Read the proposal
   again: it should now report `stale: true` and retain the original suggested values.

You need **Translate** permission for both the article's Post group and the specific Language
group. A proposal for published content also leaves it unchanged. The server saves proposals
in the database; they survive an API restart and are visible to other permitted editors
using the same provider. Use **Article proposals** in the CMS to review them. They are
separate records and do not appear as new drafts in Posts.

All explicit proposals wait for review. The existing tools for directly saving drafts and
confirming live edits continue to work. Automatic routing based on edit size is not enabled
in this phase. Moving translations and deleting duplicate articles remain later work.
See the [proposal contract](../../api/docs/mcp.md#editorial-change-proposals) for limits.

## Review and apply a proposal in the CMS

1. Open the CMS connected to the same API and sign in with the provider used for the
   proposal. Select **Article proposals** in the sidebar, or follow its `reviewUrl` from
   the AI response. For local development the list is at
   `http://localhost:4175/editorial-proposals`.
2. Choose **Pending** in the status filter and open the proposal. Use **Load more** if it
   is not on the loaded pages. The page may need to pass a page of inaccessible records.
3. Read the reason and compare **Before** with **Proposed** for every field. If the body
   changed, the page retrieves all of it before enabling approval. Use **Show formatting
   markup** to inspect headings, links and formatting in the HTML.
4. To accept it, select **I have reviewed all proposed changes…**, then **Approve and apply**.
   This immediately saves the edit. A published article is updated immediately, so the
   reviewer must also have **Publish** permission. Publication state and dates stay the same.
5. Open the article and verify the saved result. The proposal now appears under **Applied**
   and records who reviewed it and when. ChatGPT can read the same outcome with
   `get_change_proposal`; it cannot approve the proposal itself.
6. To decline another proposal, enter a review comment and select **Reject proposal**.
   Confirm it appears under **Rejected** and the article remains unchanged.

For a conflict test, create a fresh proposal, then change its article in the CMS before
approving. Refresh the proposal: it should warn that the article changed and prevent
approval. Request a new proposal based on the current article, or reject the old one.

If approval is interrupted, reload the proposal. **Approval in progress** means the server
has not confirmed the final outcome. Use **Finish approval** to recover it. The server
checks whether the edit was already saved before retrying, so it preserves any subsequent
article edits. An approval that has not yet written can be retried by the editor who
started it. Keep the API and CMS online during review.

Reviewers use their existing **CMS View**, **Translate** and, for published articles,
**Publish** permissions. They do not need MCP access. Users may review their own proposals
when those permissions allow it. The next section covers the separate regrouping proposal.

## Group an orphaned translation with its English article

Refresh the connector's discovered tools and confirm `propose_article_regrouping` appears.
Your Auth0 settings and connector URL stay the same. Start with disposable test drafts:

1. Ask ChatGPT:

   > Create two separate Blog test articles in a group I can edit: “MCP Regroup English”
   > with one English draft containing “This is a regrouping test.”, and “MCP Regroup Orphan”
   > with one French draft containing “Ceci est un test de regroupement.” Do not publish.
   > Show both article IDs and both translation IDs.

2. Ask it to audit the French article and use `find_article_matches` with the English test
   article as an explicit candidate. Read the complete texts and confirm the matching
   meaning yourself. The French source should have no English translation, and the
   destination should have no French translation.
3. Send:

   > Fetch the latest French translation, English reference translation and destination
   > article versions. Use `propose_article_regrouping` to move the French translation
   > under “MCP Regroup English”. Give the reason and set `deleteEmptySource: true`.
   > Submit a proposal only. Show its status, proposal ID and CMS review URL.

4. In the CMS, open **Article proposals** and select the regrouping proposal. Compare the
   source and English reference, groups, tags and inherited settings. Open both article
   links to check their full content. The move preserves the translation's ID, text, web
   address, publication dates and local media fields; it adopts the destination's article
   settings. Different shared media or dependent localized images must be resolved first.
5. Select the matching/settings confirmation. If removing the empty old article was
   requested, also select the separate cleanup confirmation. Click **Approve and apply**.
6. Verify the French translation now appears on the English article in the CMS. Then ask:

   > Read regrouping proposal `<proposal-id>`, fetch the same French translation ID, and
   > audit the destination article. Show its new parent, both available translations and
   > the source cleanup outcome. Report a retained parent accurately; do not call it deleted.

The test source should be removed when it is unchanged, empty, has no incoming references
and owns no images, media or private attachments. Otherwise the translation still moves
and the old article is retained with an explanation. No storage files are deleted.

After the basic test, check these cases with fresh test articles/proposals:

- **Existing French translation:** put a French translation on the destination first.
  The server must refuse regrouping instead of overwriting it.
- **Outdated proposal:** edit the English reference or an article's settings after submitting.
  Refresh the proposal; approval must be unavailable until a new proposal is prepared.
- **Rejection:** reject a pending regrouping proposal with a reason and verify that both
  articles remain unchanged.
- **Saved activity:** in the updated app, like/read a published source translation before
  regrouping. After approval, its history card and liked state must still work; removing
  the like must remain effective after reopening. Highlights keep their original passage.
- **Referenced source:** before proposing, add a link to the source article ID in another
  draft's body. The move should succeed but cleanup should retain the referenced parent.
- **Image-owning source:** add an article image in the CMS before proposing. Review the
  inherited-image change. Cleanup must retain the old article and its image files.

Moving published content requires Publish access to both articles. A change of visibility
groups also requires Assign access; requested cleanup requires Delete access to the source.
You need read/Translate access for every involved language.

For an interrupted operation, reload and use **Finish approval**. If it reports an article
lock that needs an administrator, stop retrying and follow the
[maintainer recovery procedure](../../api/docs/mcp.md#maintainer-recovery-after-an-api-process-stops-mid-write).
Locks are intentionally not expired automatically. Deployment managers must update all API
instances and install the new views before enabling this tool; see the
[deployment details](../../api/docs/mcp.md#coordinating-writes-and-deploying-regrouping).

## Restarting development later

For an existing configuration, start CouchDB, the API, the CMS, and the same ngrok tunnel.
You do not need to recreate the Auth0 API, Action, or ChatGPT plugin on every start.

Keep the API and tunnel running while using ChatGPT. The CMS development server is needed
when opening the editor and checking saved changes.

If the public address changes, update the CMS MCP URL, Action configuration, and ChatGPT
server URL. Auth0 must also have an MCP API with an Identifier matching the new full URL;
create a replacement API registration if the existing Identifier cannot be edited. Apply the
same MCP settings to that registration and sign in again through ChatGPT.

After changing an Action or its configuration, deploy the change and reconnect the ChatGPT
account to obtain a fresh token. Tokens issued earlier retain their original claims.

## Restore a disconnected ChatGPT connection

If a previously working connector disconnects, or ChatGPT cannot complete a fresh connection,
verify refresh-token configuration before recreating the connector:

1. **Check Auth0's discovery metadata.** Open the tenant's `.well-known/openid-configuration`
   or `.well-known/oauth-authorization-server` document. Confirm `scopes_supported` includes
   `offline_access` and `grant_types_supported` includes `refresh_token`. This is the Auth0
   document, separate from Luminary's public protected-resource discovery document.
2. **Check the target API setting.** Under **Applications → APIs**, select the API whose
   Identifier is the exact full MCP URL. Enable **Settings → Allow Offline Access**, save,
   and reopen it to verify the saved value. Tenant-level metadata can advertise support
   while this API setting is off.
3. **Check the registered ChatGPT client.** After CIMD registration has created the application,
   open **Applications → Applications → ChatGPT → Settings → Show Advanced Settings → Grant Types**.
   Verify **Authorization Code** and **Refresh Token** are enabled. Use the ChatGPT application
   associated with this connection, rather than the CMS application. Save any changes. See
   [Auth0's grant-type instructions](https://auth0.com/docs/get-started/applications/update-grant-types).
4. **Create a fresh ChatGPT connector after correcting the settings.** Follow
   [step 12](#12-create-and-connect-the-chatgpt-plugin), including `offline_access` when scopes
   are editable. Keep the previous connector until the new connection is verified, then
   remove unused test connectors through ChatGPT's management controls. Complete sign-in
   using the CMS account and the same ChatGPT account and workspace that created the connector.
5. **Verify the new connection.** Start a new chat, select the new connector, and call `whoami`.
   Check the identity and permissions before continuing with search or draft edits.

These checks follow [OpenAI's refresh-token guidance](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt#if-using-oauth-for-authentication).
The API setting, client grant, requested scope, and advertised metadata must agree.

A successful initial connection does not by itself verify renewal. After the access token
expires, check that the connector can continue without another sign-in. An Auth0
**Success Exchange** event describing a successful exchange of a refresh token for an access
token (`sertft`) confirms a renewal. A successful authorization-code exchange (`seacft`)
confirms only the initial exchange. See [Auth0's log event reference](https://auth0.com/docs/tenant-logs).
Share only event types and error descriptions when troubleshooting; keep token values private.

**Observed during local setup:** both an existing connector and a fresh connector failed with
`OAUTH_OWNER_PROFILE_ID_MISSING` while **Allow Offline Access** was disabled on the MCP API.
The tenant metadata already advertised refresh support, and the ChatGPT client's grants were
enabled. Enabling Offline Access and creating a fresh connector restored the connection.
The exact internal meaning of the callback error is not publicly documented. If it persists
after these checks, retain the error code, diagnostic ID, failure time, and ChatGPT workspace
details for [OpenAI Support](https://help.openai.com/en/articles/6614161-how-can-i-contact-support).

## Production setup

These instructions are for the team managing Luminary's production deployment. They assume
the API, CMS, database, and sign-in system are already hosted. Deploy MCP as part of the
existing API and expose it through the production HTTPS gateway.

You will need access to the release pipeline, gateway configuration, production secrets,
and operational logs. Coordinate the authentication and permission steps with the Auth0,
CMS, and ChatGPT workspace administrators if those systems have separate owners.

The production gateway replaces ngrok's role in the local setup:

```text
Local:       ChatGPT → ngrok public URL → ngrok on your computer → local API
Production:  ChatGPT → production HTTPS gateway → hosted Luminary API
```

Production does not depend on a developer's computer or an ngrok tunnel.

### P1 Record the deployment configuration

Record these values from the existing deployment before configuring MCP:

| Value                               | Example                                                   |
| ----------------------------------- | --------------------------------------------------------- |
| Production API address              | `https://api.example.com`                                 |
| Production CMS address              | `https://cms.example.com`                                 |
| Production auth provider ID         | The production AuthProvider document's `_id`              |
| Production identity provider domain | The domain already used by the production CMS             |
| Production CMS API audience         | The existing audience configured on the CMS auth provider |
| API gateway or hosting platform     | The service that forwards public requests to the API      |
| Internal API upstream               | The address and port reachable from the gateway           |

These are examples, not the actual addresses of your installation. The production CMS's
`VITE_API_URL` build setting identifies the API address it uses. Confirm its public
reachability and how the gateway routes requests to the internal API upstream.

For an API hosted at the root of `https://api.example.com`, the MCP URL is:

```text
https://api.example.com/mcp/<production-provider-id>
```

When the production provider has no saved MCP configuration, the CMS suggests this URL
from its API address and provider ID. Use the actual production ID; do not assume that it
matches the development provider.

**Checkpoint:** the deployment configuration identifies the public endpoints, internal upstream,
production identity provider, CMS audience, and provider ID.

### P2 Deploy the MCP code using the existing release process

1. Deploy the API version containing the MCP server.
2. Deploy the CMS version containing its MCP settings and permission controls.
3. Confirm that the normal CMS sign-in and content operations still work.

The API must deploy before the CMS because an older API may reject the new `McpView`
permission. MCP stays unavailable for a provider until its configuration is enabled.

Reuse the existing production `ENCRYPTION_KEY` and keep it consistent across API instances.
It signs MCP confirmation state and is also used for other encrypted Luminary data; MCP
setup does not require replacing it. Keep the MCP rate limiter enabled and retain access
to the API's operational logs.

**Checkpoint:** the deployed API and CMS contain the MCP feature, with production secrets configured.

### P3 Route public requests to the hosted API

If the production API already has a public HTTPS address, its domain and certificate can
usually be reused. When its gateway already forwards all API paths, no new forwarding rule
may be necessary. If it forwards only specific paths, add these two routes:

```text
/mcp/<production-provider-id>
/.well-known/oauth-protected-resource/mcp/<production-provider-id>
```

The first route serves MCP calls. The second publishes the information ChatGPT needs to
find the sign-in provider. Public reachability still requires Auth0 authentication for MCP
calls, followed by Luminary's permission checks.

If the API is private, provision a public HTTPS endpoint in your hosting platform or proxy.
Configure its DNS, certificate, and forwarding for these routes. Keep the API upstream and
database on the internal network; route requests through the gateway.

#### Example for a deployment using Nginx

The following is an illustrative fragment for the **existing API hostname's HTTPS server
block**, after its domain and certificate are configured. It forwards to an API listening
on the same host at port `3000`:

```nginx
location ^~ /mcp/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Authorization $http_authorization;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 300s;
}

location ^~ /.well-known/oauth-protected-resource/mcp/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_cache off;
}
```

The `proxy_pass` address must match the real upstream API. If the proxy and API run in
different containers or machines, use the API's internal service address and configured
port instead of `127.0.0.1:3000`. These rules belong to the API's gateway; the CMS frontend's
Nginx configuration is not necessarily that gateway.

The example preserves the request path and authorization header and avoids buffering or
caching MCP responses. Validate the complete gateway configuration before reloading it.
For Nginx, run `nginx -t` in the deployment environment, then reload through your normal
release process. For other gateways, apply the equivalent routing settings. See the
[Nginx proxy module reference](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

These examples assume the API has its own hostname with no path prefix. If it is mounted
under a prefix such as `/api`, also check the discovery URL emitted in `WWW-Authenticate`
and map that exact public URL to Luminary's discovery route.

Before enabling the provider, its MCP routes can return `404`; the public response checks
in P6 apply after configuration is saved.

### P4 Configure authentication for the production MCP URL

Use the identity provider already used by the production CMS. For Auth0, configure the MCP
API within that production tenant. Auth0 recommends isolating development and production
environments; the local development tenant is not a substitute for the existing production
sign-in system. See [Auth0 environment guidance](https://auth0.com/docs/get-started/auth0-overview/create-tenants/set-up-multiple-environments).

Follow the Auth0 instructions in [steps 5 through 8](#5-create-the-mcp-api-in-auth0), using
production values throughout:

1. Register a separate MCP API whose Identifier is the full **production** MCP URL and
   whose signing algorithm is `RS256`.
2. Enable resource parameter compatibility, the chosen client registration method, and
   access to the production CMS sign-in connection.
3. Configure user-delegated access for the intended AI clients.
   The local example's `All` setting covers current and future Auth0 API permissions;
   use explicit client grants if production policy requires restricting individual clients.
4. Enable and save **Allow Offline Access** on the API whose Identifier is the full production
   MCP URL. Verify the registered AI client's **Authorization Code** and **Refresh Token**
   grants, the requested `offline_access` scope, and the production tenant's discovery metadata.
   Use the [refresh-token checklist](#restore-a-disconnected-chatgpt-connection) for the checks;
   advertised tenant support alone does not confirm issuance for this API.
5. Add the production MCP URL to the account claims Action. For the example Action, set
   `mcpDomain` to that full URL without quotation marks.
6. Replace the example development audience in the Action with the production CMS audience.
   Preserve the production provider's existing claim namespace and user mappings.
7. Deploy the Action and ensure it is attached to the production Post Login trigger.

**Checkpoint:** the Action supports both production audiences, and the MCP API and AI client
are configured for refresh-token issuance.

### P5 Enable the production provider and grant editor access

In the production CMS:

1. Confirm intended editors have explicit membership of the appropriate groups.
2. Ensure privileged groups such as Super Admins are not assigned through global defaults.
3. Grant `McpView` for the intended Post or Tag groups and Language access, as described in
   [step 9](#9-grant-mcp-access-in-the-cms). Save each outer group editor.
4. Open the production auth provider and enable **AI connector (MCP)**.
5. Set the **MCP URL** to the full production endpoint and **CMS URL** to the public production
   CMS address.
6. Set **Allowed client IDs** according to your registration approach: leave it empty for
   the automatic registration path, or use the intended AI client IDs for an explicit allowlist.
7. Save and copy the URL from **Settings → AI connector (MCP)**.

Existing CMS Edit, Translate, and Publish permissions remain relevant to the actions
that use them. Enabling MCP does not require granting every editor administrator membership.

**Checkpoint:** the production CMS shows the intended public MCP URL and editor access is scoped correctly.

### P6 Verify reachability and authentication

From a computer outside the hosting server's private network, substitute the real production
address and provider ID in these commands:

```bash
curl --include 'https://api.example.com/.well-known/oauth-protected-resource/mcp/<production-provider-id>'
curl --include 'https://api.example.com/mcp/<production-provider-id>'
```

Expected results:

| Request                      | Expected result                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| Discovery document           | HTTP `200` and JSON containing the production MCP `resource` URL and production authorization server. |
| MCP endpoint without a token | HTTP `401` and a `WWW-Authenticate` header pointing to the correct discovery URL.                     |

A `401` here is the expected sign-in requirement. If you receive a website's HTML page,
a gateway error, or the wrong discovery address, correct the routing before connecting ChatGPT.

**Checkpoint:** both public routes reach the production API and advertise the correct sign-in provider.

### P7 Validate the integration and hand it over to editors

1. Coordinate with the ChatGPT workspace administrator to register the production endpoint
   using [step 12](#12-create-and-connect-the-chatgpt-plugin). Use a distinct name such as
   **Luminary Production** and complete the workspace's installation or publishing process.
2. Connect a designated editor test account using its normal production CMS sign-in.
3. Run `whoami` and confirm the returned identity and permissions match that CMS account.
4. Search and fetch an article the account is permitted to read.
5. Create or edit an agreed test draft and verify the result in the production CMS.
6. Repeat access checks with a restricted account to confirm unauthorized reads and writes
   are refused. Review the API logs for errors during these checks.
7. Provide editors with the production connector name, connection instructions, supported
   operations, known limitations, and the support contact for access or connection issues.

After handover, editors connect their own accounts using their normal production CMS login.
They do not need deployment access, ngrok, or Auth0 dashboard access. Workspace
publishing and availability follow [ChatGPT's custom MCP connection settings](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

The current client's confirmation capabilities still determine whether it can perform live
changes. A production HTTPS address does not change `canConfirmLiveChanges`. When it is
`false`, editors can continue permitted draft work and make live changes in the CMS.
The proposed CMS approval queue is a separate feature, not part of this setup.

**Checkpoint:** production identity, permitted operations, and access restrictions have been
verified, and editors have the information needed to connect and request support.

## Troubleshooting

| Symptom                                                        | Check and next step                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoami` returns an empty user profile or an unlinked warning  | Check the claim mappings, the Action's deployed code, the exact `mcpDomain` value, and its attachment to Post Login. Confirm you used the CMS account, then obtain a fresh token by reconnecting.                                                                                                                                     |
| The Action secret contains quotation marks                     | Remove the quotation marks, save and deploy, then reconnect. The URL must match the audience as a plain string.                                                                                                                                                                                                                       |
| Google sign-in is missing                                      | Promote the Google connection to domain level in the correct tenant. Promoting only the database connection does not enable Google.                                                                                                                                                                                                   |
| Discovery returns `404`                                        | Check the provider ID, saved MCP toggle and URL, and both allowed paths in the ngrok policy.                                                                                                                                                                                                                                          |
| ngrok reports an offline endpoint or cannot reach the upstream | Confirm the tunnel and local API are running. Check ngrok's terminal for network or DNS errors.                                                                                                                                                                                                                                       |
| Sign-in succeeds but the MCP endpoint rejects the token        | Compare the Auth0 MCP API Identifier, CMS MCP URL, and token audience reported in the Auth0 exchange log. Check resource compatibility and any client allowlist.                                                                                                                                                                      |
| `403` or no MCP access                                         | Verify saved `McpView` permissions on the target Post or Tag and on Language. Save the outer group editor after changing permissions.                                                                                                                                                                                                 |
| Chrome cannot connect but Firefox can                          | Use Firefox to continue. In Chrome, test with a clean profile or temporarily disable content blockers, then reload. A `runner.html` CSP error alone does not identify the connection failure.                                                                                                                                         |
| A working ChatGPT connection expires or cannot reconnect       | Follow the [refresh-token checklist](#restore-a-disconnected-chatgpt-connection): check the MCP API's saved Offline Access setting, client grants, requested scopes, and Auth0 discovery metadata; then create a fresh connector after corrections.                                                                                   |
| OAuth callback returns `OAUTH_OWNER_PROFILE_ID_MISSING`        | This occurred locally with Offline Access disabled; enabling it and creating a fresh connector restored access. Follow the [recovery checks](#restore-a-disconnected-chatgpt-connection). If it persists, retain the callback error and diagnostic ID for support.                                                                    |
| ChatGPT says it could not confirm the connection               | In browser developer tools, use Network to locate the connection request; a `backend-api` URL filter can help. Inspect its Response for `detail`, `error_code`, or `message`, including on HTTP 200 responses. A status from an image or background request does not diagnose the connection. Share only error text, not credentials. |
| Auth0 shows Failed Silent Auth for Luminary                    | Check the Application column. A failure for the CMS application is separate from a ChatGPT attempt; look at ChatGPT's own Login and Exchange events.                                                                                                                                                                                  |
| The draft exists through MCP but is missing in the CMS         | Confirm both post and translation were saved, the CMS uses the same API, English is selected, filters are reset, and the checkout includes undated-draft loading. Reload the CMS and allow its content download to finish.                                                                                                            |

Keep access tokens, refresh tokens, authorization codes, cookies, client secrets, and the
ngrok authtoken out of screenshots and shared logs.
