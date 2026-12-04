import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { EditorialProposalController } from "./editorialProposal.controller";
import { EditorialProposalService } from "./editorialProposal.service";
import { IdentityCacheService } from "../auth/identityCache.service";
import { McpRateLimiterService } from "../ratelimit/mcpRateLimiter.service";
import { encodeCursor } from "../mcp/mcpDocs";

describe("CMS proposal endpoints (in-process HTTP, no database)", () => {
    let app: NestFastifyApplication;
    let proposals: any;
    let identity: jest.Mock;
    let limiter: any;
    const id = "00000000-0000-4000-8000-000000000001";
    const headers = { authorization: "Bearer cms-token", "x-auth-provider-id": "provider-1" };
    beforeEach(async () => {
        proposals = {
            list: jest.fn().mockResolvedValue({ proposals: [], next: { ts: 1000, id } }),
            get: jest.fn().mockResolvedValue({ id, status: "pending" }),
            review: jest.fn().mockResolvedValue({ id, status: "applied", applied: true }),
        };
        identity = jest.fn(async (token) => {
            if (token === "mcp-token") throw new UnauthorizedException("Wrong audience");
            return {
                userDetails: token
                    ? { userId: "editor-1", groups: ["g1"], accessMap: {} }
                    : { groups: [], anonymous: true },
            };
        });
        limiter = { check: jest.fn().mockReturnValue({ allowed: true }), recordCall: jest.fn() };
        const module = await Test.createTestingModule({
            controllers: [EditorialProposalController],
            providers: [
                { provide: EditorialProposalService, useValue: proposals },
                { provide: IdentityCacheService, useValue: { resolveOrDefault: identity } },
                { provide: McpRateLimiterService, useValue: limiter },
            ],
        }).compile();
        app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
        await app.init();
        await app.getHttpAdapter().getInstance().ready();
    });
    afterEach(() => app.close());

    it("uses the authenticated CMS identity and read scope; requires no MCP permission", async () => {
        const response = await app.inject({
            url: "/editorial-proposals?apiVersion=0.0.0",
            headers,
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(proposals.list).toHaveBeenCalledWith(
            expect.objectContaining({
                providerId: "provider-1",
                user: expect.objectContaining({ userId: "editor-1" }),
                readOptions: {},
            }),
            10,
            undefined,
        );
        expect(response.json().nextCursor).toBeDefined();
    });

    it("rejects anonymous access and MCP-audience tokens", async () => {
        expect(
            (await app.inject({ url: "/editorial-proposals?apiVersion=0.0.0" })).statusCode,
        ).toBe(401);
        expect(
            (
                await app.inject({
                    url: "/editorial-proposals?apiVersion=0.0.0",
                    headers: { ...headers, authorization: "Bearer mcp-token" },
                })
            ).statusCode,
        ).toBe(401);
        expect(proposals.list).not.toHaveBeenCalled();
    });

    it("forwards a conditional approval but rejects client-selected ownership", async () => {
        const payload = {
            apiVersion: "0.0.0",
            version: "0123456789abcdef",
            decision: "apply",
            comment: "Reviewed",
        };
        const response = await app.inject({
            method: "POST",
            url: `/editorial-proposals/${id}/review`,
            headers,
            payload,
        });
        expect(response.statusCode).toBe(201);
        expect(proposals.review).toHaveBeenCalledWith(
            expect.objectContaining({ providerId: "provider-1", readOptions: {} }),
            id,
            payload.version,
            "apply",
            "Reviewed",
            undefined,
        );
        expect(
            (
                await app.inject({
                    method: "POST",
                    url: `/editorial-proposals/${id}/review`,
                    headers,
                    payload: { ...payload, reviewedBy: "other-editor" },
                })
            ).statusCode,
        ).toBe(400);
        expect(proposals.review).toHaveBeenCalledTimes(1);
    });

    it("forwards the editor's separate source-removal confirmation", async () => {
        const response = await app.inject({
            method: "POST",
            url: `/editorial-proposals/${id}/review`,
            headers,
            payload: {
                apiVersion: "0.0.0",
                version: "0123456789abcdef",
                decision: "apply",
                confirmSourceRemoval: true,
            },
        });
        expect(response.statusCode).toBe(201);
        expect(proposals.review).toHaveBeenCalledWith(
            expect.anything(),
            id,
            "0123456789abcdef",
            "apply",
            undefined,
            true,
        );
    });

    it("forwards a body page and rejects foreign-provider cursors before service execution", async () => {
        expect(
            (
                await app.inject({
                    url: `/editorial-proposals/${id}?apiVersion=0.0.0&textPage=2`,
                    headers,
                })
            ).statusCode,
        ).toBe(200);
        expect(proposals.get).toHaveBeenCalledWith(expect.anything(), id, 2, false);
        const cursor = encodeCursor({ providerId: "other-provider", ts: 1000, id });
        expect(
            (
                await app.inject({
                    url: `/editorial-proposals?apiVersion=0.0.0&cursor=${cursor}`,
                    headers,
                })
            ).statusCode,
        ).toBe(400);
        expect(proposals.list).not.toHaveBeenCalled();
    });

    it("returns service permission errors and rate-limit retry information", async () => {
        proposals.review.mockRejectedValue(new ForbiddenException("Publish permission required"));
        const response = await app.inject({
            method: "POST",
            url: `/editorial-proposals/${id}/review`,
            headers,
            payload: { apiVersion: "0.0.0", version: "0123456789abcdef", decision: "apply" },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json().message).toBe("Publish permission required");
        limiter.check.mockReturnValue({ allowed: false, retryAfterMs: 1500 });
        const blocked = await app.inject({ url: "/editorial-proposals?apiVersion=0.0.0", headers });
        expect(blocked.statusCode).toBe(429);
        expect(blocked.headers["retry-after"]).toBe("2");
    });
});
