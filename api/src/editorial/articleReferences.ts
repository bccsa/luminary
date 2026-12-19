/** Relationship IDs understood by article cleanup and its write coordination. */
export function articleReferences(doc: any): string[] {
    const ids = new Set<string>();
    const add = (value: unknown) => {
        if (typeof value === "string" && value.length && value.length <= 128) ids.add(value);
    };
    for (const key of [
        "parentId",
        "postId",
        "contentId",
        "tags",
        "relatedPosts",
        "relatedContent",
        "references",
    ]) {
        const value = doc?.[key];
        if (Array.isArray(value)) value.forEach(add);
        else add(value);
    }
    for (const match of String(doc?.text ?? "").matchAll(/href\s*=\s*["']([^"']*)["']/gi)) {
        let href = match[1];
        try {
            href = decodeURIComponent(href);
        } catch {
            /* Keep undecodable links opaque. */
        }
        for (const part of href.split(/[/?#=&]/))
            if (/^(?:[a-f0-9]{8}-[a-f0-9-]{27,}|post-[\w-]+)$/i.test(part)) add(part);
    }
    return [...ids];
}
