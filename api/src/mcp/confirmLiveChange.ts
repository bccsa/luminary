import { inputRequired, inputResponse, type ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod";
import {
    clientCanElicit,
    LiveChangeState,
    ToolEnv,
    toolErrorResult,
    toolResult,
} from "./mcpContext";

const DEFAULT_LABEL = "Apply this change";

// Pre-ticked: pressing accept is the confirmation, and unticking the box is a way to say no.
const confirmSchema = (label: string) =>
    z.object({ confirm: z.boolean().default(true).describe(label) });

/** How the user answered when they didn't confirm. */
export type ConfirmAnswer = "declined" | "cancelled" | "unticked";

/** Returned when a live change can't be put to the human. */
export const CANNOT_CONFIRM_MESSAGE =
    "This change affects live content and needs your confirmation, which this app can't ask for. " +
    "Make the change in the Luminary CMS, or save it as a draft instead.";

/** The confirmation state carried by a retried call, already integrity-checked by the SDK. */
export function pendingConfirmation(ctx: ServerContext): LiveChangeState | undefined {
    return ctx.mcpReq.requestState?.<LiveChangeState>();
}

/**
 * Asks the human, through MCP elicitation, to confirm a change to live content. `describe`
 * returns the text they see; the server writes it (see `changeSummary.ts`).
 *
 * Resolves `{ confirmed: true }` when the human accepted this exact change; otherwise `{ result }`
 * to return from the tool: the elicitation request itself, the user's refusal (with `answer`), or
 * an error. Clients that can't elicit get an error (`unavailable`): there is no fallback.
 */
export async function confirmLiveChange(
    env: ToolEnv,
    ctx: ServerContext,
    change: LiveChangeState & {
        describe: () => Promise<string>;
        label?: string;
        unavailable?: string;
    },
): Promise<{ confirmed: true } | { result: unknown; answer?: ConfirmAnswer }> {
    const { describe, label = DEFAULT_LABEL, unavailable, ...binding } = change;
    const codec = env.deps.confirmCodec;
    if (!codec || !clientCanElicit(ctx))
        return { result: toolErrorResult(unavailable ?? CANNOT_CONFIRM_MESSAGE) };
    const schema = confirmSchema(label);

    const state = pendingConfirmation(ctx);
    if (!state) {
        return {
            result: inputRequired({
                inputRequests: {
                    confirm: inputRequired.elicit({
                        message: await describe(),
                        requestedSchema: schema,
                    }),
                },
                requestState: await codec.mint(binding, ctx),
            }),
        };
    }

    if (
        state.tool !== binding.tool ||
        state.docId !== binding.docId ||
        state.version !== binding.version ||
        state.changeHash !== binding.changeHash
    ) {
        return {
            result: toolErrorResult(
                "The document or the change differs from what was confirmed, so nothing was changed. Fetch the document and try again.",
            ),
        };
    }

    const answer = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (answer.kind !== "elicit") {
        return { result: toolErrorResult("No confirmation was received, so nothing was changed.") };
    }
    if (answer.action === "accept") {
        const content = schema.safeParse(answer.content ?? {});
        if (content.success && content.data.confirm) return { confirmed: true };
    }

    const refusal: Record<string, [ConfirmAnswer, string]> = {
        accept: ["unticked", `the user accepted without ticking '${label}'`],
        decline: ["declined", "declined by the user"],
        cancel: ["cancelled", "cancelled by the user"],
    };
    const [userAnswer, reason] = refusal[answer.action];
    return { answer: userAnswer, result: toolResult({ status: "not_applied", reason }) };
}
