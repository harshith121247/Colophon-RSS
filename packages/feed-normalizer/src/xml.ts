import { isCDATA, isTag, isText, type AnyNode, type Element } from 'domhandler';
import { decodeHTML, escapeAttribute, escapeText } from 'entities';
import { parseDocument } from 'htmlparser2';

/**
 * Safe, forgiving XML access for feeds.
 *
 * - htmlparser2 in XML mode recovers from broken markup and never processes DTDs, so
 *   custom entities ("billion laughs") and external entities (XXE) cannot expand: they
 *   stay literal text.
 * - Entities are decoded here, once, with the HTML entity table (feeds routinely use
 *   `&nbsp;` and friends that strict XML forbids). CDATA is never decoded.
 * - Namespaces are resolved from `xmlns` declarations, with well-known prefixes as a
 *   fallback for feeds that forget to declare them.
 */

export const NS = {
  atom: 'http://www.w3.org/2005/Atom',
  atom03: 'http://purl.org/atom/ns#',
  rss10: 'http://purl.org/rss/1.0/',
  rss09: 'http://my.netscape.com/rdf/simple/0.9/',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  content: 'http://purl.org/rss/1.0/modules/content/',
  dc: 'http://purl.org/dc/elements/1.1/',
  sy: 'http://purl.org/rss/1.0/modules/syndication/',
  media: 'http://search.yahoo.com/mrss/',
  itunes: 'http://www.itunes.com/dtds/podcast-1.0.dtd',
  xml: 'http://www.w3.org/XML/1998/namespace',
  feedburner: 'http://rssnamespace.org/feedburner/ext/1.0',
} as const;

/** Prefixes commonly used without a declaration, mapped to their namespaces. */
const FALLBACK_PREFIXES: Record<string, string> = {
  atom: NS.atom,
  content: NS.content,
  dc: NS.dc,
  sy: NS.sy,
  media: NS.media,
  itunes: NS.itunes,
  rdf: NS.rdf,
  xml: NS.xml,
  feedburner: NS.feedburner,
};

/** Deeper nesting than this is ignored: real feeds never come close, attacks do. */
export const MAX_DEPTH = 64;

export interface XmlNode {
  el: Element;
  /** Namespace URI ('' for none). */
  ns: string;
  /** Local name, lowercased (feeds are inconsistent about case). */
  local: string;
  /** Prefix → namespace URI in scope for this element. */
  scope: Map<string, string>;
  depth: number;
}

/**
 * Documents nested deeper than this are refused before parsing. htmlparser2 keeps its open
 * tags in an array it shifts at the front, so its cost is tags × depth: 50,000 nested tags
 * take seconds. Real feeds stay under ~20 levels; this limit keeps a 5 MB hostile body under
 * a second.
 */
export const MAX_PARSE_DEPTH = 1000;

/**
 * Linear scan: does element nesting ever exceed `limit`? Comments, CDATA, processing
 * instructions, and declarations don't count; neither do self-closing tags. Unclosed tags
 * count, as they do for the parser.
 */
export function exceedsNesting(text: string, limit: number): boolean {
  let depth = 0;
  let i = text.indexOf('<');
  while (i !== -1 && i < text.length) {
    const next = text.charCodeAt(i + 1);
    let end: number;
    if (text.startsWith('<!--', i)) end = endOf(text, '-->', i + 4);
    else if (text.startsWith('<![CDATA[', i)) end = endOf(text, ']]>', i + 9);
    else if (next === 63 /* ? */ || next === 33 /* ! */) end = endOf(text, '>', i + 2);
    else if (next === 47 /* / */) {
      depth = Math.max(0, depth - 1);
      end = endOf(text, '>', i + 2);
    } else if (isNameStart(next)) {
      end = endOf(text, '>', i + 1);
      if (end === -1) return false;
      if (text.charCodeAt(end - 2) !== 47 /* / */ && ++depth > limit) return true;
    } else end = i + 1; // a stray "<" in sloppy text
    if (end === -1) return false;
    i = text.indexOf('<', end);
  }
  return false;
}

/** Index just past `token`, or -1. */
function endOf(text: string, token: string, from: number): number {
  const at = text.indexOf(token, from);
  return at === -1 ? -1 : at + token.length;
}

function isNameStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 58 ||
    code > 127
  );
}

export function parseXml(text: string): Element | null {
  const doc = parseDocument(text, {
    xmlMode: true,
    decodeEntities: false,
    recognizeSelfClosing: true,
  });
  const root = doc.children.find(isTag);
  return root ?? null;
}

function scopeFor(el: Element, parent: Map<string, string> | null): Map<string, string> {
  let scope = parent;
  for (const [name, value] of Object.entries(el.attribs)) {
    if (name === 'xmlns' || name.startsWith('xmlns:')) {
      if (scope === parent) scope = new Map(parent ?? []);
      scope?.set(name === 'xmlns' ? '' : name.slice(6), value.trim());
    }
  }
  return scope ?? new Map<string, string>();
}

