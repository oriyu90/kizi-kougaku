// kizi scene components: GPT MD (https://gpt-md.vercel.app/) style
// declarative rich-document blocks for articles.
//
// Articles embed a scene as a fenced code block in Markdown:
//
//   ```scene
//   box class="card"
//     strong
//       | "A spatial document"
//   ```
//
// The grammar follows the GPT MD Scene reference (one command per line,
// key="value" attributes parsed as JSON strings, two spaces per nesting
// level, `| "text"` text lines). Arbitrary HTML/script/CSS and external
// references are never accepted: commands, attributes, classes and values
// are allow-listed and validated here, rendered to static HTML (usable
// without JavaScript), and enhanced by the shared runtime in
// website/assets/reader.js. State (data-var / data-state / data-text /
// data-bind-* / data-show / data-set / data-play / data-reset /
// data-plot="lissajous") is declarative only. Templates may contain
// sandboxed arithmetic expressions ({{exp(x/tau)}} etc.) parsed and
// evaluated by the whitelist evaluator below; arbitrary code, property
// access and external references are never accepted.

import { createHash } from "node:crypto";
import { escapeHtml } from "./figure.mjs";

export const SCENES_PER_ARTICLE_MAX = 12;
export const SCENE_SOURCE_MAX_BYTES = 64 * 1024;
const SCENE_NODES_MAX = 500;
const SCENE_DEPTH_MAX = 12;

const VAR_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?$/;
const PLAIN_NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

// Command name -> rendered element name. box/inline/canvas/group and the
// hyphenated SVG names are GPT MD aliases.
const COMMANDS = {
  section: "section", article: "article",
  box: "div", div: "div", inline: "span", span: "span",
  p: "p", h1: "h2", h2: "h2", h3: "h3", h4: "h4", h5: "h5", h6: "h6",
  strong: "strong", b: "b", em: "em", i: "i", u: "u", s: "s", small: "small",
  code: "code", pre: "pre",
  blockquote: "blockquote", ul: "ul", ol: "ol", li: "li",
  table: "table", thead: "thead", tbody: "tbody", tr: "tr", th: "th", td: "td",
  hr: "hr", br: "br",
  label: "label", input: "input", output: "output",
  button: "button", select: "select", option: "option", textarea: "textarea",
  details: "details", summary: "summary",
  figure: "figure", figcaption: "figcaption",
  canvas: "svg", svg: "svg", group: "g", g: "g",
  rect: "rect", circle: "circle", ellipse: "ellipse",
  line: "line", polyline: "polyline", polygon: "polygon",
  path: "path", text: "text", tspan: "tspan",
  defs: "defs",
  "linear-gradient": "linearGradient", linearGradient: "linearGradient",
  "radial-gradient": "radialGradient", radialGradient: "radialGradient",
  stop: "stop", pattern: "pattern",
  "clip-path": "clipPath", clipPath: "clipPath", mask: "mask",
  title: "title", desc: "desc"
};
const SVG_COMMANDS = new Set([
  "canvas", "svg", "group", "g", "rect", "circle", "ellipse", "line",
  "polyline", "polygon", "path", "text", "tspan", "defs",
  "linear-gradient", "linearGradient", "radial-gradient", "radialGradient",
  "stop", "pattern", "clip-path", "clipPath", "mask", "title", "desc"
]);
const VOID_COMMANDS = new Set(["input", "hr", "br"]);
const LAYOUT_CLASSES = new Set([
  "card", "panel", "row", "stack", "grid", "grid-2", "grid-3", "tile",
  "muted", "badge", "spacer"
]);
const COMMON_ATTRS = new Set(["class", "id", "title", "role", "aria-label", "aria-hidden"]);
const SVG_ATTRS = new Set([
  "viewBox", "preserveAspectRatio", "x", "y", "x1", "y1", "x2", "y2",
  "cx", "cy", "r", "rx", "ry", "width", "height", "d", "points",
  "transform", "fill", "fill-opacity", "fill-rule", "stroke",
  "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset",
  "stroke-linecap", "stroke-linejoin", "opacity", "font-size",
  "font-family", "font-weight", "letter-spacing", "text-anchor",
  "dominant-baseline", "gradientUnits", "gradientTransform", "offset",
  "stop-color", "stop-opacity", "patternUnits", "patternTransform",
  "patternContentUnits", "clipPathUnits", "clip-path", "mask",
  "maskUnits", "maskContentUnits", "fx", "fy", "fr"
]);
const BINDABLE_ATTRS = new Set([
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "width", "height", "opacity", "fill-opacity", "stroke-opacity",
  "stroke-width", "font-size", "offset", "stop-opacity",
  "fill", "stroke", "transform", "points"
]);
const INPUT_ATTRS = new Set(["type", "min", "max", "step", "value", "checked", "placeholder"]);
const INPUT_TYPES = new Set(["range", "number", "checkbox", "text"]);
const STATE_ATTRS = new Set([
  "data-var", "data-state", "data-text", "data-show", "data-reset",
  "data-set", "data-play", "data-play-from", "data-play-to",
  "data-play-duration", "data-play-loop", "data-play-scale",
  "data-plot", "data-frequency", "data-phase", "data-density"
]);

