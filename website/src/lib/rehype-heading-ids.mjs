// Give every h2 and h3 in the docs and blog an id, so section links
// (/docs/page/#section) and the "On this page" menu work.
// Ids follow GitHub's rules: lowercase, punctuation dropped, spaces to hyphens,
// and a -1, -2… suffix for repeated headings.

const textOf = (node) =>
  node.type === "text"
    ? node.value
    : (node.children ?? []).map(textOf).join("");

export const slugify = (text) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "").replace(/ /g, "-");

export default function rehypeHeadingIds() {
  return (tree) => {
    const used = new Set();
    const visit = (node) => {
      if (node.type === "element" && (node.tagName === "h2" || node.tagName === "h3")) {
        const base = node.properties?.id ?? slugify(textOf(node));
        if (base) {
          let id = base;
          for (let n = 1; used.has(id); n++) id = `${base}-${n}`;
          used.add(id);
          node.properties = { ...node.properties, id };
        }
      }
      (node.children ?? []).forEach(visit);
    };
    visit(tree);
  };
}
