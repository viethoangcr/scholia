/** Pure GFM table helpers behind the live table editor (no CodeMirror imports, so they stay unit-testable). */

export type Align = "left" | "center" | "right" | null;

export interface Table {
  header: string[];
  align: Align[];
  rows: string[][];
}

export function isTableLine(line: string): boolean {
  return line.trimStart().startsWith("|");
}

/** Splits a table row on unescaped pipes. */
export function parseRow(line: string): string[] {
  const body = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && body[i + 1] === "|") {
      current += "\\|";
      i++;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseAlign(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : left ? "left" : null;
}

export function parseTable(lines: string[]): Table | null {
  const [head, sep, ...rest] = lines;
  if (!head || !sep || !/^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(sep)) return null;
  const header = parseRow(head);
  const align = parseRow(sep).map(parseAlign);
  const width = header.length;
  const padTo = <T>(cells: T[], fill: T): T[] =>
    [...cells, ...Array<T>(Math.max(0, width - cells.length)).fill(fill)].slice(0, width);
  return { header, align: padTo(align, null), rows: rest.map((l) => padTo(parseRow(l), "")) };
}

/** Pretty-prints a table with padded columns so the source stays readable while editing. */
export function formatTable(table: Table): string {
  const columns = table.header.length;
  const widths = Array.from({ length: columns }, (_, c) =>
    Math.max(3, ...[table.header, ...table.rows].map((row) => (row[c] ?? "").length)),
  );
  const line = (cells: string[]) => `| ${cells.map((cell, c) => cell.padEnd(widths[c] ?? 3)).join(" | ")} |`;
  const sep = widths.map((w, c) => {
    const a = table.align[c] ?? null;
    const dashes = "-".repeat(Math.max(1, w - (a === "center" ? 2 : a ? 1 : 0)));
    return a === "center" ? `:${dashes}:` : a === "left" ? `:${dashes}` : a === "right" ? `${dashes}:` : dashes;
  });
  return [line(table.header), `| ${sep.join(" | ")} |`, ...table.rows.map(line)].join("\n");
}

export function addRow(table: Table, afterRow = table.rows.length - 1): Table {
  const rows = [...table.rows];
  rows.splice(
    afterRow + 1,
    0,
    table.header.map(() => ""),
  );
  return { ...table, rows };
}

export function addColumn(table: Table, afterColumn = table.header.length - 1): Table {
  const insert = <T>(cells: T[], value: T) => [
    ...cells.slice(0, afterColumn + 1),
    value,
    ...cells.slice(afterColumn + 1),
  ];
  return {
    header: insert(table.header, "Column"),
    align: insert(table.align, null),
    rows: table.rows.map((row) => insert(row, "")),
  };
}

/** Line range [from, to] (inclusive, 0-based) of the table containing `lineIndex`, or null. */
export function tableBounds(lines: string[], lineIndex: number): { from: number; to: number } | null {
  if (!isTableLine(lines[lineIndex] ?? "")) return null;
  let from = lineIndex;
  let to = lineIndex;
  while (from > 0 && isTableLine(lines[from - 1] ?? "")) from--;
  while (to < lines.length - 1 && isTableLine(lines[to + 1] ?? "")) to++;
  return parseTable(lines.slice(from, to + 1)) ? { from, to } : null;
}

/** Character offset of cell `column` within a formatted row line. */
export function cellOffset(row: string, column: number): number {
  let seen = -1;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "|" && row[i - 1] !== "\\") {
      seen++;
      if (seen === column) return Math.min(row.length, i + 2);
    }
  }
  return row.length;
}
