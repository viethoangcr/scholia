import { describe, expect, it } from "vitest";
import { locateAnchors } from "./anchors";
import { addColumn, addRow, cellOffset, formatTable, parseRow, parseTable, tableBounds } from "./table";

const SRC = ["| Workflow | Share |", "| :--- | ---: |", "| Human opens artifact | ~70% |", "|Agent patches|~4%|"];

describe("live GFM table editor helpers", () => {
  it("parses rows with escaped pipes and alignment", () => {
    expect(parseRow("| a \\| b | c |")).toEqual(["a \\| b", "c"]);
    expect(parseTable(SRC)).toEqual({
      header: ["Workflow", "Share"],
      align: ["left", "right"],
      rows: [
        ["Human opens artifact", "~70%"],
        ["Agent patches", "~4%"],
      ],
    });
    expect(parseTable(["| a |", "| b |"])).toBeNull();
  });

  it("formats with padded columns and keeps alignment markers", () => {
    const table = parseTable(SRC);
    if (!table) throw new Error("no table");
    expect(formatTable(table)).toBe(
      [
        "| Workflow             | Share |",
        "| :------------------- | ----: |",
        "| Human opens artifact | ~70%  |",
        "| Agent patches        | ~4%   |",
      ].join("\n"),
    );
  });

  it("adds rows and columns", () => {
    const table = parseTable(SRC);
    if (!table) throw new Error("no table");
    expect(addRow(table, 0).rows[1]).toEqual(["", ""]);
    const wider = addColumn(table, 0);
    expect(wider.header).toEqual(["Workflow", "Column", "Share"]);
    expect(wider.rows[0]).toEqual(["Human opens artifact", "", "~70%"]);
  });

  it("finds the table around a line and cell offsets", () => {
    expect(tableBounds(["text", ...SRC, "", "after"], 3)).toEqual({ from: 1, to: 4 });
    expect(tableBounds(["text"], 0)).toBeNull();
    expect(cellOffset("| ab | cd |", 1)).toBe(7);
  });
});

describe("editor comment anchors", () => {
  it("uses exact offsets when the doc equals the head, else the nearest quote", () => {
    const anchor = { id: "t", start: 4, end: 9, quote: "beta " };
    expect(locateAnchors("abc beta x", "abc beta x", [anchor])).toEqual([{ start: 4, end: 9 }]);
    expect(locateAnchors("beta zz beta x", "abc beta x", [anchor])).toEqual([{ start: 0, end: 5 }]);
    expect(locateAnchors("gone", "abc beta x", [anchor])).toEqual([]);
  });
});
