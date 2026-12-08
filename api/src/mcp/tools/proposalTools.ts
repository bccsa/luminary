import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { proposalInputSchema } from "../../editorial/editorialProposal.service";
import { regroupInputSchema } from "../../editorial/regroupingProposal.service";
import { defineTool, ToolEnv, ToolError, toolResult } from "../mcpContext";
import { decodeCursor, encodeCursor } from "../mcpDocs";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const cursorSchema = z
    .object({
        providerId: z.string(),
        ts: z.number().finite().nonnegative(),
        id: z.uuid(),
    })
    .strict();

/** Proposals are saved separately; approval and application are available only in the CMS. */
export function registerProposalTools(server: McpServer, env: ToolEnv) {
    const caller = {
        user: env.session.user,
        providerId: env.session.providerId,
        readOptions: { mcp: true },
    };
    const proposals = env.deps.editorialProposalService;
    const withReviewLink = <T extends { id: string }>(proposal: T) => ({
        ...proposal,
        ...(env.session.settings.cmsUrl
            ? {
                  reviewUrl: `${env.session.settings.cmsUrl.replace(/\/$/, "")}/editorial-proposals/${proposal.id}`,
              }
            : {}),
    });
    defineTool(
        server,
        env,
        "propose_article_regrouping",
        {
            title: "Propose grouping an orphaned translation with its English article",
            description:
                "Submit a CMS-reviewed regrouping proposal. First read the full source translation and matching English reference using audit_article/find_article_matches/fetch. Fetch the destination Post and use all three latest versions. The source must have no English translation; the destination must have exactly one matching English reference and no duplicate language. Settings and visibility will be inherited from the destination. Local translation IDs, slugs and media fields stay unchanged; conflicting shared media must be aligned first. deleteEmptySource requests conditional cleanup, requiring a separate CMS confirmation; parents with media, remaining translations or incoming references are retained. Submission never moves or deletes anything. Only a CMS editor can approve and apply.",
            inputSchema: regroupInputSchema,
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        async (args) => {
            const result = await env.deps.regroupingProposalService.create(caller, args);
            env.deps.logger.info("MCP regrouping proposal submitted", {
                providerId: caller.providerId,
                userId: caller.user.userId,
                clientId: env.session.clientId,
                proposalId: result.id,
                targetId: result.targetId,
                duplicate: result.duplicate,
            });
            return toolResult(withReviewLink(result));
        },
    );
    defineTool(
        server,
        env,
        "propose_translation_change",
        {
            title: "Submit an article edit for review",
            description:
                "Save a pending proposal for an existing article translation, leaving the article unchanged. Fetch the current translation first and provide its version, the changed fields only, and a reason. Use this when an editor should review a substantial, structural or published-content edit. Translate permission on the article and language is required. Dates, publication state, parent/language changes and deletion are not supported. Identical retries return the original proposal. Editors approve and apply or reject proposals in the CMS; MCP cannot approve them.",
            inputSchema: proposalInputSchema,
            annotations: {
                readOnlyHint: false,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        async (args) => {
            const result = await proposals.create(caller, args);
            env.deps.logger.info("MCP editorial proposal submitted", {
                providerId: caller.providerId,
                userId: caller.user.userId,
                clientId: env.session.clientId,
                proposalId: result.id,
                targetId: result.targetId,
                duplicate: result.duplicate,
            });
            return toolResult(withReviewLink(result));
        },
    );
    defineTool(
        server,
        env,
        "get_change_proposal",
        {
            title: "Read a pending article proposal",
            description:
                "Read a proposal's reason, before/after fields, base version and stale flag. Changed body HTML is paged in bounded fragments: request every textPage from 0 to totalPages - 1, then concatenate in order to inspect all text. Current and original article/language permissions are rechecked. Reading does not apply changes.",
            inputSchema: z
                .object({ id: z.uuid(), textPage: z.number().int().min(0).optional() })
                .strict(),
            annotations: readOnly,
        },
        async (args) =>
            toolResult(withReviewLink(await proposals.get(caller, args.id, args.textPage))),
    );
    defineTool(
        server,
        env,
        "list_change_proposals",
        {
            title: "List pending article proposals",
            description:
                "List proposals in newest-first order within this identity provider and your current article/language permissions. Summaries omit before/after text; use get_change_proposal to inspect it. Always follow nextCursor when present, even after an empty page: permission filtering can hide a full storage page. No approvals or edits are applied.",
            inputSchema: z
                .object({
                    limit: z.number().int().min(1).max(20).default(10),
                    cursor: z.string().max(2048).optional(),
                })
                .strict(),
            annotations: readOnly,
        },
        async (args) => {
            const after = args.cursor ? decodeCursor(args.cursor, cursorSchema) : undefined;
            if (after && after.providerId !== caller.providerId)
                throw new ToolError("That proposal cursor belongs to a different provider");
            const result = await proposals.list(caller, args.limit, after);
            return toolResult({
                proposals: result.proposals.map(withReviewLink),
                ...(result.next
                    ? {
                          nextCursor: encodeCursor({
                              providerId: caller.providerId,
                              ...result.next,
                          }),
                      }
                    : {}),
            });
        },
    );
}
