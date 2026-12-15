import { NestFastifyApplication } from "@nestjs/platform-fastify";
import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import type { Logger } from "winston";
import {
    currentTrace,
    PerfTrace,
    perfTraceEnabled,
    runWithTrace,
    serializeTrace,
    traceLogEntry,
} from "./perfTrace";

const TRACE_KEY = Symbol("perfTrace");

/**
 * Attach per-request tracing at the Fastify lifecycle rather than as a Nest interceptor:
 * `onRequest` runs before guards, so the auth guard's identity resolution (and the DB
 * round trips it makes) lands inside the same trace.
 */
export function registerPerfTraceHooks(app: NestFastifyApplication): void {
    if (!perfTraceEnabled()) return;

    const fastify = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
    const logger = app.get<Logger>(WINSTON_MODULE_PROVIDER);
    const minMs = logMinMs();

    fastify.addHook("onRequest", (request: FastifyRequest, _reply: FastifyReply, done) => {
        runWithTrace(routeLabel(request), () => {
            (request as any)[TRACE_KEY] = currentTrace();
            done();
        });
    });

    fastify.addHook("onSend", (request: FastifyRequest, reply: FastifyReply, payload, done) => {
        const trace = (request as any)[TRACE_KEY] as PerfTrace | undefined;
        if (trace) {
            if (typeof payload === "string") trace.meta.bytes = Buffer.byteLength(payload);
            else if (Buffer.isBuffer(payload)) trace.meta.bytes = payload.length;
            reply.header("X-Perf-Trace", serializeTrace(trace));
        }
        done(null, payload);
    });

    // Logged on response rather than on send: the status is final and the time includes the send.
    fastify.addHook("onResponse", (request: FastifyRequest, reply: FastifyReply, done) => {
        const trace = (request as any)[TRACE_KEY] as PerfTrace | undefined;
        if (trace) {
            const entry = traceLogEntry(trace, reply.statusCode);
            if (entry.totalMs >= minMs) logger.info("Perf trace", entry);
        }
        done();
    });
}

/** `PERF_TRACE_MIN_MS`: log only requests at least this slow. Unset or invalid logs every request. */
function logMinMs(): number {
    const ms = Number(process.env.PERF_TRACE_MIN_MS);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function routeLabel(request: FastifyRequest): string {
    // The matched pattern only: a raw URL would put query strings into the logs.
    const path = (request as any).routeOptions?.url ?? "(no route)";
    return `${request.method} ${path}`;
}
