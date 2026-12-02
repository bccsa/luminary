import * as sanitizeHtml from "sanitize-html";
import { stripHtml } from "../util/ftsIndexing";
import { sanitizeContentText } from "../util/sanitizeContentText";
import { docVersion } from "./mcpDocs";

/** An observation for an editor to review; it never authorizes an edit or confirms a match. */
export type ArticleFinding = {
    code: string;
    message: string;
    translationId?: string;
    referenceId?: string;
};

const BLOCK_TAGS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre"];
const FORMAT_TAGS = ["strong", "em", "u", "s", "code", "a", "hr", "br"];
const MAX_HEADINGS = 40;

/** Compact structural evidence from the entire body, with bounded excerpts for semantic review. */
export function articleProfile(doc: any) {
    const clean = sanitizeContentText(doc.text ?? "");
    const plain = stripHtml(clean).replace(/\s+/g, " ").trim();
    const blocks: Record<string, number> = Object.fromEntries(BLOCK_TAGS.map((tag) => [tag, 0]));
    const formatting: Record<string, number> = Object.fromEntries(
        FORMAT_TAGS.map((tag) => [tag, 0]),
    );
    const headings: { level: number; text: string }[] = [];
    const headingLevels: number[] = [];
    const links = new Set<string>();
    let headingCount = 0;
    sanitizeHtml(clean, {
        allowedTags: [...BLOCK_TAGS, ...FORMAT_TAGS, "b", "i", "strike"],
        allowedAttributes: { a: ["href"] },
        transformTags: {
            "*": (name, attribs) => {
                const tag =
                    ({ b: "strong", i: "em", strike: "s" } as Record<string, string>)[name] ?? name;
                if (tag in blocks) blocks[tag]++;
                if (tag in formatting) formatting[tag]++;
                if (/^h[1-6]$/.test(tag)) {
                    headingCount++;
                    headingLevels.push(Number(tag[1]));
                }
                if (tag === "a" && attribs.href) links.add(attribs.href);
                return { tagName: tag, attribs };
            },
        },
        exclusiveFilter: (frame) => {
            if (/^h[1-6]$/.test(frame.tag) && headings.length < MAX_HEADINGS) {
                headings.push({
                    level: Number(frame.tag[1]),
                    text: frame.text.replace(/\s+/g, " ").trim().slice(0, 160),
                });
            }
            return false;
        },
    });
    return {
        id: doc._id as string,
        version: docVersion(doc),
        languageId: doc.language as string,
        title: String(doc.title ?? "").slice(0, 500),
        summary: String(doc.summary ?? "").slice(0, 700),
        preview: plain.slice(0, 900),
        textLength: plain.length,
        status: doc.status,
        blocks,
        formatting,
        headingCount,
        headings,
        headingsTruncated: headingCount > MAX_HEADINGS,
        // Keep complete signatures for comparison; the public report uses compact counts/excerpts.
        headingLevels,
        links: [...links],
        media: { image: !!doc.localisedImage, audio: !!doc.audio, video: !!doc.video },
    };
}

export type ArticleProfile = ReturnType<typeof articleProfile>;

/** Exclude complete link lists and long heading signatures from tool responses. */
export function publicArticleProfile(profile: ArticleProfile) {
    return {
        id: profile.id,
        version: profile.version,
        languageId: profile.languageId,
        title: profile.title,
        summary: profile.summary,
        preview: profile.preview,
        textLength: profile.textLength,
        status: profile.status,
        blocks: profile.blocks,
        formatting: profile.formatting,
        headingCount: profile.headingCount,
        headings: profile.headings,
        headingsTruncated: profile.headingsTruncated,
        linkCount: profile.links.length,
        media: profile.media,
    };
}

/** Structural differences are review suggestions: valid translations can have different layouts. */
export function compareArticleProfiles(
    reference: ArticleProfile,
    translation: ArticleProfile,
): ArticleFinding[] {
    const findings: ArticleFinding[] = [];
    const add = (code: string, message: string) =>
        findings.push({ code, message, translationId: translation.id, referenceId: reference.id });
    if (reference.headingLevels.join(",") !== translation.headingLevels.join(","))
        add(
            "heading_structure_differs",
            "Heading counts or levels differ from the reference; review the sections.",
        );
    if (BLOCK_TAGS.some((tag) => reference.blocks[tag] !== translation.blocks[tag]))
        add(
            "block_structure_differs",
            "Paragraph, list, quotation, or code-block counts differ from the reference.",
        );
    if (FORMAT_TAGS.some((tag) => reference.formatting[tag] !== translation.formatting[tag]))
        add(
            "formatting_differs",
            "Emphasis, links, or other formatting counts differ from the reference.",
        );
    if (Object.keys(reference.media).some((key) => reference.media[key] !== translation.media[key]))
        add(
            "localised_media_differs",
            "Localised image, audio, or video presence differs; language-specific media can be intentional.",
        );
    if (reference.textLength > 0 && translation.textLength > 0) {
        const ratio = translation.textLength / reference.textLength;
        if (ratio < 0.5 || ratio > 2)
            add(
                "text_length_differs",
                "The translation is less than half or more than twice the reference text length; check for missing or extra content.",
            );
    }
    return findings;
}

/** Signals help prioritize inspection; the score is neither a probability nor a semantic verdict. */
export function matchEvidence(
    source: ArticleProfile,
    candidate: ArticleProfile,
    sourceParent: any,
    candidateParent: any,
) {
    const evidence: { code: string; count?: number }[] = [];
    let score = 0;
    const candidateTags = new Set(candidateParent.tags ?? []);
    const sharedTags = new Set(
        (sourceParent.tags ?? []).filter((id: string) => candidateTags.has(id)),
    );
    if (sharedTags.size) {
        evidence.push({ code: "shared_tags", count: sharedTags.size });
        score += 3;
    }
    const candidateImages = new Set(
        (candidateParent.imageData?.fileCollections ?? []).map((image: any) => image.id),
    );
    const sharedImages = new Set(
        (sourceParent.imageData?.fileCollections ?? [])
            .map((image: any) => image.id)
            .filter((id: unknown) => typeof id === "string" && candidateImages.has(id)),
    );
    if (sharedImages.size) {
        evidence.push({ code: "shared_image_references", count: sharedImages.size });
        score += 4;
    }
    const candidateLinks = new Set(candidate.links);
    const sharedLinks = source.links.filter((link) => candidateLinks.has(link)).length;
    if (sharedLinks) {
        evidence.push({ code: "shared_link_targets", count: sharedLinks });
        score += 3;
    }
    if (
        source.headingCount > 0 &&
        source.headingLevels.join(",") === candidate.headingLevels.join(",")
    ) {
        evidence.push({ code: "same_heading_structure" });
        score++;
    }
    if (
        source.textLength > 0 &&
        candidate.textLength > 0 &&
        Math.min(source.textLength, candidate.textLength) /
            Math.max(source.textLength, candidate.textLength) >=
            0.5
    ) {
        evidence.push({ code: "similar_text_length" });
        score++;
    }
    return { score, evidence };
}
