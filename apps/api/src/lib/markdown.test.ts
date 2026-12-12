import { describe, expect, it } from "vitest";
import { annotateMarkdown } from "./annotate";
import { findQuote, findSection, parseHeadings, quoteContext, sectionHeadingAt, shiftRange } from "./markdown";

const DOC = `# Title

## 1. Intro
Hello world.

\`\`\`md
## not a heading
\`\`\`

## 2. Data
### 2.1 D1
Rows live in D1.
### 2.2 R2
Images live in R2. Images live in R2.
## 3. End
Bye.
`;

describe("markdown helpers", () => {
  it("parses ATX headings outside fenced code", () => {
    expect(parseHeadings(DOC).map((h) => h.line)).toEqual([
      "# Title",
      "## 1. Intro",
      "## 2. Data",
      "### 2.1 D1",
      "### 2.2 R2",
      "## 3. End",
    ]);
  });

  it("resolves nested heading paths to section ranges", () => {
    const section = findSection(DOC, ["## 2. Data", "2.2 R2"]);
    expect(DOC.slice(section?.body.start, section?.body.end)).toBe("Images live in R2. Images live in R2.\n");
    const parent = findSection(DOC, ["## 2. Data"]);
    expect(DOC.slice(parent?.range.start, parent?.range.end)).toContain("### 2.2 R2");
    expect(DOC.slice(parent?.range.start, parent?.range.end)).not.toContain("## 3. End");
    expect(findSection(DOC, ["## Missing"])).toBeNull();
  });

  it("finds the nearest enclosing heading", () => {
    expect(sectionHeadingAt(DOC, DOC.indexOf("Rows live"))).toBe("### 2.1 D1");
    expect(sectionHeadingAt(DOC, 0)).toBe("# Title");
  });

  it("scores quote occurrences by prefix/suffix and flags ambiguity", () => {
    const first = DOC.indexOf("Images live");
    const second = DOC.indexOf("Images live", first + 1);
    expect(findQuote(DOC, "Images live in R2.")?.ambiguous).toBe(true);
    const ctx = quoteContext(DOC, second, second + 18);
    const match = findQuote(DOC, "Images live in R2.", ctx);
    expect(match).toMatchObject({ start: second, ambiguous: false });
    expect(findQuote(DOC, "Images live in R2.", { near: first })?.start).toBe(first);
    expect(findQuote(DOC, "nope")).toBeNull();
  });

  it("shifts anchors deterministically around a splice", () => {
    const splice = { start: 10, end: 15, text: "abcdefgh" }; // Δ = +3
    expect(shiftRange({ start: 0, end: 10 }, splice)).toEqual({ kind: "kept", range: { start: 0, end: 10 } });
    expect(shiftRange({ start: 15, end: 20 }, splice)).toEqual({ kind: "kept", range: { start: 18, end: 23 } });
    expect(shiftRange({ start: 12, end: 20 }, splice)).toEqual({ kind: "overlap" });
    expect(shiftRange({ start: 5, end: 20 }, { start: 8, end: 8, text: "xy" })).toEqual({
      kind: "kept",
      range: { start: 5, end: 22 },
    });
  });
});

describe("annotateMarkdown", () => {
  it("wraps anchored text with start/end markers without disturbing offsets", () => {
    const md = "Alpha beta gamma.";
    const out = annotateMarkdown(md, [
      {
        id: "thr_1",
        start: 6,
        end: 10,
        authorName: "Hoang",
        createdAt: Date.UTC(2026, 10, 29, 15, 10),
        messages: [{ authorName: "Hoang", bodyMarkdown: "Why beta? -->" }],
      },
    ]);
    expect(out).toBe(
      'Alpha <!-- @comment_start[id="thr_1" author="Hoang" created="2026-11-29T15:10:00Z"]\n  Hoang: "Why beta? --\\>"\n-->beta<!-- @comment_end[id="thr_1"] --> gamma.',
    );
  });

  it("nests overlapping threads that share a boundary", () => {
    const out = annotateMarkdown("abcdef", [
      { id: "a", start: 0, end: 6, authorName: "A", createdAt: 0, messages: [] },
      { id: "b", start: 0, end: 3, authorName: "B", createdAt: 0, messages: [] },
    ]);
    expect(out.indexOf('id="a" author')).toBeLessThan(out.indexOf('id="b" author'));
    expect(out.indexOf('@comment_end[id="b"]')).toBeLessThan(out.indexOf('@comment_end[id="a"]'));
  });

  it("puts whole-document threads in one header block with choices and answers", () => {
    const md = "# Spec\n\nBody.";
    const out = annotateMarkdown(md, [
      {
        id: "thr_doc",
        anchorKind: "document",
        start: null,
        end: null,
        authorName: "Hoang",
        createdAt: Date.UTC(2026, 11, 2, 9, 14),
        messages: [
          {
            authorName: "Hoang",
            bodyMarkdown: "Message everyone.",
            choices: ["Footnote", "Inline"],
            answeredChoice: "Footnote",
          },
        ],
      },
      {
        id: "thr_range",
        start: 0,
        end: 6,
        authorName: "Linh",
        createdAt: 0,
        messages: [{ authorName: "Linh", bodyMarkdown: "Title?" }],
      },
    ]);
    expect(out.startsWith("<!-- @document_comments\n")).toBe(true);
    expect(out).toContain('[thr_doc] Hoang · 2026-12-02T09:14:00Z: "Message everyone."');
    expect(out).toContain("choices: Footnote | Inline");
    expect(out).toContain("answered: Footnote");
    expect(out).toContain('<!-- @comment_start[id="thr_range"');
  });
});
