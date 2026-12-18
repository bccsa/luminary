import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import * as ipaddr from "ipaddr.js";
import { Readability, isProbablyReaderable } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { sanitizeContentText } from "../util/sanitizeContentText";
import { ToolError } from "./mcpContext";

const MAX_BYTES = 2_000_000;
const MAX_ELEMENTS = 30_000;
const MAX_TEXT_CHARS = 60_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

export type UrlArticle = {
    sourceUrl: string;
    resolvedUrl: string;
    title: string;
    summary: string;
    author?: string;
    language?: string;
    text: string;
    warnings: string[];
};

/** Only public HTTPS pages; never send user credentials, cookies or MCP tokens upstream. */
export function articleUrl(value: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new ToolError("Give an absolute HTTPS article URL.");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port)
        throw new ToolError("Article URLs must use HTTPS on port 443, without credentials.");
    const host = url.hostname.replace(/\.$/, "").toLowerCase();
    if (/^(localhost|.*\.(localhost|local|internal))$/.test(host))
        throw new ToolError("Article URLs must resolve only to public internet addresses.");
    url.hash = "";
    return url;
}

export function isPublicArticleAddress(value: string): boolean {
    try {
        // process() unwraps IPv4-mapped IPv6 before checking its range.
        return ipaddr.process(value).range() === "unicast";
    } catch {
        return false;
    }
}

type Address = { address: string; family: number };

async function publicAddress(url: URL, signal: AbortSignal): Promise<Address> {
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    let abort: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
    });
    try {
        const addresses = await Promise.race([
            isIP(hostname)
                ? Promise.resolve([{ address: hostname, family: isIP(hostname) }])
                : lookup(hostname, { all: true, verbatim: true }),
            aborted,
        ]);
        if (!addresses.length || addresses.some((a) => !isPublicArticleAddress(a.address)))
            throw new ToolError("Article URLs must resolve only to public internet addresses.");
        return addresses[0];
    } finally {
        signal.removeEventListener("abort", abort);
    }
}

type HtmlResponse = { html?: string; location?: string };

/** The validated IP is pinned to this connection, closing the DNS-rebinding window. */
function requestHtml(url: URL, address: Address, signal: AbortSignal): Promise<HtmlResponse> {
    return new Promise((resolve, reject) => {
        const req = request(
            url,
            {
                signal,
                agent: false,
                family: address.family,
                lookup: (_host, _options, callback) =>
                    callback(null, address.address, address.family),
                headers: {
                    Accept: "text/html, application/xhtml+xml",
                    "Accept-Encoding": "gzip, deflate, br",
                    "User-Agent": "Luminary-Article-Import/1.0",
                },
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                    resolve({ location: res.headers.location });
                    res.destroy();
                    return;
                }
                const fail = (message: string) => {
                    reject(new ToolError(message));
                    res.destroy();
                };
                if (status < 200 || status >= 300) {
                    fail(
                        `The article website returned HTTP ${status}. Only publicly accessible pages can be imported.`,
                    );
                    return;
                }
                const contentType = res.headers["content-type"] ?? "";
                if (!/^(text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType)) {
                    fail(
                        "The URL did not return an HTML article. PDF, image and other file imports are not supported.",
                    );
                    return;
                }
                if (Number(res.headers["content-length"]) > MAX_BYTES) {
                    fail("The article page exceeds the 2 MB download limit.");
                    return;
                }
                const chunks: Buffer[] = [];
                let size = 0;
                res.on("error", reject);
                res.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > MAX_BYTES) fail("The article page exceeds the 2 MB download limit.");
                    else chunks.push(chunk);
                });
                res.on("end", () => {
                    try {
                        let bytes = Buffer.concat(chunks);
                        const encoding = res.headers["content-encoding"]?.toLowerCase();
                        const options = { maxOutputLength: MAX_BYTES };
                        if (encoding === "gzip") bytes = gunzipSync(bytes, options);
                        else if (encoding === "deflate") bytes = inflateSync(bytes, options);
                        else if (encoding === "br") bytes = brotliDecompressSync(bytes, options);
                        else if (encoding && encoding !== "identity")
                            throw new Error("Unsupported encoding");
                        const charset =
                            contentType.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1] ??
                            bytes
                                .subarray(0, 4096)
                                .toString("latin1")
                                .match(/<meta\s[^>]*charset\s*=\s*["']?([^\s;"'/>]+)/i)?.[1] ??
                            "utf-8";
                        resolve({ html: new TextDecoder(charset).decode(bytes) });
                    } catch {
                        reject(
                            new ToolError(
                                "The article response could not be decoded or exceeds the 2 MB decompressed limit.",
                            ),
                        );
                    }
                });
            },
        );
        req.on("error", reject);
        req.end();
    });
}

