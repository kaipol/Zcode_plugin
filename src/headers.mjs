// Request-header identities shared by the CLI and the injected feature copies.
// Presets intentionally use stable, version-neutral markers; they do not carry
// credentials or try to reproduce volatile browser/session headers.

const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
]);
const PROTECTED_HEADERS = new Set(["authorization", "x-api-key", "x-goog-api-key"]);
const PROTOCOL_HEADERS = new Set(["content-type"]);

export const HEADER_PRESETS = Object.freeze({
  none: Object.freeze({}),
  // Codex CLI's stable origin marker is used instead of a versioned UA.
  codex: Object.freeze({ originator: "codex_cli_rs" }),
  // Claude Code's public client markers are deliberately version-neutral.
  "claude-code": Object.freeze({ "user-agent": "claude-code" }),
  "gemini-cli": Object.freeze({ "user-agent": "gemini-cli" }),
  cursor: Object.freeze({ "user-agent": "cursor" }),
  aider: Object.freeze({ "user-agent": "aider" }),
  continue: Object.freeze({ "user-agent": "continue" }),
});

const PRESET_ALIASES = Object.freeze({
  "": "none",
  default: "none",
  "codex-cli": "codex",
  "openai-codex": "codex",
  claude: "claude-code",
  "claude_code": "claude-code",
  gemini: "gemini-cli",
  "gemini_cli": "gemini-cli",
});

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function normalizeHeaderPreset(value = "none") {
  const raw = String(value ?? "none").trim().toLowerCase();
  const name = PRESET_ALIASES[raw] || raw;
  if (!Object.prototype.hasOwnProperty.call(HEADER_PRESETS, name)) {
    throw new Error(`unknown request-header preset: ${value}`);
  }
  return name;
}

export function normalizeHeaders(input, { allowProtected = false, allowProtocol = false } = {}) {
  if (input == null) return {};
  if (!isPlainObject(input)) throw new TypeError("request headers must be a plain object");
  const out = {};
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = String(rawName).trim().toLowerCase();
    if (!name || name.length > 256 || !TOKEN_RE.test(name)) {
      throw new Error(`invalid request-header name: ${rawName}`);
    }
    if (FORBIDDEN_HEADERS.has(name)) throw new Error(`request-header is not allowed: ${rawName}`);
    if (PROTECTED_HEADERS.has(name) && !allowProtected) {
      throw new Error(`request-header is managed by the provider: ${rawName}`);
    }
    if (PROTOCOL_HEADERS.has(name) && !allowProtocol) {
      throw new Error(`request-header is managed by the protocol: ${rawName}`);
    }
    if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") {
      throw new Error(`request-header value must be scalar: ${rawName}`);
    }
    const value = String(rawValue);
    if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(`request-header contains a control character: ${rawName}`);
    if (value.length > 8192) throw new Error(`request-header value is too long: ${rawName}`);
    out[name] = value;
  }
  return out;
}

export function mergeHeaderMaps(...inputs) {
  const out = {};
  for (const input of inputs) {
    const next = normalizeHeaders(input);
    Object.assign(out, next);
  }
  return out;
}

export function presetHeaders(preset = "none") {
  return normalizeHeaders(HEADER_PRESETS[normalizeHeaderPreset(preset)]);
}

// Defaults < preset < custom < auth. Authentication is intentionally the final
// layer so a copied config cannot create a second case-variant auth header.
export function resolveHeaders({ defaults, preset = "none", custom, auth } = {}) {
  const out = Object.assign(
    {},
    normalizeHeaders(defaults, { allowProtocol: true }),
    presetHeaders(preset),
    normalizeHeaders(custom),
  );
  if (auth != null) Object.assign(out, normalizeHeaders(auth, { allowProtected: true, allowProtocol: true }));
  return out;
}

export function parseHeaderSpec(spec) {
  const raw = String(spec ?? "");
  const colon = raw.indexOf(":");
  const equal = raw.indexOf("=");
  const split = colon >= 0 && (equal < 0 || colon < equal) ? colon : equal;
  if (split <= 0) throw new Error(`header must use Name: value syntax: ${raw}`);
  const name = raw.slice(0, split).trim();
  const value = raw.slice(split + 1).trim();
  if (!name || !value) throw new Error(`header must include a name and value: ${raw}`);
  return normalizeHeaders({ [name]: value });
}

export function headerPresetList() {
  return Object.entries(HEADER_PRESETS).map(([name, headers]) => ({
    name,
    headers: { ...headers },
  }));
}

export function headerNameSet(input) {
  return new Set(Object.keys(normalizeHeaders(input)));
}
