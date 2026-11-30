import { describe, expect, it } from "vitest";
import { applyOperations, changedRanges, type EngineThread, PatchError, resolveOperation } from "./patch";

const DOC = `# Spec

## 1. Summary
Fast reads.

## 2. Routing
Edge cache / D1 serves reads.

## 3. Data
All images are stored in object storage.
`;

function thread(id: string, quote: string, doc = DOC): EngineThread {
  const start = doc.indexOf(quote);
  return {
    id,
    status: "open",
    start,
    end: start + quote.length,
    quoteExact: quote,
    quotePrefix: doc.slice(Math.max(0, start - 48), start),
    quoteSuffix: doc.slice(start + quote.length, start + quote.length + 48),
    sectionHeading: null,
  };
}

describe("resolveOperation", () => {
  it("replaces a section body and keeps a blank line before the next heading", () => {
    const splice = resolveOperation(
      DOC,
      { op: "replace_section", headingPath: ["## 2. Routing"], content: "New routing." },
      [],
    );
    expect(DOC.slice(0, splice.start) + splice.text + DOC.slice(splice.end)).toContain(
      "## 2. Routing\nNew routing.\n\n## 3. Data",
    );
  });

  it("inserts after a heading and appends to a section or the document", () => {
    const insert = resolveOperation(
      DOC,
      { op: "insert_after_heading", headingPath: ["## 3. Data"], content: "> [!NOTE]\n> hi" },
      [],
    );
    expect(insert.text).toBe("> [!NOTE]\n> hi\n\n");
    const append = resolveOperation(DOC, { op: "append", content: "## 4. End" }, []);
    expect(append).toMatchObject({ start: DOC.length, end: DOC.length, text: "\n## 4. End\n" });
  });

  it("rejects ambiguous or missing search text and missing headings", () => {
    expect(() => resolveOperation(DOC, { op: "replace_text", search: "reads", content: "x" }, [])).toThrow(PatchError);
    expect(() => resolveOperation(DOC, { op: "replace_text", search: "nope", content: "x" }, [])).toThrow(
      "search_not_found",
    );
    expect(() => resolveOperation(DOC, { op: "replace_section", headingPath: ["## 9"], content: "x" }, [])).toThrow(
      "heading_not_found",
    );
    // Scoping by heading disambiguates.
    const scoped = resolveOperation(
      DOC,
      { op: "replace_text", headingPath: ["## 1. Summary"], search: "reads", content: "x" },
      [],
    );
    expect(scoped.start).toBe(DOC.indexOf("reads"));
  });
});

describe("applyOperations", () => {
  it("shifts anchors after an edit by Δ and leaves anchors before it untouched", () => {
    const before = thread("a", "Fast reads");
    const after = thread("b", "All images");
    const out = applyOperations(
      DOC,
      [{ op: "replace_text", search: "Edge cache / D1", content: "Edge Cache (<5ms) / D1" }],
      [before, after],
    );
    const delta = "Edge Cache (<5ms) / D1".length - "Edge cache / D1".length;
    expect(out.threads[0]).toMatchObject({ start: before.start, end: before.end });
    expect(out.threads[1]).toMatchObject({
      start: after.start + delta,
      end: after.end + delta,
      quoteExact: "All images",
    });
    expect(out.markdown.slice(out.threads[1]?.start, out.threads[1]?.end)).toBe("All images");
  });

  it("replaces the text anchored by targetCommentId; resolved threads are not orphaned", () => {
    const t = thread("thr", "stored in object storage");
    const out = applyOperations(DOC, [{ op: "replace_text", targetCommentId: "thr", content: "stored in R2" }], [t], {
      resolvingIds: new Set(["thr"]),
    });
    expect(out.markdown).toContain("All images are stored in R2.");
    expect(out.orphanedThreadIds).toEqual([]);
  });

  it("re-anchors overlapped threads by quote, otherwise orphans them", () => {
    const survivor = thread("s", "Edge cache");
    const victim = thread("v", "serves reads");
    const out = applyOperations(
      DOC,
      [{ op: "replace_section", headingPath: ["## 2. Routing"], content: "Edge cache first, then D1." }],
      [survivor, victim],
    );
    const s = out.threads.find((x) => x.id === "s");
    expect(s?.status).toBe("open");
    expect(out.markdown.slice(s?.start, s?.end)).toBe("Edge cache");
    expect(out.orphanedThreadIds).toEqual(["v"]);
  });

  it("detects conflicts with foreign changes since baseSeq and fast-forwards disjoint edits", () => {
    const base = DOC;
    const current = DOC.replace("Fast reads.", "Very fast reads.");
    const foreign = changedRanges(base, current);
    expect(() =>
      applyOperations(current, [{ op: "replace_text", search: "Very fast", content: "Quick" }], [], {
        foreignChanges: foreign,
      }),
    ).toThrow("conflict");
    const ok = applyOperations(current, [{ op: "replace_text", search: "All images", content: "Images" }], [], {
      foreignChanges: foreign,
    });
    expect(ok.markdown).toContain("Very fast reads.");
    expect(ok.markdown).toContain("Images are stored");
  });
});
