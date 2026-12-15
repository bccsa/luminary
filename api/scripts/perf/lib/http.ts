import * as zlib from "node:zlib";
import { PerfConfig } from "./config";

/** Parsed `X-Perf-Trace` header — the API's own per-phase view of the request. */
export type ServerTrace = {
    r: string;
    t: number;
    s: Record<string, number>;
    db: { find: number; get: number; view: number; write: number; other: number; ms: number };
    m: Record<string, unknown>;
};

export type Timed<T = any> = {
    ok: boolean;
    status: number;
    /** Wall-clock ms measured by the client, including network and (de)serialization. */
    ms: number;
    /**
     * Time to first byte: request start → response headers received. `fetch` resolves on
     * headers, so this is the wait before any body arrives — dominated by the API's handler
     * (the API buffers, serialises and compresses the whole body before the first byte).
     */
    firstByteMs: number;
    /** Body download time: `ms - firstByteMs`. ~0 on localhost; the real network cost remotely. */
    transferMs: number;
    /** Decoded response body size in bytes — what the client parses. */
    bytes: number;
    /**
     * Brotli-compressed size of the same body, computed locally. The API compresses with
     * @fastify/compress (br preferred) and sends chunked, so the true wire size is not
     * recoverable from the response; this is the closest honest estimate of it.
     */
    wireBytes: number;
    trace?: ServerTrace;
    body?: T;
    error?: string;
};

export class ApiClient {
    constructor(private readonly config: PerfConfig) {}

    get headers(): Record<string, string> {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (this.config.token) headers["Authorization"] = `Bearer ${this.config.token}`;
        if (this.config.providerId) headers["x-auth-provider-id"] = this.config.providerId;
        return headers;
    }

    async post<T = any>(
        path: string,
        body: unknown,
        keepBody = false,
        measureWire = false,
    ): Promise<Timed<T>> {
        return this.send("POST", path, JSON.stringify(body), keepBody, measureWire);
    }

    async get<T = any>(path: string, keepBody = false, measureWire = false): Promise<Timed<T>> {
        return this.send("GET", path, undefined, keepBody, measureWire);
    }

    private async send<T>(
        method: string,
        path: string,
        body: string | undefined,
        keepBody: boolean,
        measureWire: boolean,
    ): Promise<Timed<T>> {
        const start = performance.now();
        try {
            const res = await fetch(`${this.config.baseUrl}${path}`, {
                method,
                headers: this.headers,
                body,
            });
            const firstByteMs = performance.now() - start;
            // Drain the body before stopping the clock — a timing that excludes transfer
            // would understate large sync responses, which is exactly what we're measuring.
            const text = await res.text();
            const ms = performance.now() - start;

            return {
                ok: res.ok,
                status: res.status,
                ms,
                firstByteMs,
                transferMs: ms - firstByteMs,
                bytes: Buffer.byteLength(text),
                wireBytes: measureWire ? compressedSize(text) : 0,
                trace: parseTrace(res.headers.get("x-perf-trace")),
                body: keepBody ? safeJson<T>(text) : undefined,
                error: res.ok ? undefined : text.slice(0, 300),
            };
        } catch (err: any) {
            const ms = performance.now() - start;
            return {
                ok: false,
                status: 0,
                ms,
                firstByteMs: ms,
                transferMs: 0,
                bytes: 0,
                wireBytes: 0,
                // undici reports every network failure as "fetch failed"; the cause says which.
                error: [err?.message ?? String(err), err?.cause?.code ?? err?.cause?.message]
                    .filter(Boolean)
                    .join(": "),
            };
        }
    }
}

/**
 * Brotli is CPU-heavy enough to distort a measurement if run on every response: under load it
 * blocks the audit client's own event loop and surfaces as queueing the server never caused.
 * Callers opt in, and the latency suite does so once per request shape.
 *
 * Bodies above this are sampled rather than fully compressed — brotli on megabytes is slow.
 */
const COMPRESS_SAMPLE_LIMIT = 2_000_000;

function compressedSize(text: string): number {
    if (!text) return 0;
    try {
        if (text.length <= COMPRESS_SAMPLE_LIMIT) {
            return zlib.brotliCompressSync(new Uint8Array(Buffer.from(text))).length;
        }
        // Extrapolate from a prefix so a multi-megabyte sync response doesn't dominate the run.
        const sample = text.slice(0, COMPRESS_SAMPLE_LIMIT);
        const ratio =
            zlib.brotliCompressSync(new Uint8Array(Buffer.from(sample))).length /
            Buffer.byteLength(sample);
        return Math.round(Buffer.byteLength(text) * ratio);
    } catch {
        return 0;
    }
}

function parseTrace(header: string | null): ServerTrace | undefined {
    if (!header) return undefined;
    try {
        return JSON.parse(header) as ServerTrace;
    } catch {
        return undefined;
    }
}

function safeJson<T>(text: string): T | undefined {
    try {
        return JSON.parse(text) as T;
    } catch {
        return undefined;
    }
}
