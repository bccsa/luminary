import configuration, { type Configuration } from "../configuration";
import { sharedBucketWarning } from "./sharedBucketWarning";

const limiter = (enabled: boolean) => ({
    enabled,
    freeStrikes: 1,
    baseBackoffMs: 1,
    maxBackoffMs: 1,
    strikeDecayMs: 1,
});

const config = (query: boolean, read: boolean, probe: boolean): Configuration => ({
    query: { rateLimit: limiter(query) } as Configuration["query"],
    sidecar: { rateLimit: { read: limiter(read), probe: limiter(probe) } },
});

describe("sharedBucketWarning", () => {
    it("warns with the default settings, where the /sidecar limiters are on and TRUST_PROXY is off", () => {
        const env = { ...process.env };
        delete process.env.TRUST_PROXY;
        delete process.env.SIDECAR_RATE_LIMIT_READ_ENABLED;
        delete process.env.SIDECAR_RATE_LIMIT_PROBE_ENABLED;
        try {
            const warning = sharedBucketWarning(
                configuration(),
                process.env.TRUST_PROXY === "true",
            );
            expect(warning).toContain("/sidecar reads");
            expect(warning).toContain("TRUST_PROXY=true");
        } finally {
            process.env = env;
        }
    });

    it("names only the limiters that are on", () => {
        const warning = sharedBucketWarning(config(true, false, true), false);
        expect(warning).toContain("/query and /fts");
        expect(warning).toContain("/sidecar probes");
        expect(warning).not.toContain("/sidecar reads");
    });

    it("says nothing when the proxy is trusted", () => {
        expect(sharedBucketWarning(config(true, true, true), true)).toBeUndefined();
    });

    it("says nothing when no limiter keys anonymous callers", () => {
        expect(sharedBucketWarning(config(false, false, false), false)).toBeUndefined();
    });
});
