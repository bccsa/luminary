import Fastify, { FastifyInstance } from "fastify";
import { resetPerfTraceFlag, span } from "./perfTrace";
import { registerPerfTraceHooks } from "./perfTrace.hooks";

describe("registerPerfTraceHooks", () => {
    let fastify: FastifyInstance;
    let logger: { info: jest.Mock };
    let appGet: jest.Mock;

    async function start(env: Record<string, string>) {
        Object.assign(process.env, env);
        resetPerfTraceFlag();
        fastify = Fastify();
        logger = { info: jest.fn() };
        appGet = jest.fn().mockReturnValue(logger);
        registerPerfTraceHooks({
            getHttpAdapter: () => ({ getInstance: () => fastify }),
            get: appGet,
        } as any);
        fastify.get("/items/:id", async () => {
            await span("work", async () => undefined);
            return { ok: true };
        });
        fastify.get("/slow", async () => {
            await new Promise((resolve) => setTimeout(resolve, 80));
            return { ok: true };
        });
        fastify.get("/broken", async () => {
            throw new Error("boom");
        });
        await fastify.ready();
    }

    afterEach(async () => {
        await fastify.close();
        delete process.env.PERF_TRACE;
        delete process.env.PERF_TRACE_MIN_MS;
        resetPerfTraceFlag();
    });

    it("logs one line per request with the route pattern, status, phases and DB calls", async () => {
        await start({ PERF_TRACE: "true" });

        const res = await fastify.inject({ method: "GET", url: "/items/42?secret=abc" });

        expect(res.headers["x-perf-trace"]).toBeDefined();
        expect(logger.info).toHaveBeenCalledTimes(1);
        const [message, entry] = logger.info.mock.calls[0];
        expect(message).toBe("Perf trace");
        expect(entry).toMatchObject({
            route: "GET /items/:id",
            status: 200,
            spans: { work: expect.any(Number) },
            db: { find: 0, get: 0, view: 0, write: 0, other: 0, ms: 0 },
            meta: { bytes: 11 },
        });
        expect(entry.totalMs).toBeGreaterThanOrEqual(0);
        expect(JSON.stringify(entry)).not.toContain("secret");
    });

    it("logs the final status of a failed request", async () => {
        await start({ PERF_TRACE: "true" });

        await fastify.inject({ method: "GET", url: "/broken" });

        expect(logger.info.mock.calls[0][1]).toMatchObject({ route: "GET /broken", status: 500 });
    });

    it("labels a URL that matches no route without logging the URL", async () => {
        await start({ PERF_TRACE: "true" });

        await fastify.inject({ method: "GET", url: "/no/such/path?token=abc" });

        const entry = logger.info.mock.calls[0][1];
        expect(entry).toMatchObject({ route: "GET (no route)", status: 404 });
        expect(JSON.stringify(entry)).not.toContain("token");
    });

    it("logs only requests at least PERF_TRACE_MIN_MS slow, and still sets the header", async () => {
        await start({ PERF_TRACE: "true", PERF_TRACE_MIN_MS: "50" });

        const fast = await fastify.inject({ method: "GET", url: "/items/1" });
        await fastify.inject({ method: "GET", url: "/slow" });

        expect(fast.headers["x-perf-trace"]).toBeDefined();
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.info.mock.calls[0][1]).toMatchObject({ route: "GET /slow" });
        expect(logger.info.mock.calls[0][1].totalMs).toBeGreaterThanOrEqual(50);
    });

    it("logs every request when PERF_TRACE_MIN_MS is not a number", async () => {
        await start({ PERF_TRACE: "true", PERF_TRACE_MIN_MS: "slow" });

        await fastify.inject({ method: "GET", url: "/items/1" });

        expect(logger.info).toHaveBeenCalledTimes(1);
    });

    it("adds no header, no log line and no logger lookup when PERF_TRACE is off", async () => {
        await start({});

        const res = await fastify.inject({ method: "GET", url: "/items/1" });

        expect(res.headers["x-perf-trace"]).toBeUndefined();
        expect(logger.info).not.toHaveBeenCalled();
        expect(appGet).not.toHaveBeenCalled();
    });
});
