import {
    BadRequestException,
    Body,
    Controller,
    Get,
    Header,
    Param,
    Post,
    Query,
    Req,
    Res,
    UnauthorizedException,
    UseGuards,
} from "@nestjs/common";
import { FastifyReply, FastifyRequest } from "fastify";
import * as z from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { EditorialCaller, EditorialProposalService } from "./editorialProposal.service";
import { validateApiVersion } from "../validation/apiVersion";
import { McpRateLimiterService } from "../ratelimit/mcpRateLimiter.service";
import { RateLimitedException } from "../endpoints/requestPipeline";
import { decodeCursor, encodeCursor } from "../mcp/mcpDocs";

const cursorSchema = z
    .object({ providerId: z.string(), ts: z.number().finite().nonnegative(), id: z.uuid() })
    .strict();
const reviewSchema = z
    .object({
        apiVersion: z.string(),
        version: z.string().regex(/^[a-f0-9]{16}$/),
        decision: z.enum(["apply", "reject"]),
        comment: z.string().max(2000).optional(),
        confirmSourceRemoval: z.boolean().optional(),
    })
    .strict();

/** CMS review uses its normal API audience and CmsView, independently of MCP permission. */
@Controller("editorial-proposals")
@UseGuards(AuthGuard)
export class EditorialProposalController {
    constructor(
        private readonly proposals: EditorialProposalService,
        private readonly limiter: McpRateLimiterService,
    ) {}

    private caller(request: FastifyRequest, reply: FastifyReply): EditorialCaller {
        const providerId = request.headers["x-auth-provider-id"];
        if (
            !request.user?.userId ||
            request.user.anonymous ||
            typeof providerId !== "string" ||
            !providerId
        )
            throw new UnauthorizedException("Sign in to the CMS to review proposals");
        const key = `editorial:${providerId}:${request.user.userId}`;
        const gate = this.limiter.check(key);
        if (!gate.allowed) {
            const seconds = Math.ceil(gate.retryAfterMs / 1000);
            reply.header("Retry-After", seconds);
            throw new RateLimitedException("Too many proposal requests; retry later", seconds);
        }
        this.limiter.recordCall(key);
        return { providerId, user: request.user, readOptions: {} };
    }

    @Get()
    @Header("Cache-Control", "no-store")
    async list(
        @Query() query: Record<string, string>,
        @Req() request: FastifyRequest,
        @Res({ passthrough: true }) reply: FastifyReply,
    ) {
        await validateApiVersion(query.apiVersion);
        const caller = this.caller(request, reply);
        const limit = query.limit === undefined ? 10 : Number(query.limit);
        let cursor: z.infer<typeof cursorSchema> | undefined;
        try {
            cursor = query.cursor ? decodeCursor(query.cursor, cursorSchema) : undefined;
        } catch {
            throw new BadRequestException("Invalid proposal cursor");
        }
        if (cursor && cursor.providerId !== caller.providerId)
            throw new BadRequestException("Invalid proposal cursor");
        const result = await this.proposals.list(caller, limit, cursor);
        return {
            proposals: result.proposals,
            ...(result.next
                ? { nextCursor: encodeCursor({ providerId: caller.providerId, ...result.next }) }
                : {}),
        };
    }

    @Get(":id")
    @Header("Cache-Control", "no-store")
    async get(
        @Param("id") id: string,
        @Query() query: Record<string, string>,
        @Req() request: FastifyRequest,
        @Res({ passthrough: true }) reply: FastifyReply,
    ) {
        await validateApiVersion(query.apiVersion);
        if (!z.uuid().safeParse(id).success) throw new BadRequestException("Invalid proposal id");
        if (query.fullText !== undefined && !["true", "false"].includes(query.fullText))
            throw new BadRequestException("Invalid fullText option");
        return this.proposals.get(
            this.caller(request, reply),
            id,
            query.textPage === undefined ? 0 : Number(query.textPage),
            query.fullText === "true",
        );
    }

    @Post(":id/review")
    @Header("Cache-Control", "no-store")
    async review(
        @Param("id") id: string,
        @Body() body: unknown,
        @Req() request: FastifyRequest,
        @Res({ passthrough: true }) reply: FastifyReply,
    ) {
        const parsed = reviewSchema.safeParse(body);
        if (!parsed.success || !z.uuid().safeParse(id).success)
            throw new BadRequestException("Invalid review request");
        await validateApiVersion(parsed.data.apiVersion);
        return this.proposals.review(
            this.caller(request, reply),
            id,
            parsed.data.version,
            parsed.data.decision,
            parsed.data.comment,
            parsed.data.confirmSourceRemoval,
        );
    }
}
