'use strict';

// This validates the *closed markup vocabulary emitted by this renderer*,
// not arbitrary SVG/XML. No browser, parser package or Python runtime is needed.
// The independent Python XML parser remains a CI/release gate.
const XML_INVALID = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const XML_SPACE = /^[ \t\r\n]*$/;
const NUM = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NUMERIC_ATTRS = new Set([
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'width', 'height', 'rx', 'offset',
  'stop-opacity', 'stroke-width', 'font-size', 'font-weight', 'letter-spacing', 'opacity'
]);
const ATTRS = new Set([
  ...NUMERIC_ATTRS, 'xmlns', 'viewBox', 'role', 'aria-labelledby', 'id',
  'stop-color', 'fill', 'stroke', 'font-family', 'transform', 'text-anchor',
  'data-series', 'data-chart-series', 'd', 'stroke-linecap', 'stroke-linejoin', 'vector-effect'
]);
const ELEMENTS = new Set(['svg', 'title', 'desc', 'defs', 'linearGradient', 'stop', 'rect', 'g', 'text', 'line', 'path']);
const TEXT_ELEMENTS = new Set(['title', 'desc', 'text']);

function assertXmlCharacters(value) {
  if (typeof value !== 'string' || XML_INVALID.test(value)) {
    throw new Error('Invalid XML 1.0 character in chart');
  }
}
function number(value) {
  return NUM.test(value) && Number.isFinite(Number(value));
}
function text(value) {
  if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(value) || value.includes(']]>')) {
    throw new Error('Invalid generated SVG text/entity');
  }
}
function numbers(value, count) {
  const values = value.trim().split(/[ \t\r\n]+/);
  return values.length === count && values.every(number);
}
function pathGeometry(value) {
  // Renderer emits one M followed by zero or more C cubic segments.
  const parts = value.trim().split(/[ \t\r\n,]+/);
  if (parts.shift() !== 'M' || parts.length < 2 || !parts.slice(0, 2).every(number)) return false;
  parts.splice(0, 2);
  if (parts.length % 7) return false;
  for (let i = 0; i < parts.length; i += 7) {
    if (parts[i] !== 'C' || !parts.slice(i + 1, i + 7).every(number)) return false;
  }
  return true;
}
function validateAttribute(key, value) {
  text(value);
  if (NUMERIC_ATTRS.has(key) && !number(value)) throw new Error('Invalid SVG numeric attribute: ' + key);
  if (key === 'viewBox' && !numbers(value, 4)) throw new Error('Invalid SVG viewBox');
  if (key === 'd' && !pathGeometry(value)) throw new Error('Invalid SVG path geometry');
  if (key === 'transform') {
    const match = /^translate\(([^,]+),([^,]+)\)$/.exec(value);
    if (!match || !number(match[1]) || !number(match[2])) throw new Error('Invalid SVG transform');
  }
  if (['fill', 'stroke', 'stop-color'].includes(key) &&
      !/^(?:#[0-9a-fA-F]{6}|none|url\(#chart-bg\))$/.test(value)) {
    throw new Error('Invalid generated SVG paint');
  }
}

function validateGeneratedSvg(svg) {
  assertXmlCharacters(svg);
  // No declarations, comments, CDATA, processing instructions, namespaces
  // other than the fixed root, unquoted attrs or arbitrary external resources.
  const token = /<\/?[A-Za-z][A-Za-z0-9-]*(?:[^<>]*)>|[^<]+/gy;
  const open = /^<([A-Za-z][A-Za-z0-9-]*)([\s\S]*?)(\/?)>$/;
  const close = /^<\/([A-Za-z][A-Za-z0-9-]*)[ \t\r\n]*>$/;
  const attribute = /[ \t\r\n]+([A-Za-z][A-Za-z0-9-]*)[ \t\r\n]*=[ \t\r\n]*"([^"<]*)"/gy;
  const stack = [];
  let pos = 0, roots = 0, titles = 0, descriptions = 0, trends = 0, groups = 0;
  while (pos < svg.length) {
    token.lastIndex = pos;
    const match = token.exec(svg);
    if (!match) throw new Error('Malformed generated SVG at offset ' + pos);
    const value = match[0];
    pos = token.lastIndex;
    if (!value.startsWith('<')) {
      text(value);
      if (!XML_SPACE.test(value) && !TEXT_ELEMENTS.has(stack.at(-1))) throw new Error('Unexpected SVG text');
      continue;
    }
    const ending = close.exec(value);
    if (ending) {
      if (stack.pop() !== ending[1]) throw new Error('Unbalanced SVG elements');
      continue;
    }
    const start = open.exec(value);
    if (!start || !ELEMENTS.has(start[1]) || TEXT_ELEMENTS.has(stack.at(-1))) {
      throw new Error('Unexpected generated SVG element');
    }
    const [, name, rawAttrs, selfClose] = start;
    const attrs = new Map();
    let offset = 0;
    while (offset < rawAttrs.length) {
      if (XML_SPACE.test(rawAttrs.slice(offset))) break;
      attribute.lastIndex = offset;
      const a = attribute.exec(rawAttrs);
      if (!a || !ATTRS.has(a[1]) || attrs.has(a[1])) throw new Error('Malformed or unsupported SVG attribute');
      validateAttribute(a[1], a[2]);
      attrs.set(a[1], a[2]);
      offset = attribute.lastIndex;
    }
    if (!stack.length) {
      if (++roots !== 1 || name !== 'svg' || attrs.get('xmlns') !== 'http://www.w3.org/2000/svg' ||
          !attrs.has('width') || !attrs.has('height') || !attrs.has('viewBox') || selfClose) {
        throw new Error('Invalid generated SVG root');
      }
    } else if (name === 'svg' || attrs.has('xmlns')) {
      throw new Error('Unexpected SVG namespace/root');
    }
    if (name === 'title' && stack.length === 1) titles++;
    if (name === 'desc' && stack.length === 1) descriptions++;
    if (name === 'path' && attrs.get('data-series') === 'trend' && attrs.has('d')) trends++;
    if (name === 'g' && attrs.get('data-chart-series') === 'daily-bars') groups++;
    if (!selfClose) stack.push(name);
  }
  if (stack.length || roots !== 1 || titles !== 1 || descriptions !== 1 || trends !== 1 || groups !== 1) {
    throw new Error('Incomplete or unbalanced generated SVG');
  }
}
module.exports = { assertXmlCharacters, validateGeneratedSvg };