function isPlainText(value, max = 500) {
  return typeof value === "string" && value.length <= max && !/[<>]/.test(value);
}
function isColor(value) {
  return value === "none" || value === "currentColor" || value === "transparent"
    || /^#[0-9a-fA-F]{3,8}$/.test(value)
    || /^[a-zA-Z]{3,24}$/.test(value)
    || /^(rgb|rgba|hsl|hsla)\([\d\s.,%+-]+\)$/.test(value)
    || /^url\(#[A-Za-z][A-Za-z0-9_-]{0,63}\)$/.test(value);
}
function isTransform(value) {
  return /^(\s*(translate|rotate|scale|skewX|skewY|matrix)\([\d\s.,+-]+\)\s*)+$/.test(value);
}
function templateVars(template) {
  const vars = [];
  const pattern = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
  let match;
  while ((match = pattern.exec(template)) !== null) vars.push(match[1]);
  return vars;
}

// --- Sandboxed expression evaluator (shared semantics with reader.js) ---
const EXPR_FUNCTIONS = {
  exp: Math.exp, log: Math.log, sqrt: Math.sqrt, abs: Math.abs,
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  floor: Math.floor, ceil: Math.ceil, round: Math.round,
  min: Math.min, max: Math.max,
  clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
  pow: Math.pow,
  fixed: (v, digits) => Number(v).toFixed(Math.min(10, Math.max(0, Math.round(digits || 0))))
};
const EXPR_CONSTANTS = { pi: Math.PI, e: Math.E, true: true, false: false };
function tokenizeExpr(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(source.slice(i));
      if (!m) throw new Error(`bad number in expression: ${source}`);
      tokens.push({ type: "number", value: Number(m[0]) }); i += m[0].length; continue;
    }
    if (ch === "'") {
      const end = source.indexOf("'", i + 1);
      if (end < 0) throw new Error(`unterminated string in expression: ${source}`);
      const value = source.slice(i + 1, end);
      if (/[<>\\]/.test(value) || value.length > 100) throw new Error("string literal not allowed in expression");
      tokens.push({ type: "string", value }); i = end + 1; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
      tokens.push({ type: "name", value: m[0] }); i += m[0].length; continue;
    }
    const two = source.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||"].includes(two)) {
      tokens.push({ type: "op", value: two }); i += 2; continue;
    }
    if ("+-*/%^<>!?:(),".includes(ch)) {
      tokens.push({ type: "op", value: ch }); i += 1; continue;
    }
    throw new Error(`character not allowed in expression: ${ch}`);
  }
  return tokens;
}
function parseExpr(source) {
  if (typeof source !== "string" || !source.trim() || source.length > 4000) {
    throw new Error("expression is empty or too long");
  }
  const tokens = tokenizeExpr(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  function expect(value) {
    const token = next();
    if (!token || token.value !== value) throw new Error(`expected ${value} in expression: ${source}`);
  }
  function parseTernary() {
    const cond = parseOr();
    if (peek() && peek().value === "?") {
      next(); const a = parseTernary(); expect(":"); const b = parseTernary();
      return { kind: "ternary", cond, a, b };
    }
    return cond;
  }
  function binary(parseOperand, ops) {
    let left = parseOperand();
    while (peek() && peek().type === "op" && ops.includes(peek().value)) {
      const op = next().value;
      left = { kind: "binary", op, left, right: parseOperand() };
    }
    return left;
  }
  const parseOr = () => binary(parseAnd, ["||"]);
  const parseAnd = () => binary(parseEquality, ["&&"]);
  const parseEquality = () => binary(parseCompare, ["==", "!="]);
  const parseCompare = () => binary(parseAdd, ["<", ">", "<=", ">="]);
  const parseAdd = () => binary(parseMul, ["+", "-"]);
  const parseMul = () => binary(parsePower, ["*", "/", "%"]);
  function parsePower() {
    const base = parseUnary();
    if (peek() && peek().value === "^") {
      next(); return { kind: "binary", op: "^", left: base, right: parsePower() };
    }
    return base;
  }
  function parseUnary() {
    if (peek() && (peek().value === "-" || peek().value === "!")) {
      const op = next().value;
      return { kind: "unary", op, arg: parseUnary() };
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const token = next();
    if (!token) throw new Error(`unexpected end of expression: ${source}`);
    if (token.type === "number" || token.type === "string") return { kind: "literal", value: token.value };
    if (token.value === "(") { const inner = parseTernary(); expect(")"); return inner; }
    if (token.type === "name") {
      if (peek() && peek().value === "(") {
        if (!EXPR_FUNCTIONS[token.value]) throw new Error(`function not allowed in expression: ${token.value}`);
        next();
        const args = [];
        if (!(peek() && peek().value === ")")) {
          args.push(parseTernary());
          while (peek() && peek().value === ",") { next(); args.push(parseTernary()); }
        }
        expect(")");
        if (args.length < 1 || args.length > 3) throw new Error(`bad argument count: ${token.value}`);
        return { kind: "call", name: token.value, args };
      }
      return { kind: "name", name: token.value };
    }
    throw new Error(`unexpected token in expression: ${source}`);
  }
  const ast = parseTernary();
  if (pos !== tokens.length) throw new Error(`trailing tokens in expression: ${source}`);
  return ast;
}
function evalExpr(node, state) {
  switch (node.kind) {
    case "literal": return node.value;
    case "name":
      if (node.name in EXPR_CONSTANTS) return EXPR_CONSTANTS[node.name];
      return state instanceof Map ? state.get(node.name) : state[node.name];
    case "unary": {
      const value = evalExpr(node.arg, state);
      return node.op === "-" ? -Number(value) : !value;
    }
    case "ternary":
      return evalExpr(node.cond, state) ? evalExpr(node.a, state) : evalExpr(node.b, state);
    case "call":
      return EXPR_FUNCTIONS[node.name](...node.args.map((arg) => evalExpr(arg, state)));
    case "binary": {
      if (node.op === "&&") return Boolean(evalExpr(node.left, state)) && Boolean(evalExpr(node.right, state));
      if (node.op === "||") return Boolean(evalExpr(node.left, state)) || Boolean(evalExpr(node.right, state));
      const left = evalExpr(node.left, state);
      const right = evalExpr(node.right, state);
      switch (node.op) {
        case "+": return typeof left === "string" || typeof right === "string"
          ? String(left ?? "") + String(right ?? "") : Number(left) + Number(right);
        case "-": return Number(left) - Number(right);
        case "*": return Number(left) * Number(right);
        case "/": return Number(left) / Number(right);
        case "%": return Number(left) % Number(right);
        case "^": return Math.pow(Number(left), Number(right));
        case "==": return left === right || Number(left) === Number(right) && left !== "" && right !== "";
        case "!=": return !(left === right || Number(left) === Number(right) && left !== "" && right !== "");
        case "<": return Number(left) < Number(right);
        case ">": return Number(left) > Number(right);
        case "<=": return Number(left) <= Number(right);
        case ">=": return Number(left) >= Number(right);
        default: return undefined;
      }
    }
    default: return undefined;
  }
}
export function evaluateExpression(source, state) {
  return evalExpr(parseExpr(source), state);
}
function templateExpressions(template) {
  const expressions = [];
  const pattern = /\{\{([\s\S]*?)\}\}/g;
  let match;
  while ((match = pattern.exec(template)) !== null) expressions.push(match[1].trim());
  return expressions;
}
function checkExpression(source, at, errors) {
  try { parseExpr(source); } catch (error) { errors.push(`${at}: ${error.message}`); }
}
function parseAssignment(value) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(value || "");
  return match ? { name: match[1], expr: match[2].trim() } : null;
}

// Parse one scene fence body into a node tree. Returns { root, errors }.
// Node: { command, attrs: Map, children: [node | { text }] , line }
export function parseScene(source) {
  const errors = [];
  const root = { command: null, attrs: new Map(), children: [], line: 0 };
  if (Buffer.byteLength(source, "utf8") > SCENE_SOURCE_MAX_BYTES) {
    return { root, errors: [`scene source exceeds ${SCENE_SOURCE_MAX_BYTES} bytes`] };
  }
  const stack = [{ node: root, depth: -1 }];
  let nodeCount = 0;
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const lineNo = index + 1;
    if (!raw.trim()) continue;
    if (/^\t/.test(raw) || /^ +\t/.test(raw)) {
      errors.push(`scene line ${lineNo}: tab indentation is not allowed`);
      continue;
    }
    const indent = /^ */.exec(raw)[0].length;
    if (indent % 2 !== 0) {
      errors.push(`scene line ${lineNo}: indentation must be a multiple of 2 spaces`);
      continue;
    }
    const depth = indent / 2;
    if (depth > SCENE_DEPTH_MAX) {
      errors.push(`scene line ${lineNo}: nesting too deep (max ${SCENE_DEPTH_MAX})`);
      continue;
    }
    const content = raw.slice(indent);
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (depth > parent.depth + 1) {
      errors.push(`scene line ${lineNo}: indentation jumps more than one level`);
      continue;
    }
    if (parent.node.command && VOID_COMMANDS.has(parent.node.command)) {
      errors.push(`scene line ${lineNo}: ${parent.node.command} cannot have children`);
      continue;
    }
    nodeCount += 1;
    if (nodeCount > SCENE_NODES_MAX) {
      errors.push(`scene has too many nodes (max ${SCENE_NODES_MAX})`);
      break;
    }
    if (content.startsWith("|")) {
      const textPart = content.slice(1).trim();
      try {
        const text = JSON.parse(textPart);
        if (typeof text !== "string") throw new Error("not a string");
        if (text.length > 2000) errors.push(`scene line ${lineNo}: text too long`);
        else parent.node.children.push({ text });
      } catch {
        errors.push(`scene line ${lineNo}: text must be | followed by a JSON string`);
      }
      continue;
    }
    const commandMatch = /^([A-Za-z][A-Za-z0-9-]*)([\s\S]*)$/.exec(content);
    if (!commandMatch) {
      errors.push(`scene line ${lineNo}: cannot parse command`);
      continue;
    }
    const [, command, rest] = commandMatch;
    if (!COMMANDS[command]) {
      errors.push(`scene line ${lineNo}: unknown scene command: ${command}`);
      continue;
    }
    const attrs = new Map();
    let restTrimmed = rest.trim();
    while (restTrimmed) {
      const attrMatch = /^([A-Za-z][A-Za-z0-9-]*)=("(?:[^"\\]|\\.)*")\s*/.exec(restTrimmed);
      if (!attrMatch) {
        errors.push(`scene line ${lineNo}: attributes must be key="value" (JSON string)`);
        break;
      }
      const [, key, rawValue] = attrMatch;
      if (attrs.has(key)) errors.push(`scene line ${lineNo}: duplicate attribute: ${key}`);
      try {
        const value = JSON.parse(rawValue);
        if (typeof value !== "string") throw new Error("not a string");
        attrs.set(key, value);
      } catch {
        errors.push(`scene line ${lineNo}: attribute ${key} value is not a valid JSON string`);
      }
      restTrimmed = restTrimmed.slice(attrMatch[0].length);
    }
    const node = { command, attrs, children: [], line: lineNo };
    parent.node.children.push(node);
    stack.push({ node, depth });
  }
  if (!root.children.length && !errors.length) errors.push("scene is empty");
  return { root, errors };
}

