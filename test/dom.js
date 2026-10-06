// A minimal DOM good enough to run the layout adapters outside a browser.
//
// Not a general HTML engine - it implements exactly the surface adapters.js uses:
// getAttribute, querySelector(All), closest, textContent, parentElement, contains,
// tagName, lastElementChild, and .cells on a <tr>. Selector support is likewise limited
// to the forms actually used: tag, #id, .class, [attr], [attr*="value"] (and ^=, $=, =),
// and descendant combinators.
//
// The point is to let the adapters be tested against captured markup, so a change to
// pota.app's page structure fails a test run rather than silently emptying the
// spot list annotations.

'use strict';

const VOID = new Set(['area','base','br','col','embed','hr','img','input','link',
                      'meta','param','source','track','wbr']);

class Node {
  constructor(tag, attrs = {}) {
    this.tag = tag; this.attrs = attrs; this.children = []; this.parentElement = null;
    this.data = '';
  }
  get isElement() { return this.tag !== '#text'; }
  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }

  get className() { return this.attrs.class || ''; }
  get tagName() { return this.tag.toUpperCase(); }
  get lastElementChild() {
    const els = this.children.filter(c => c.isElement);
    return els[els.length - 1] || null;
  }
  closest(sel) {
    for (let n = this; n; n = n.parentElement) if (n.isElement && matches(n, sel, null)) return n;
    return null;
  }
  set className(v) { this.attrs.class = String(v); }

  appendChild(child) {
    // As the real DOM does: appending a node already in the tree moves it rather than
    // duplicating it. The adapters rely on this to repair a displaced cell.
    const at = this.children.indexOf(child);
    if (at !== -1) this.children.splice(at, 1);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  *walk() { yield this; for (const c of this.children) yield* c.walk(); }
  get descendants() { const out = []; for (const n of this.walk()) if (n !== this) out.push(n); return out; }

  get textContent() {
    let s = '';
    for (const n of this.walk()) if (n.tag === '#text') s += n.data;
    return s;
  }
  contains(other) { for (const n of this.walk()) if (n === other) return true; return false; }

  // Direct <td>/<th> children, as HTMLTableRowElement.cells gives.
  get cells() { return this.children.filter(c => c.tag === 'td' || c.tag === 'th'); }

  querySelectorAll(sel) { return this.descendants.filter(n => n.isElement && matches(n, sel, this)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

// --- selector matching -------------------------------------------------------

function parseSimple(part) {
  const m = /^([a-z0-9-]*)(#[a-z0-9_-]+)?((?:\.[^.\[#]+)*)((?:\[[^\]]+\])*)$/i.exec(part);
  if (!m) throw new Error(`unsupported selector: ${part}`);
  const [, tag, id, classes, attrs] = m;
  return {
    tag: tag || null,
    id: id ? id.slice(1) : null,
    classes: classes ? classes.split('.').filter(Boolean) : [],
    attrs: [...attrs.matchAll(/\[([a-z-]+)(?:([*^$]?=)"([^"]*)")?\]/gi)]
      .map(([, name, op, value]) => ({ name, op: op || null, value }))
  };
}

function matchesSimple(node, s) {
  if (s.tag && node.tag !== s.tag) return false;
  if (s.id && node.getAttribute('id') !== s.id) return false;
  if (s.classes.length) {
    const cls = (node.getAttribute('class') || '').split(/\s+/);
    if (!s.classes.every(c => cls.includes(c))) return false;
  }
  for (const a of s.attrs) {
    const v = node.getAttribute(a.name);
    if (v === null) return false;
    if (a.op === '=' && v !== a.value) return false;
    if (a.op === '*=' && !v.includes(a.value)) return false;
    if (a.op === '^=' && !v.startsWith(a.value)) return false;
    if (a.op === '$=' && !v.endsWith(a.value)) return false;
  }
  return true;
}

// Descendant combinators only, matched right-to-left.
function matches(node, sel, root) {
  const parts = sel.trim().split(/\s+(?![^\[]*\])/).map(parseSimple);
  if (!matchesSimple(node, parts[parts.length - 1])) return false;
  let i = parts.length - 2, cur = node.parentElement;
  while (i >= 0) {
    let found = false;
    while (cur && (!root || cur !== root.parentElement)) {
      if (matchesSimple(cur, parts[i])) { found = true; cur = cur.parentElement; break; }
      cur = cur.parentElement;
    }
    if (!found) return false;
    i--;
  }
  return true;
}

// --- parsing -----------------------------------------------------------------

function parse(html) {
  const root = new Node('#document');
  let cur = root, i = 0;

  const attach = n => { n.parentElement = cur === root ? null : cur; cur.children.push(n); };

  while (i < html.length) {
    if (html.startsWith('<!--', i)) { const e = html.indexOf('-->', i); i = e === -1 ? html.length : e + 3; continue; }
    if (html.startsWith('<!', i)) { const e = html.indexOf('>', i); i = e === -1 ? html.length : e + 1; continue; }

    if (html[i] === '<') {
      const close = html.startsWith('</', i);
      const end = html.indexOf('>', i);
      if (end === -1) break;
      const raw = html.slice(i + (close ? 2 : 1), end).trim();
      i = end + 1;

      if (close) {
        const tag = raw.toLowerCase();
        let n = cur;
        while (n !== root && n.tag !== tag) n = n.parentElement || root;
        if (n !== root) cur = n.parentElement || root;
        continue;
      }

      const selfClose = raw.endsWith('/');
      const body = selfClose ? raw.slice(0, -1) : raw;
      const tag = (body.match(/^[^\s]+/) || [''])[0].toLowerCase();
      const attrs = {};
      for (const m of body.slice(tag.length).matchAll(/([a-z0-9_:-]+)(?:\s*=\s*"([^"]*)")?/gi)) {
        attrs[m[1].toLowerCase()] = m[2] ?? '';
      }
      const n = new Node(tag, attrs);
      attach(n);
      if (!selfClose && !VOID.has(tag)) cur = n;
      continue;
    }

    const next = html.indexOf('<', i);
    const text = html.slice(i, next === -1 ? html.length : next);
    if (text) { const t = new Node('#text'); t.data = decode(text); attach(t); }
    i = next === -1 ? html.length : next;
  }
  return root;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(parseInt(e[1] === 'x' || e[1] === 'X' ? e.slice(2) : e.slice(1), e[1] === 'x' || e[1] === 'X' ? 16 : 10));
  return ENTITIES[e.toLowerCase()] ?? m;
});

// Install a document global so adapters.js can run unmodified.
function install(html) {
  const doc = parse(html);
  const documentElement = doc.querySelector('html') || doc;
  const document = {
    querySelector: sel => doc.querySelector(sel),
    querySelectorAll: sel => doc.querySelectorAll(sel),
    createElement: tag => new Node(String(tag).toLowerCase()),
    documentElement
  };
  globalThis.document = document;
  return { doc, document };
}

module.exports = { parse, install, Node };
