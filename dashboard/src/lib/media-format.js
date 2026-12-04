// Which media format a broadcast uses, read from its hang catalog
// (catalog.json). Each video and audio rendition has a `container.kind`; see
// README.md "Media formats" for what each kind is.

// Every kind @moq/watch 0.6 decodes. A catalog with no `container` means
// "legacy": that is hang's default.
const FORMATS = {
    legacy: { label: "Legacy", spec: "hang (draft-lcurley-moq-hang)", playable: true },
    cmaf: { label: "CMAF", spec: "CMSF (draft-ietf-moq-cmsf)", playable: true },
    loc: { label: "LOC", spec: "LOC (draft-ietf-moq-loc)", playable: true },
};

// Returns the container kind of every media rendition in the catalog, as
// { kind, playable, label, spec }, or null when there are no renditions yet.
// kind is "mixed" when renditions disagree, and the raw kind when it is one
// this sandbox doesn't know (@moq/watch skips such renditions).
export function catalogFormat(catalog) {
    const renditions = [
        ...Object.values(catalog?.video?.renditions ?? {}),
        ...Object.values(catalog?.audio?.renditions ?? {}),
    ];
    if (renditions.length === 0) return null;

    const kinds = new Set(renditions.map((r) => r?.container?.kind ?? "legacy"));
    if (kinds.size > 1) {
        const all = [...kinds].sort();
        return {
            kind: "mixed",
            kinds: all,
            label: all.map((k) => FORMATS[k]?.label ?? k).join(" + "),
            spec: null,
            playable: all.every((k) => FORMATS[k]?.playable),
        };
    }

    const [kind] = kinds;
    const known = FORMATS[kind];
    return {
        kind,
        kinds: [kind],
        label: known?.label ?? String(kind),
        spec: known?.spec ?? null,
        playable: Boolean(known?.playable),
    };
}
