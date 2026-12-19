import { serverError } from "../config";

const customHeaders: Record<string, string> = {};

/** An HTTP failure whose server message can be shown by an interactive caller. */
export class HttpRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

/**
 * Set a global HTTP header that will be sent with every request made through HttpReq.
 * Headers set this way are in-memory only and do not persist across page reloads —
 * clients are responsible for re-applying them on boot.
 */
export function setCustomHeader(name: string, value: string) {
    customHeaders[name] = value;
}

/**
 * Remove a previously set global HTTP header.
 */
export function removeCustomHeader(name: string) {
    delete customHeaders[name];
}

/**
 * Handle HTTP responses, signalling 5xx errors via the serverError ref so
 * consumers can show a localized notification.
 */
async function handleResponse(res: Response, throwOnError = false) {
    if (res.ok) {
        return res.json().catch((err) => {
            if (throwOnError)
                throw new Error(
                    "The server returned an unreadable response. Reload before trying again.",
                );
            console.log(err.message);
        });
    }

    if (throwOnError) {
        const body = await res.json().catch(() => undefined);
        const message =
            typeof body?.message === "string" ? body.message : `Request failed (${res.status})`;
        if (res.status >= 500) serverError.value = { status: res.status, message };
        throw new HttpRequestError(message, res.status);
    }

    if (res.status >= 500) {
        let message: string | undefined;
        try {
            const body = await res.json();
            if (body.message) message = body.message;
        } catch {
            // Body may be empty or non-JSON; leave message undefined.
        }
        serverError.value = { status: res.status, message };
        return undefined;
    }

    // Client error (4xx) - warn and return undefined
    console.warn(`HTTP error: ${res.status} ${res.statusText}`);
    return undefined;
}

/**
 * Outcome of a request whose caller acts on the status code. `status` is `0` when no
 * response arrived (network failure, aborted request). `body` is the parsed JSON, or
 * `undefined` when there was none or it did not parse.
 */
export type HttpStatusResponse<B = unknown> = {
    status: number;
    body?: B;
};

export class HttpReq<T> {
    private apiUrl: string;

    constructor(apiUrl: string) {
        this.apiUrl = apiUrl;
    }

    private getUrl() {
        const schema = "https://";
        const regex = /^https?:\/\//;
        return regex.test(this.apiUrl) ? this.apiUrl : `${schema}${this.apiUrl}`;
    }

    async getWithQueryParams(
        endpoint: string,
        params: Record<string, string>,
        options: { throwOnError?: boolean } = {},
    ) {
        const headers: any = { ...customHeaders };

        try {
            const queryParams = new URLSearchParams(params);
            const res = await fetch(`${this.getUrl()}/${endpoint}?${queryParams}`, {
                method: "GET",
                headers: headers,
                ...(options.throwOnError ? { cache: "no-store" as const } : {}),
            });
            return await handleResponse(res, options.throwOnError);
        } catch (err) {
            if (options.throwOnError) throw err;
            console.log(err);
        }
    }

    /**
     * GET that reports the status code instead of collapsing every failure to `undefined`.
     * It leaves reporting to the caller, so a 5xx is not signalled through `serverError`.
     */
    async getWithStatus<B = unknown>(
        endpoint: string,
        params: Record<string, string>,
    ): Promise<HttpStatusResponse<B>> {
        let res: Response;
        try {
            const queryParams = new URLSearchParams(params);
            res = await fetch(`${this.getUrl()}/${endpoint}?${queryParams}`, {
                method: "GET",
                headers: { ...customHeaders },
            });
        } catch {
            return { status: 0 };
        }

        try {
            return { status: res.status, body: await res.json() };
        } catch {
            return { status: res.status };
        }
    }

    /**
     * JSON POST that reports the status code instead of collapsing every failure to `undefined`.
     * It leaves reporting to the caller, so a 5xx is not signalled through `serverError`.
     */
    async postWithStatus<B = unknown>(endpoint: string, body: T): Promise<HttpStatusResponse<B>> {
        let res: Response;
        try {
            res = await fetch(`${this.getUrl()}/${endpoint}`, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...customHeaders },
                body: JSON.stringify(body),
            });
        } catch {
            return { status: 0 };
        }

        try {
            return { status: res.status, body: await res.json() };
        } catch {
            return { status: res.status };
        }
    }

    async post(endpoint: string, query: T | FormData, options: { throwOnError?: boolean } = {}) {
        try {
            const isFormData = query instanceof FormData;
            const headers: any = {
                ...(!isFormData && { "Content-Type": "application/json" }),
                ...customHeaders,
            };
            const res = await fetch(`${this.getUrl()}/${endpoint}`, {
                method: "POST",
                headers,
                body: isFormData ? query : JSON.stringify(query),
            });
            return await handleResponse(res, options.throwOnError);
        } catch (err) {
            if (options.throwOnError) throw err;
            console.log(err);
        }
    }
}