function qualify(name: string, scope: Map<string, string>): { ns: string; local: string } {
  const colon = name.indexOf(':');
  if (colon === -1) return { ns: scope.get('') ?? '', local: name.toLowerCase() };
  const prefix = name.slice(0, colon);
  const ns =
    scope.get(prefix) ?? FALLBACK_PREFIXES[prefix.toLowerCase()] ?? `urn:undeclared:${prefix}`;
  return { ns, local: name.slice(colon + 1).toLowerCase() };
}

export function rootNode(el: Element): XmlNode {
  const scope = scopeFor(el, null);
  return { el, scope, depth: 0, ...qualify(el.name, scope) };
}

/** Element children, with namespaces resolved. */
export function children(node: XmlNode): XmlNode[] {
  if (node.depth >= MAX_DEPTH) return [];
  const out: XmlNode[] = [];
  for (const child of node.el.children) {
    if (!isTag(child)) continue;
    const scope = scopeFor(child, node.scope);
    out.push({ el: child, scope, depth: node.depth + 1, ...qualify(child.name, scope) });
  }
  return out;
}

/** Children matching a local name and (optionally) one of several namespaces. */
export function childrenNamed(
  node: XmlNode,
  local: string,
  ns?: string | readonly string[],
): XmlNode[] {
  const allowed = ns === undefined ? null : Array.isArray(ns) ? ns : [ns];
  return children(node).filter(
    (c) => c.local === local && (allowed === null || allowed.includes(c.ns)),
  );
}

export function child(
  node: XmlNode,
  local: string,
  ns?: string | readonly string[],
): XmlNode | undefined {
  return childrenNamed(node, local, ns)[0];
}

/** Attribute value by (unprefixed) name, entity-decoded. */
export function attr(node: XmlNode | undefined, name: string): string | null {
  if (!node) return null;
  for (const [key, value] of Object.entries(node.el.attribs)) {
    if (key.toLowerCase() === name.toLowerCase()) return decodeHTML(value);
  }
  return null;
}

/** `xml:base` in scope for this element, resolved against the parent's base. */
export function xmlBase(node: XmlNode, inherited: string | null): string | null {
  const base = node.el.attribs['xml:base'];
  if (!base) return inherited;
  try {
    return new URL(base.trim(), inherited ?? undefined).href;
  } catch {
    return inherited;
  }
}

function collectText(nodes: AnyNode[], depth: number, out: string[]): void {
  if (depth > MAX_DEPTH) return;
  for (const n of nodes) {
    if (isText(n)) out.push(decodeHTML(n.data));
    else if (isCDATA(n)) {
      for (const c of n.children) if (isText(c)) out.push(c.data);
    } else if (isTag(n)) collectText(n.children, depth + 1, out);
  }
}

/** Text content: entities decoded once, CDATA verbatim, nested tags flattened. */
export function text(node: XmlNode | undefined): string | null {
  if (!node) return null;
  const out: string[] = [];
  collectText(node.el.children, node.depth, out);
  const value = out.join('').trim();
  return value === '' ? null : value;
}

function serialize(nodes: AnyNode[], depth: number, out: string[]): void {
  if (depth > MAX_DEPTH) return;
  for (const n of nodes) {
    if (isText(n)) out.push(escapeText(decodeHTML(n.data)));
    else if (isCDATA(n)) {
      for (const c of n.children) if (isText(c)) out.push(escapeText(c.data));
    } else if (isTag(n)) {
      // Namespace prefixes (e.g. xhtml:p) are dropped; the content is HTML from here on.
      const name = n.name.includes(':') ? n.name.slice(n.name.indexOf(':') + 1) : n.name;
      const attrs = Object.entries(n.attribs)
        .filter(([k]) => !k.startsWith('xmlns'))
        .map(([k, v]) => ` ${k}="${escapeAttribute(decodeHTML(v))}"`)
        .join('');
      out.push(`<${name}${attrs}>`);
      serialize(n.children, depth + 1, out);
      out.push(`</${name}>`);
    }
  }
}

/**
 * Markup content as an HTML string. Escaped HTML (the usual RSS case) and CDATA come out as
 * their text; inline elements (Atom xhtml, sloppy RSS) are serialized. The result is
 * *unsanitized* source HTML: Phase 5 cleans it before anyone sees it.
 */
export function html(
  node: XmlNode | undefined,
  mode: 'text' | 'html' | 'xhtml' = 'html',
): string | null {
  if (!node) return null;
  const hasElements = node.el.children.some(isTag);
  if (mode === 'xhtml' || hasElements) {
    // Atom xhtml wraps the content in a single <div>; unwrap it.
    let nodes = node.el.children;
    const tags = nodes.filter(isTag);
    if (mode === 'xhtml' && tags.length === 1 && tags[0]?.name.replace(/^.*:/, '') === 'div') {
      nodes = tags[0].children;
    }
    const out: string[] = [];
    serialize(nodes, node.depth, out);
    const value = out.join('').trim();
    return value === '' ? null : value;
  }
  const value = text(node);
  if (value === null) return null;
  return mode === 'text' ? escapeText(value) : value;
}
