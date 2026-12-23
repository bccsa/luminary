import { parentPort, workerData } from "node:worker_threads";
import { extractUrlArticle } from "./articleUrl";
import { ToolError } from "./toolError";

// Runs one article extraction off the API's event loop; started by `extractInWorker`.
const { html, sourceUrl, resolvedUrl } = workerData as Record<string, string>;
try {
    parentPort?.postMessage({ article: extractUrlArticle(html, sourceUrl, resolvedUrl) });
} catch (error) {
    parentPort?.postMessage({ error: error instanceof ToolError ? error.message : undefined });
}
