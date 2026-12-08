import "reflect-metadata";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { validateSync, type ValidationError } from "class-validator";
import { DocType } from "../enums";
import {
    EditorialChangesDto,
    EditorialFieldChange,
    EditorialProposalDto,
    RegroupArticleSettings,
    RegroupingData,
} from "./EditorialProposalDto";

describe("EditorialProposalDto", () => {
    const textProposal = () => ({
        _id: "proposal-1",
        _rev: "1-revision",
        type: DocType.EditorialProposal,
        providerId: "provider-1",
        createdBy: "editor-1",
        createdTimeUtc: 1000,
        updatedTimeUtc: 1000,
        status: "pending",
        targetId: "translation-fr",
        parentId: "post-1",
        language: "lang-fr",
        memberOf: ["group-content"],
        languageGroups: ["group-languages"],
        baseVersion: "0123456789abcdef",
        baseFingerprint: "fedcba9876543210",
        requestHash: "a".repeat(64),
        reason: "Align the title with the English reference",
        changes: {
            title: { before: "Original title", after: "Proposed title" },
            summary: { before: null, after: "" },
        },
        changedFields: ["title", "summary"],
        changedCharacters: 20,
        impact: "draft",
    });
    const regroupProposal = () => ({
        ...textProposal(),
        kind: "regroup_translation",
        changes: {},
        changedFields: [],
        changedCharacters: 0,
        regroup: {
            destinationId: "post-english",
            referenceId: "translation-en",
            referenceLanguage: "lang-en",
            referenceGroups: ["group-languages"],
            sourceRevision: "1-source",
            sourceTitle: "French article",
            referenceTitle: "English article",
            source: {
                id: "post-1",
                groups: ["group-content"],
                tags: [],
                layout: { postType: "blog", verticalTiles: false },
            },
            destination: {
                id: "post-english",
                groups: ["group-content"],
                tags: ["tag-topic"],
                layout: { postType: "blog", verticalTiles: true },
            },
            sharedImageChanges: false,
            deleteEmptySource: true,
        },
    });
    const errors = (payload: unknown): ValidationError[] =>
        validateSync(plainToInstance(EditorialProposalDto, payload), {
            whitelist: true,
            forbidNonWhitelisted: true,
        });

    it("transforms nested text changes and preserves the stored JSON format", () => {
        const payload = textProposal();
        const dto = plainToInstance(EditorialProposalDto, payload);
        expect(errors(payload)).toEqual([]);
        expect(dto.changes).toBeInstanceOf(EditorialChangesDto);
        expect(dto.changes.title).toBeInstanceOf(EditorialFieldChange);
        expect(dto.changes.summary.before).toBeNull();
        expect(JSON.parse(JSON.stringify(instanceToPlain(dto)))).toEqual(payload);
    });

    it("transforms regrouping settings without changing their boolean values or stored format", () => {
        const payload = regroupProposal();
        const dto = plainToInstance(EditorialProposalDto, payload);
        expect(errors(payload)).toEqual([]);
        expect(dto.regroup).toBeInstanceOf(RegroupingData);
        expect(dto.regroup.source).toBeInstanceOf(RegroupArticleSettings);
        expect(dto.regroup.destination.layout.verticalTiles).toBe(true);
        expect(JSON.parse(JSON.stringify(instanceToPlain(dto)))).toEqual(payload);
    });

    it.each([
        { type: DocType.Post },
        { status: "approved" },
        { kind: "unknown_operation" },
        { providerId: 42 },
        { targetId: "" },
        { createdTimeUtc: -1 },
        { createdTimeUtc: 1.5 },
        { createdTimeUtc: Infinity },
        { memberOf: [] },
        { memberOf: ["group-content", 42] },
        { languageGroups: "group-languages" },
        { baseVersion: "invalid-version" },
        { baseFingerprint: "invalid-fingerprint" },
        { requestHash: "too-short" },
        { reason: "x".repeat(2001) },
        { changedFields: ["status"] },
        { changedFields: ["title", "title"] },
        { changedCharacters: -1 },
        { changedCharacters: 1.5 },
        { impact: "unknown" },
        { reviewedBy: 42 },
        { reviewedTimeUtc: "1000" },
        { reviewComment: "x".repeat(2001) },
    ])("rejects invalid proposal metadata: %p", (patch) => {
        expect(errors({ ...textProposal(), ...patch }).length).toBeGreaterThan(0);
    });

    it.each([
        { title: { before: 42, after: "Title" } },
        { title: { after: "Title" } },
        { title: { before: "Title", after: false } },
        { title: { before: "Title", after: null } },
        { title: { before: "Title" } },
        { title: null },
        { title: "Title" },
        { title: [{ before: "Before", after: "After" }] },
        { title: { before: null, after: "Title", unexpected: true } },
        { status: { before: "draft", after: "published" } },
    ])("validates the values inside the changes record: %p", (changes) => {
        expect(errors({ ...textProposal(), changes }).length).toBeGreaterThan(0);
    });

    it("requires a regrouping plan when its discriminator is present", () => {
        expect(errors({ ...textProposal(), kind: "regroup_translation" })).toEqual(
            expect.arrayContaining([expect.objectContaining({ property: "regroup" })]),
        );
    });

    it.each([
        { sharedImageChanges: "false" },
        { deleteEmptySource: 1 },
        { referenceGroups: [42] },
        { destinationId: "" },
        { sourceRevision: 42 },
        { source: [] },
        { destination: null },
        { cleanup: "removed" },
        { cleanupReason: 42 },
    ])("validates nested regrouping fields: %p", (patch) => {
        const payload = regroupProposal();
        Object.assign(payload.regroup, patch);
        expect(errors(payload).length).toBeGreaterThan(0);
    });

    it("rejects invalid values inside layout records", () => {
        const payload = regroupProposal();
        (payload.regroup.destination as any).layout = { verticalTiles: 1 };
        expect(errors(payload).length).toBeGreaterThan(0);
    });

    it.each(["deleted", "retained"])("accepts a stored %s cleanup outcome", (cleanup) => {
        const payload = {
            ...regroupProposal(),
            status: "applied",
            reviewedBy: "editor-2",
            reviewedTimeUtc: 2000,
            reviewComment: "Compared both articles",
        };
        Object.assign(payload.regroup, { cleanup, cleanupReason: "Cleanup completed" });
        expect(errors(payload)).toEqual([]);
    });
});