export async function fetchArticleHtml(value: string): Promise<{ html: string; url: string }> {
    let url = articleUrl(value);
    const controller = new AbortController();
    const timeout = setTimeout(
        () =>
            controller.abort(
                new ToolError(
                    "The article website did not respond within 15 seconds. Try again later.",
                ),
            ),
        TIMEOUT_MS,
    );
    try {
        for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            const address = await publicAddress(url, controller.signal);
            const response = await requestHtml(url, address, controller.signal);
            if (response.html !== undefined) return { html: response.html, url: url.href };
            if (redirects === MAX_REDIRECTS)
                throw new ToolError(
                    "The article URL redirects more than three times. Use the final article URL instead.",
                );
            url = articleUrl(new URL(response.location, url).href);
        }
    } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (error instanceof ToolError) throw error;
        throw new ToolError(
            "The article website could not be reached. Check the public HTTPS URL and try again.",
        );
    } finally {
        clearTimeout(timeout);
    }
}

/** A passive DOM: no scripts execute and no images, stylesheets or subresources are fetched. */
export function extractUrlArticle(
    html: string,
    sourceUrl: string,
    resolvedUrl: string,
): UrlArticle {
    const { document } = parseHTML(html);
    if (document.querySelectorAll("*").length > MAX_ELEMENTS)
        throw new ToolError(
            "The page is too complex to extract. Use an article-only HTML export instead.",
        );
    // Ignore <base> supplied by the page. Resolve links against the actual response URL.
    document.querySelectorAll("base").forEach((node) => node.remove());
    Object.defineProperty(document, "baseURI", { value: resolvedUrl });
    Object.defineProperty(document, "documentURI", { value: resolvedUrl });
    const hasMedia = !!document.querySelector(
        "img, picture, video, audio, iframe, object, embed, meta[property='og:image']",
    );
    if (!isProbablyReaderable(document as unknown as Document))
        throw new ToolError(
            "No readable article body was found. The page may require JavaScript or sign-in; use an article HTML export instead.",
        );

    let article: ReturnType<Readability["parse"]>;
    try {
        article = new Readability(document as unknown as Document, {
            maxElemsToParse: MAX_ELEMENTS,
            charThreshold: 150,
        }).parse();
    } catch {
        throw new ToolError(
            "The article body could not be extracted. Use an article HTML export instead.",
        );
    }
    if (
        !article?.title?.trim() ||
        !article.content ||
        (article.textContent?.trim().length ?? 0) < 150
    )
        throw new ToolError(
            "No complete article title and body were found. Use an article HTML export instead.",
        );

    const { document: body } = parseHTML(`<html><body>${article.content}</body></html>`);
    const warnings: string[] = [];
    if (hasMedia)
        warnings.push(
            "Images, audio, video and embeds are not imported. Add media in the Luminary CMS.",
        );
    if (body.querySelector("table"))
        warnings.push(
            "Tables are converted to text because Luminary's article editor does not support tables.",
        );
    body.querySelectorAll("td, th").forEach((cell) => cell.append(" "));
    body.querySelectorAll("tr").forEach((row) => row.append(body.createElement("br")));
    const text = sanitizeContentText(body.body.innerHTML);
    if (text.length > MAX_TEXT_CHARS)
        throw new ToolError(
            "The extracted article exceeds 60,000 HTML characters. Nothing was truncated; use an article HTML export instead.",
        );
    const visible = parseHTML(`<html><body>${text}</body></html>`).document.body.textContent;
    if (visible.trim().length < 150)
        throw new ToolError(
            "No readable article body remains after removing unsupported HTML. Use an article HTML export instead.",
        );
    warnings.push(
        "Automatic extraction may omit page content. Review the imported draft against the source before publishing.",
    );
    const clean = (value: string, max: number) => value?.replace(/\s+/g, " ").trim().slice(0, max);
    return {
        sourceUrl: articleUrl(sourceUrl).href,
        resolvedUrl,
        title: clean(article.title, 500),
        summary: clean(article.excerpt ?? "", 5000),
        ...(article.byline ? { author: clean(article.byline, 500) } : {}),
        ...(article.lang ? { language: article.lang } : {}),
        text,
        warnings,
    };
}

export async function readArticleUrl(url: string): Promise<UrlArticle> {
    const fetched = await fetchArticleHtml(url);
    return extractUrlArticle(fetched.html, url, fetched.url);
}
