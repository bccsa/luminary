import { McpServer } from "@modelcontextprotocol/server";
import { regroupInputSchema } from "../articleRegrouping.service";
import { admitChangeRequest } from "../../endpoints/requestPipeline";
import { confirmLiveChange } from "../confirmLiveChange";
import { defineTool, ToolEnv, toolResult } from "../mcpContext";
import { hashJson } from "../mcpDocs";

/** Historical tool name retained; this operation now applies the link directly. */
export function registerRegroupingTool(server: McpServer, env: ToolEnv) {
    defineTool(
        server,
        env,
        "propose_article_regrouping",
        {
            title: "Link an orphaned translation to its English article",
            description:
                "Applies regrouping directly with required mode: apply; no approval proposal is submitted. Old proposal requests without mode are rejected. Read the complete source and English reference with audit_article/find_article_matches/fetch first, then supply the latest translation, destination Post and English reference versions and a reason. The source must have no English translation; the destination must have one English reference and no translation in the source language. The translation keeps its ID, text, slug, dates and localized media, and inherits the destination's article settings and groups. Conflicting shared media are refused. Published content requires MCP user confirmation. The source article is always retained; deleteEmptySource must be false. Retry the exact same arguments after an interrupted request to finish safely.",
            inputSchema: regroupInputSchema,
            annotations: {
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: true,
                openWorldHint: false,
            },
        },
        async (args, ctx) => {
            const { session, deps } = env;
            admitChangeRequest(
                {
                    changeRequestService: deps.changeRequestService,
                    rateLimiter: deps.changeRequestRateLimiter,
                },
                session.user,
                session.identityKey,
            );
            const caller = {
                user: session.user,
                providerId: session.providerId,
                readOptions: { mcp: true },
            };
            const prepared = await deps.articleRegroupingService.prepare(caller, args);
            const operation = prepared.operation;
            if (operation.live && !prepared.resumed) {
                const answer = await confirmLiveChange(env, ctx, {
                    tool: "propose_article_regrouping",
                    docId: operation.targetId,
                    version: operation.baseVersion,
                    changeHash: hashJson({
                        request: operation.requestHash,
                        fingerprint: operation.baseFingerprint,
                    }),
                    describe: async () => deps.articleRegroupingService.describe(operation),
                });
                if (!("confirmed" in answer)) {
                    if (answer.answer)
                        deps.logger.info("MCP write not applied", {
                            providerId: session.providerId,
                            userId: session.user.userId,
                            clientId: session.clientId,
                            tool: "propose_article_regrouping",
                            docId: operation.targetId,
                            answer: answer.answer,
                        });
                    return answer.result;
                }
            }
            const result = await deps.articleRegroupingService.apply(caller, operation);
            deps.logger.info("MCP write", {
                providerId: caller.providerId,
                userId: caller.user.userId,
                clientId: session.clientId,
                tool: "propose_article_regrouping",
                docId: result.translationId,
                docType: "content",
                confirmed: operation.live,
                status: result.status,
                translationId: result.translationId,
                sourceArticleId: result.sourceArticleId,
                destinationArticleId: result.destinationArticleId,
                duplicate: result.duplicate,
            });
            return toolResult(result);
        },
    );
}
