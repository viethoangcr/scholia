import type { Element, ElementContent, Properties, Root } from "hast";
import { type ComponentType, createElement, Fragment, type ReactNode } from "react";

const VOID = new Set(["img", "br", "hr", "input", "col", "area", "source", "wbr"]);
/** Whitespace between table rows is not valid DOM and React warns about it. */
const TABLE_STRUCTURAL = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup"]);

const RENAMED: Record<string, string> = {
  className: "className",
  htmlFor: "htmlFor",
  colSpan: "colSpan",
  rowSpan: "rowSpan",
};

function kebab(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

/**
 * Maps hast properties (as produced by mdast-util-to-hast) to React props. Covers the small, known vocabulary of
 * Markdown output instead of shipping property-information's full HTML/SVG table in the default bundle.
 */
export function toReactProps(properties: Properties): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "className") props.className = Array.isArray(value) ? value.join(" ") : String(value);
    else if (key === "align") props.style = { textAlign: value };
    else if (/^(data|aria)[A-Z0-9]/.test(key)) props[kebab(key)] = Array.isArray(value) ? value.join(" ") : value;
    else props[RENAMED[key] ?? key] = Array.isArray(value) ? value.join(" ") : value;
  }
  return props;
}

// biome-ignore lint/suspicious/noExplicitAny: component props are element-specific
export type Components = Record<string, ComponentType<any>>;

function render(node: ElementContent, key: number, components: Components, parentTag?: string): ReactNode {
  if (node.type === "text") {
    if (TABLE_STRUCTURAL.has(parentTag ?? "") && node.value.trim() === "") return null;
    return node.value;
  }
  if (node.type !== "element") return null;
  const element = node as Element;
  const props: Record<string, unknown> = { ...toReactProps(element.properties), key };
  if (element.tagName === "input") props.readOnly = true;
  const component = components[element.tagName];
  if (component) props.node = element;
  const children = VOID.has(element.tagName)
    ? undefined
    : element.children.map((child, i) => render(child, i, components, element.tagName));
  return createElement(component ?? element.tagName, props, ...(children ?? []));
}

/** Minimal hast → React renderer for the reader (replaces hast-util-to-jsx-runtime). */
export function hastToReact(tree: Root, components: Components = {}): ReactNode {
  return createElement(
    Fragment,
    null,
    ...tree.children.map((child, i) => render(child as ElementContent, i, components)),
  );
}
