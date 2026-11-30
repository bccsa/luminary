import { isSameActivity } from "./activityEquality";
import { isEqualDoc } from "../util/isEqualDoc";

describe("isSameActivity", () => {
    const id = "owner:abc";
    const stored = {
        _id: id,
        _rev: "3-x",
        updatedTimeUtc: 999,
        type: "highlighted",
        parentId: "p",
        contentId: "c",
        range: { start: 1, end: 5, color: "yellow", text: "hello" },
        activityTimeUtc: 100,
    };
    const submitted = () => ({
        _id: "abc",
        type: "highlighted",
        parentId: "p",
        contentId: "c",
        range: { start: 1, end: 5, color: "yellow", text: "hello" },
        activityTimeUtc: 100,
    });

    it("treats server-set fields and the owner prefix as not part of the activity", () => {
        expect(isSameActivity(stored, submitted(), id)).toBe(true);
        expect(isSameActivity(stored, { ...submitted(), _rev: "1-y", updatedTimeUtc: 1 }, id)).toBe(
            true,
        );
    });

    it("treats nullish values as absent, at any depth", () => {
        const doc: any = submitted();
        doc.deleted = undefined;
        doc.range.color = null;
        expect(
            isSameActivity({ ...stored, range: { ...stored.range, color: undefined } }, doc, id),
        ).toBe(true);
    });

    it.each([
        ["a changed top-level value", { activityTimeUtc: 101 }],
        ["an added flag", { deleted: true }],
        ["a changed nested value", { range: { start: 1, end: 5, color: "blue", text: "hello" } }],
        ["a dropped nested value", { range: { start: 1, end: 5 } }],
        ["an extra nested value", { range: { ...stored.range, extra: 1 } }],
        ["a type change in a value", { activityTimeUtc: "100" }],
    ])("detects %s", (_label, change) => {
        expect(isSameActivity(stored, { ...submitted(), ...change }, id)).toBe(false);
    });

    it("never matches a missing document or a different id", () => {
        expect(isSameActivity(undefined, submitted(), id)).toBe(false);
        expect(isSameActivity(stored, submitted(), "other:abc")).toBe(false);
    });

    it("compares arrays element by element", () => {
        expect(isSameActivity({ _id: id, a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }, id)).toBe(true);
        expect(isSameActivity({ _id: id, a: [1, 2] }, { a: [2, 1] }, id)).toBe(false);
        expect(isSameActivity({ _id: id, a: [1] }, { a: { 0: 1 } }, id)).toBe(false);
    });

    it("does not mutate either side", () => {
        const s = JSON.parse(
            JSON.stringify({ ...stored, range: { ...stored.range, color: null } }),
        );
        const d: any = { ...submitted(), deleted: undefined };
        const before = [JSON.stringify(s), Object.keys(d).length];
        isSameActivity(s, d, id);
        expect([JSON.stringify(s), Object.keys(d).length]).toEqual(before);
    });

    it("agrees with isEqualDoc on the write path's inputs", () => {
        const cases = [
            submitted(),
            { ...submitted(), activityTimeUtc: 5 },
            { ...submitted(), deleted: true },
            { ...submitted(), range: { start: 1, end: 5 } },
        ];
        for (const doc of cases) {
            expect(isSameActivity(stored, doc, id)).toBe(isEqualDoc(stored, { ...doc, _id: id }));
        }
    });
});