function validateNode(node, context, errors) {
  const { command, attrs } = node;
  const at = `scene line ${node.line} (${command})`;
  const inSvg = context.inSvg || command === "canvas" || command === "svg";
  if (SVG_COMMANDS.has(command) && !inSvg) {
    errors.push(`${at}: SVG command must be inside canvas`);
  }
  if (inSvg && !SVG_COMMANDS.has(command)) {
    errors.push(`${at}: only SVG commands are allowed inside canvas`);
  }
  for (const [key, value] of attrs) {
    if (key.startsWith("data-bind-")) {
      const target = key.slice("data-bind-".length);
      if (!BINDABLE_ATTRS.has(target)) errors.push(`${at}: data-bind-${target} is not a bindable attribute`);
      else {
        const expressions = templateExpressions(value);
        if (!expressions.length) errors.push(`${at}: ${key} must contain {{expression}}`);
        for (const expression of expressions) checkExpression(expression, at, errors);
      }
      continue;
    }
    const allowed = COMMON_ATTRS.has(key) || STATE_ATTRS.has(key)
      || (SVG_COMMANDS.has(command) && SVG_ATTRS.has(key))
      || (command === "input" && INPUT_ATTRS.has(key))
      || (command === "option" && ["value", "selected"].includes(key))
      || (command === "details" && key === "open")
      || (command === "textarea" && ["placeholder", "rows"].includes(key))
      || ((command === "td" || command === "th") && ["colspan", "rowspan"].includes(key));
    if (!allowed) {
      errors.push(`${at}: attribute not allowed: ${key}`);
      continue;
    }
    if (key === "class") {
      for (const name of value.split(/\s+/).filter(Boolean)) {
        if (!LAYOUT_CLASSES.has(name)) errors.push(`${at}: layout class not allowed: ${name}`);
      }
    }
    if (key === "id") {
      if (!ID_PATTERN.test(value)) errors.push(`${at}: id must be a slug`);
      else if (context.ids.has(value)) errors.push(`${at}: duplicate id: ${value}`);
      else context.ids.add(value);
    }
    if (key === "title" || key === "aria-label" || key === "placeholder") {
      if (!isPlainText(value, 200)) errors.push(`${at}: ${key} must be plain text`);
    }
    if (key === "role" && !/^[a-z-]{2,32}$/.test(value)) errors.push(`${at}: role invalid`);
    if (key === "aria-hidden" && !["true", "false"].includes(value)) errors.push(`${at}: aria-hidden must be true/false`);
    if (SVG_ATTRS.has(key)) {
      if (["fill", "stroke", "stop-color"].includes(key) && !isColor(value)) errors.push(`${at}: ${key} color not allowed: ${value}`);
      if (key === "transform" || key === "gradientTransform" || key === "patternTransform") {
        if (!isTransform(value)) errors.push(`${at}: ${key} transform not allowed`);
      }
      if (key === "d" && !/^[MmLlHhVvCcSsQqTtAaZz0-9\s.,+-]+$/.test(value)) errors.push(`${at}: path d contains disallowed characters`);
      if (key === "points" && !/^[\d\s.,+-]+$/.test(value)) errors.push(`${at}: points must be numbers`);
      if (key === "viewBox") {
        const parts = value.trim().split(/[\s,]+/).map(Number);
        if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) {
          errors.push(`${at}: viewBox must be "x y width height" with positive size`);
        }
      }
      if (["clip-path", "mask"].includes(key) && !/^url\(#[A-Za-z][A-Za-z0-9_-]{0,63}\)$/.test(value)) {
        errors.push(`${at}: ${key} must reference a local id: url(#id)`);
      }
      if (["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height",
        "stroke-width", "stroke-dashoffset", "opacity", "fill-opacity", "stroke-opacity",
        "font-size", "letter-spacing", "offset", "stop-opacity", "fx", "fy", "fr"].includes(key)
        && !NUMBER_PATTERN.test(value)) {
        errors.push(`${at}: ${key} must be a number`);
      }
      if (key === "font-family" && !/^[\w\s,'"-]+$/.test(value)) errors.push(`${at}: font-family invalid`);
      if (["preserveAspectRatio", "fill-rule", "stroke-linecap", "stroke-linejoin",
        "text-anchor", "dominant-baseline", "gradientUnits", "patternUnits",
        "patternContentUnits", "clipPathUnits", "maskUnits", "maskContentUnits",
        "font-weight", "stroke-dasharray"].includes(key)
        && !/^[\w\s.,%+-]+$/.test(value)) {
        errors.push(`${at}: ${key} value not allowed`);
      }
    }
  }
  if (command === "canvas" || command === "svg") {
    if (!attrs.has("viewBox")) errors.push(`${at}: canvas requires viewBox`);
  }
  if (command === "input" || command === "select" || command === "textarea") {
    const type = command === "input" ? (attrs.get("type") || "text") : command;
    if (command === "input" && !INPUT_TYPES.has(type)) errors.push(`${at}: input type not allowed: ${type}`);
    for (const key of ["min", "max", "step"]) {
      if (attrs.has(key) && !PLAIN_NUMBER_PATTERN.test(attrs.get(key))) errors.push(`${at}: ${key} must be a number`);
    }
    if (attrs.has("value") && (type === "range" || type === "number")
      && !PLAIN_NUMBER_PATTERN.test(attrs.get("value"))) {
      errors.push(`${at}: value must be a number for type=${type}`);
    }
    if (attrs.has("data-var")) {
      const name = attrs.get("data-var");
      if (!VAR_PATTERN.test(name)) errors.push(`${at}: data-var name invalid`);
      else {
        const kind = type === "range" || type === "number" ? "number"
          : type === "checkbox" ? "boolean" : "string";
        const existing = context.vars.get(name);
        if (existing && existing !== kind) {
          errors.push(`${at}: variable ${name} declared with conflicting types (${existing} / ${kind})`);
        } else if (!existing) {
          context.vars.set(name, kind);
          context.initials.set(name, initialValue(node, type));
        }
      }
    }
  }
  if (attrs.has("data-var") && !["input", "select", "textarea"].includes(command)) {
    errors.push(`${at}: data-var is only allowed on input/select/textarea`);
  }
  if (attrs.has("data-text")) {
    const template = attrs.get("data-text");
    const expressions = templateExpressions(template);
    if (!isPlainText(template, 500) || !expressions.length) {
      errors.push(`${at}: data-text must be plain text containing {{expression}}`);
    }
    for (const expression of expressions) checkExpression(expression, at, errors);
    if (node.children.length) errors.push(`${at}: data-text replaces content; do not add children`);
  }
  if (attrs.has("data-state")) {
    const assignment = parseAssignment(attrs.get("data-state"));
    if (!assignment) errors.push(`${at}: data-state must be "name=literal"`);
    else {
      checkExpression(assignment.expr, at, errors);
      try {
        const value = evaluateExpression(assignment.expr, new Map());
        const kind = typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
        const existing = context.vars.get(assignment.name);
        if (existing && existing !== kind) {
          errors.push(`${at}: variable ${assignment.name} declared with conflicting types (${existing} / ${kind})`);
        } else if (!existing) {
          context.vars.set(assignment.name, kind);
          context.initials.set(assignment.name, value);
        }
      } catch { /* parse error already recorded */ }
    }
  }
  if (attrs.has("data-show")) {
    const spec = attrs.get("data-show");
    if (/^!?[A-Za-z_][A-Za-z0-9_]*$/.test(spec)) { /* legacy form */ }
    else checkExpression(spec, at, errors);
  }
  if (attrs.has("data-set")) {
    if (command !== "button") errors.push(`${at}: data-set is only allowed on button`);
    const assignment = parseAssignment(attrs.get("data-set"));
    if (!assignment) errors.push(`${at}: data-set must be "name=expression"`);
    else checkExpression(assignment.expr, at, errors);
  }
  if (attrs.has("data-play")) {
    if (command !== "button") errors.push(`${at}: data-play is only allowed on button`);
    if (!VAR_PATTERN.test(attrs.get("data-play"))) errors.push(`${at}: data-play must name a variable`);
    for (const key of ["data-play-from", "data-play-to", "data-play-duration"]) {
      if (attrs.has(key) && !PLAIN_NUMBER_PATTERN.test(attrs.get(key))) {
        errors.push(`${at}: ${key} must be a number`);
      }
    }
    if (attrs.has("data-play-loop") && !["true", "false"].includes(attrs.get("data-play-loop"))) {
      errors.push(`${at}: data-play-loop must be true/false`);
    }
    if (attrs.has("data-play-scale") && !["linear", "log"].includes(attrs.get("data-play-scale"))) {
      errors.push(`${at}: data-play-scale must be linear/log`);
    }
  }
  if (attrs.has("data-reset") && command !== "button") {
    errors.push(`${at}: data-reset is only allowed on button`);
  }
  if (attrs.has("data-plot")) {
    if (attrs.get("data-plot") !== "lissajous") errors.push(`${at}: data-plot only supports lissajous`);
    if (command !== "group" && command !== "g") errors.push(`${at}: data-plot is only allowed on group`);
    for (const key of ["data-frequency", "data-phase", "data-density"]) {
      if (!VAR_PATTERN.test(attrs.get(key) || "")) errors.push(`${at}: ${key} must name a variable`);
    }
    if (node.children.length) errors.push(`${at}: data-plot group must not have children`);
  }
  for (const child of node.children) {
    if (child.command) validateNode(child, { ...context, inSvg }, errors);
  }
}

function initialValue(node, type) {
  const attrs = node.attrs;
  if (type === "checkbox") return attrs.has("checked");
  if (type === "range" || type === "number") {
    const value = Number(attrs.get("value"));
    return Number.isFinite(value) ? value : 0;
  }
  if (node.command === "select") {
    const options = node.children.filter((child) => child.command === "option");
    const chosen = options.find((option) => option.attrs.has("selected")) || options[0];
    if (!chosen) return "";
    if (chosen.attrs.has("value")) return chosen.attrs.get("value");
    return chosen.children.filter((child) => child.text !== undefined).map((child) => child.text).join("");
  }
  if (node.command === "textarea") {
    return node.children.filter((child) => child.text !== undefined).map((child) => child.text).join("");
  }
  return attrs.get("value") || "";
}

// Validate a parsed scene. Returns { errors, vars, initials }.
export function validateScene(root) {
  const errors = [];
  const context = { inSvg: false, ids: new Set(), vars: new Map(), initials: new Map() };
  for (const child of root.children) {
    if (child.command) validateNode(child, context, errors);
    else errors.push("scene: text lines must be inside an element");
  }
  return { errors, vars: context.vars, initials: context.initials };
}

function formatStateValue(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}
function interpolate(template, initials) {
  return template.replace(/\{\{([\s\S]*?)\}\}/g, (_, expression) => {
    try {
      const value = evaluateExpression(expression.trim(), initials);
      if (typeof value === "number") {
        return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : "";
      }
      return formatStateValue(value);
    } catch { return ""; }
  });
}
function showValue(spec, initials) {
  if (/^!?[A-Za-z_][A-Za-z0-9_]*$/.test(spec)) {
    const negated = spec.startsWith("!");
    const value = initials.get(negated ? spec.slice(1) : spec);
    return negated ? !value : Boolean(value);
  }
  try { return Boolean(evaluateExpression(spec, initials)); } catch { return false; }
}
function lissajousPoints(frequency, phaseDegrees, density, viewBox) {
  const [vx, vy, vw, vh] = viewBox;
  const cx = vx + vw / 2;
  const cy = vy + vh / 2;
  const ax = vw * 0.42;
  const ay = vh * 0.42;
  const f = Math.min(20, Math.max(1, frequency || 3));
  const phase = ((phaseDegrees || 0) * Math.PI) / 180;
  const steps = Math.round(Math.min(60, Math.max(1, density || 12))) * 12;
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * Math.PI * 2;
    const x = cx + ax * Math.sin(f * t + phase);
    const y = cy + ay * Math.sin(t);
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return points.join(" ");
}

function renderNode(node, env) {
  const element = COMMANDS[node.command];
  const attrs = [];
  const classes = [];
  if (node.attrs.has("class")) {
    for (const name of node.attrs.get("class").split(/\s+/).filter(Boolean)) {
      classes.push(`kizi-scene-${name}`);
    }
  }
  if (classes.length) attrs.push(`class="${escapeHtml(classes.join(" "))}"`);
  let hidden = false;
  if (node.attrs.has("data-show")) hidden = !showValue(node.attrs.get("data-show"), env.initials);
  for (const [key, value] of node.attrs) {
    if (key === "class") continue;
    if (key === "id") {
      attrs.push(`id="${escapeHtml(env.idPrefix + value)}"`);
      continue;
    }
    if (key.startsWith("data-bind-")) {
      const target = key.slice("data-bind-".length);
      attrs.push(`${target}="${escapeHtml(interpolate(value, env.initials))}"`);
      attrs.push(`${key}="${escapeHtml(value)}"`);
      continue;
    }
    if (["fill", "stroke", "clip-path", "mask"].includes(key)) {
      const rewritten = value.replace(/^url\(#([A-Za-z][A-Za-z0-9_-]*)\)$/,
        (_, id) => `url(#${env.idPrefix}${id})`);
      attrs.push(`${key}="${escapeHtml(rewritten)}"`);
      continue;
    }
    if (key === "checked" || key === "selected" || key === "open") {
      attrs.push(key);
      continue;
    }
    attrs.push(`${key}="${escapeHtml(value)}"`);
  }
  if (node.command === "button" && !node.attrs.has("type")) attrs.push('type="button"');
  if (hidden) attrs.push("hidden");
  const attrText = attrs.length ? ` ${attrs.join(" ")}` : "";
  if (VOID_COMMANDS.has(node.command)) return `<${element}${attrText}>`;
  let inner = "";
  if (node.attrs.has("data-text")) {
    inner = escapeHtml(interpolate(node.attrs.get("data-text"), env.initials));
  } else if (node.attrs.get("data-plot") === "lissajous") {
    const viewBox = env.viewBox || [0, 0, 320, 240];
    const points = lissajousPoints(
      Number(env.initials.get(node.attrs.get("data-frequency"))),
      Number(env.initials.get(node.attrs.get("data-phase"))),
      Number(env.initials.get(node.attrs.get("data-density"))),
      viewBox
    );
    inner = `<polyline class="kizi-scene-plot-line" points="${points}" fill="none"></polyline>`;
  } else {
    const childEnv = (node.command === "canvas" || node.command === "svg")
      ? { ...env, viewBox: node.attrs.get("viewBox").trim().split(/[\s,]+/).map(Number) }
      : env;
    inner = node.children.map((child) => (child.command
      ? renderNode(child, childEnv)
      : escapeHtml(child.text))).join("");
  }
  return `<${element}${attrText}>${inner}</${element}>`;
}

// Render one scene fence body to static HTML. Throws on invalid input.
export function renderScene(source) {
  const { root, errors: parseErrors } = parseScene(source);
  const { errors: validateErrors, initials } = validateScene(root);
  const errors = [...parseErrors, ...validateErrors];
  if (errors.length) throw new Error(`invalid scene: ${errors.join("; ")}`);
  // Prefix SVG ids so scenes (and language templates) never collide.
  const idPrefix = `ks-${createHash("sha256").update(source).digest("hex").slice(0, 8)}-`;
  const inner = root.children.map((child) => renderNode(child, { initials, idPrefix, viewBox: null })).join("");
  return `<div class="kizi-scene" data-kizi-scene>${inner}</div>`;
}

// Extract scene fences from a Markdown body and validate them together
// (per-article limits and cross-scene variable type consistency).
export function extractScenes(body) {
  const scenes = [];
  const errors = [];
  const pattern = /^(`{3,})scene[ \t]*\n([\s\S]*?)^(`{3,})[ \t]*$/gm;
  let match;
  const articleVars = new Map();
  while ((match = pattern.exec(body)) !== null) {
    if (match[3].length < match[1].length) {
      errors.push("scene fence is not closed with at least as many backticks as it opened with");
      continue;
    }
    const source = match[2];
    scenes.push(source);
    const { root, errors: parseErrors } = parseScene(source);
    const { errors: validateErrors, vars } = validateScene(root);
    for (const error of [...parseErrors, ...validateErrors]) errors.push(error);
    for (const [name, kind] of vars) {
      const existing = articleVars.get(name);
      if (existing && existing !== kind) {
        errors.push(`scene variable ${name} declared with conflicting types across scenes (${existing} / ${kind})`);
      } else {
        articleVars.set(name, kind);
      }
    }
  }
  if (scenes.length > SCENES_PER_ARTICLE_MAX) {
    errors.push(`too many scenes (max ${SCENES_PER_ARTICLE_MAX})`);
  }
  return { scenes, errors };
}
