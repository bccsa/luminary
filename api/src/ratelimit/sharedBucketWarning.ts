import type { Configuration } from "../configuration";

/**
 * The startup warning for rate limiters that key anonymous callers by IP while the API does not trust
 * a reverse proxy's X-Forwarded-For: behind such a proxy every anonymous caller has the proxy's IP,
 * so they all share one allowance. Undefined when there is nothing to warn about.
 */
export function sharedBucketWarning(
    config: Configuration,
    trustProxy: boolean,
): string | undefined {
    if (trustProxy) return undefined;

    const limited = [
        config.query?.rateLimit?.enabled && "/query and /fts",
        config.sidecar?.rateLimit?.read?.enabled && "/sidecar reads",
        config.sidecar?.rateLimit?.probe?.enabled && "/sidecar probes",
    ].filter(Boolean);
    if (!limited.length) return undefined;

    return (
        `TRUST_PROXY is not "true", so anonymous callers are rate limited by the IP they connect from ` +
        `(${limited.join(", ")}). Behind a reverse proxy or CDN that is the proxy's IP, and all ` +
        `anonymous callers share one allowance. Set TRUST_PROXY=true when the API runs behind a ` +
        `trusted proxy that sets X-Forwarded-For; ignore this if clients reach the API directly.`
    );
}
