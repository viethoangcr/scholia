import type { Element, Root } from "hast";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../pages/History";
import { hastToReact } from "./hast-react";
import { safeUrl } from "./MarkdownView";
import { loadMath, markdownToHast, outline } from "./pipeline";
import { nearestOccurrence, trimRange } from "./selection";

const SOURCE = `# Spec

> [!WARNING] Overflow above 1 MB
> Bodies move to **R2**.

All images are stored in \`R2\` buckets & more.
`;

function html(source: string, highlights: { id: string; start: number; end: number }[] = []) {
  return renderToStaticMarkup(hastToReact(markdownToHast(source, highlights)));
}

function spans(tree: Root): Element[] {
  const out: Element[] = [];
  const walk = (node: Root | Element) => {
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if ((child.tagName === "span" || child.tagName === "mark") && child.children[0]?.type === "text") out.push(child);
      walk(child);
    }
  };
  walk(tree);
  return out;
}

describe("reader pipeline", () => {
  it("maps every exact text span back to its UTF-16 source range", () => {
    const tree = markdownToHast(SOURCE);
    for (const span of spans(tree)) {
      if (span.properties.dataApprox) continue;
      const text = span.children[0]?.type === "text" ? span.children[0].value : "";
      const start = Number(span.properties.dataUtf16Start);
      const end = Number(span.properties.dataUtf16End);
      expect(SOURCE.slice(start, end)).toBe(text);
    }
    expect(html(SOURCE)).toContain('data-utf16-start="');
  });

  it("wraps open-comment ranges in mark.comment-anchor, splitting across inline formatting", () => {
    const start = SOURCE.indexOf("stored in");
    const end = SOURCE.indexOf(" buckets");
    const out = html(SOURCE, [{ id: "thr_1", start, end }]);
    expect(out).toContain(
      `<mark data-utf16-start="${start}" data-utf16-end="${start + 10}" class="comment-anchor" data-thread-id="thr_1">stored in </mark>`,
    );
    expect(out).toMatch(/<code[^>]*><mark[^>]*data-thread-id="thr_1"[^>]*>R2<\/mark><\/code>/);
  });

  it("turns Obsidian callouts into asides while keeping offsets exact", () => {
    const tree = markdownToHast(SOURCE);
    const out = html(SOURCE);
    expect(out).toContain(
      '<aside class="callout callout-warning" data-callout="warning" data-title="Overflow above 1 MB"',
    );
    const bodies = spans(tree).filter(
      (s) => s.children[0]?.type === "text" && s.children[0].value.startsWith("Bodies"),
    );
    expect(SOURCE.slice(Number(bodies[0]?.properties.dataUtf16Start), Number(bodies[0]?.properties.dataUtf16End))).toBe(
      "Bodies move to ",
    );
  });

  it("loads math syntax lazily", async () => {
    expect(html("$x$")).not.toContain("math-inline");
    await loadMath();
    expect(html("$x$")).toContain("math-inline");
  });

  it("builds an outline with heading offsets", () => {
    expect(outline("# A\n\n## B c\n")).toEqual([
      { depth: 1, text: "A", offset: 0 },
      { depth: 2, text: "B c", offset: 5 },
    ]);
  });
});

describe("safeUrl", () => {
  it("drops script-capable protocols and keeps http(s), mailto and relative URLs", () => {
    expect(safeUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeUrl(" JaVaScRiPt:alert(1)")).toBeUndefined();
    expect(safeUrl("java\tscript:alert(1)")).toBeUndefined();
    expect(safeUrl("data:text/html,x")).toBeUndefined();
    expect(safeUrl("//evil.example/x")).toBeUndefined();
    expect(safeUrl("https://example.com")).toBe("https://example.com");
    expect(safeUrl("/v1/assets/1")).toBe("/v1/assets/1");
    expect(safeUrl("#h-1")).toBe("#h-1");
    expect(safeUrl("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeUrl("mailto:a@b.c", false)).toBeUndefined();
  });
});

describe("selection helpers", () => {
  it("trims whitespace and finds the nearest quote occurrence", () => {
    expect(trimRange("  ab  ", 0, 6)).toEqual([2, 4]);
    expect(nearestOccurrence("x ab ab ab", "ab", 7)).toBe(8);
  });
});

describe("history diff parsing", () => {
  it("numbers added/removed lines from a unified diff", () => {
    const lines = parseUnifiedDiff("--- a\n+++ b\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n");
    expect(lines.slice(1)).toEqual([
      { kind: "ctx", text: "same", oldNo: 1, newNo: 1 },
      { kind: "del", text: "old", oldNo: 2 },
      { kind: "add", text: "new", newNo: 2 },
    ]);
  });
});
