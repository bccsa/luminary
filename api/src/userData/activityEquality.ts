/** isEqualDoc() semantics for JSON docs without copying or mutating either side; runs on every user-data write. */
export function isSameActivity(stored: any, doc: any, id: string): boolean {
    if (!stored || !doc || stored._id !== id) return false;
    return sameFields(stored, doc, true);
}

function isServerField(key: string): boolean {
    return key === "_id" || key === "_rev" || key === "updatedTimeUtc" || key === "updatedBy";
}

function sameFields(a: object, b: object, top: boolean): boolean {
    let pending = 0;
    for (const key in a) {
        const value = a[key];
        if (value == null || (top && isServerField(key))) continue;
        if (!sameValue(value, b[key])) return false;
        pending++;
    }
    for (const key in b) {
        if (b[key] == null || (top && isServerField(key))) continue;
        if (--pending < 0) return false;
    }
    return pending === 0;
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    const aArray = Array.isArray(a);
    if (aArray !== Array.isArray(b)) return false;
    if (aArray) {
        const x = a as unknown[];
        const y = b as unknown[];
        if (x.length !== y.length) return false;
        for (let i = 0; i < x.length; i++) if (!sameValue(x[i], y[i])) return false;
        return true;
    }
    return sameFields(a, b, false);
}
