// Provider "dialects": endpoint candidates, auth headers and response parsing
// for OpenAI-compatible, Anthropic and Gemini style endpoints. Used by the
// CLI layer. The copy injected into the Electron main process re-implements
// the same rules inline (self-contained snippet, no imports possible).
// API keys are never logged or persisted outside the user's own config.
import { normalizeHeaders, normalizeHeaderPreset, resolveHeaders } from "../headers.mjs";

export function normalizeBase(baseUrl) {
  return String(baseUrl || "").trim().replace(/\/+$/, "");
}

export function guessDialect(baseUrl) {
  const b = normalizeBase(baseUrl).toLowerCase();
  if (b.includes("anthropic") || b.includes("claude")) return "anthropic";
  if (b.includes("generativelanguage") || b.includes("googleapis")) return "gemini";
  return "openai";
}

export function candidatesFor(dialect, baseUrl) {
  const base = normalizeBase(baseUrl);
  const endsV1 = /\/v1$/.test(base);
  if (dialect === "anthropic") {
    return endsV1 ? [`${base}/models`] : [`${base}/v1/models`];
  }
  if (dialect === "gemini") {
    const root = base.replace(/\/v1(beta)?$/, "");
    return [`${root}/v1beta/models`];
  }
  // openai-compatible: try the most common paths first
  const cands = [];
  if (endsV1) {
    cands.push(`${base}/models`);
    cands.push(`${base.replace(/\/v1$/, "")}/models`);
  } else {
    cands.push(`${base}/v1/models`);
    cands.push(`${base}/models`);
  }
  if (/\/api$/.test(base)) {
    cands.unshift(`${base}/v1/models`);
    cands.push(`${base.replace(/\/api$/, "")}/v1/models`);
  }
  return [...new Set(cands)];
}

export function authHeaders(dialect, apiKey, extraHeaders, headerPreset = "none", defaults = {}) {
  const custom = normalizeHeaders(extraHeaders);
  const h = resolveHeaders({
    defaults: { Accept: "application/json", ...defaults },
    preset: normalizeHeaderPreset(headerPreset),
    custom,
  });
  const key = String(apiKey || "").trim();
  const auth = {};
  if (dialect === "anthropic") {
    if (key) {
      auth["x-api-key"] = key;
      auth.authorization = `Bearer ${key}`;
    }
    if (!Object.prototype.hasOwnProperty.call(h, "anthropic-version")) h["anthropic-version"] = "2023-06-01";
  } else if (dialect === "gemini") {
    if (key) auth["x-goog-api-key"] = key;
  } else if (key) {
    auth.authorization = `Bearer ${key}`;
  }
  return resolveHeaders({ defaults: h, auth });
}

const VISION_RE =
  /(4o|4\.1|omni|vision|vl-|-vl|glm-4v|glm-5v|gemini|claude-[3-9]|pixtral|llava|internvl|gpt-5)/i;

export function visionGuess(id) {
  return VISION_RE.test(id || "");
}

const REASONING_LEVEL_ORDER = ["none", "minimal", "disabled", "enabled", "low", "medium", "high", "xhigh", "max"];

function normalizeReasoningLevels(raw) {
  if (!Array.isArray(raw)) return [];
  const levels = [];
  for (const item of raw) {
    const value = typeof item === "string"
      ? item
      : item && typeof item === "object"
        ? (item.effort ?? item.level ?? item.value ?? item.name ?? item.id)
        : "";
    const level = String(value ?? "").trim().toLowerCase();
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels.sort((a, b) => {
    const ai = REASONING_LEVEL_ORDER.indexOf(a);
    const bi = REASONING_LEVEL_ORDER.indexOf(b);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return a.localeCompare(b);
  });
}

export function modelReasoningLevels(item) {
  if (!item || typeof item !== "object") return [];
  const candidates = [
    item.reasoning_levels,
    item.reasoningLevels,
    item.supported_reasoning_levels,
    item.supportedReasoningLevels,
    item.supported_reasoning_efforts,
    item.supportedReasoningEfforts,
    item.reasoning?.levels,
    item.reasoning?.efforts,
    item.reasoning?.supported_levels,
    item.reasoning?.supportedLevels,
    item.capabilities?.reasoning?.levels,
    item.capabilities?.reasoning_levels,
  ];
  for (const candidate of candidates) {
    const levels = normalizeReasoningLevels(candidate);
    if (levels.length) return levels;
  }
  return [];
}

export function modelMetadata(item, id = "") {
  const modelId = String(id || item?.id || item?.name || "").trim().replace(/^models\//, "");
  const reasoningLevels = modelReasoningLevels(item);
  const contextWindow = Number(item?.context_length ?? item?.context_window ?? item?.contextWindow ?? item?.max_input_tokens ?? item?.limit?.context);
  const maxOutputTokens = Number(item?.max_output_tokens ?? item?.maxOutputTokens ?? item?.limit?.output);
  return {
    id: modelId,
    visionGuess: visionGuess(modelId),
    ...(reasoningLevels.length ? { reasoningLevels } : {}),
    ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    ...(Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? { maxOutputTokens } : {}),
  };
}

// Accepts the response shapes seen in the wild per dialect; returns model
// metadata including upstream reasoning levels when the provider exposes them.
export function parseModelsResponse(dialect, json) {
  const out = [];
  const byId = new Map();
  const push = (raw) => {
    const rawId = typeof raw === "string" ? raw.trim() : String(raw?.id ?? raw?.name ?? "").trim();
    if (!rawId) return;
    const id = rawId.replace(/^models\//, "");
    const meta = modelMetadata(raw, id);
    const previous = byId.get(id);
    if (previous) {
      const merged = { ...previous, ...meta };
      if (previous.reasoningLevels && !meta.reasoningLevels) merged.reasoningLevels = previous.reasoningLevels;
      byId.set(id, merged);
    } else {
      byId.set(id, meta);
    }
  };
  const list = Array.isArray(json)
    ? json
    : Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : [];
  for (const item of list) push(item);
  out.push(...byId.values());
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchModels(baseUrl, apiKey, { dialect = "auto", headers, headerPreset = "none", timeoutMs = 10000, signal } = {}) {
  const dialects = dialect === "auto" ? ["openai", "anthropic", "gemini"] : [dialect];
  const errors = [];
  for (const d of dialects) {
    for (const url of candidatesFor(d, baseUrl)) {
      const target =
        d === "gemini" && !url.includes("key=") && apiKey
          ? `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(apiKey.trim())}`
          : url;
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        if (signal) signal.addEventListener("abort", () => ctrl.abort(), { once: true });
        const res = await fetch(target, { headers: authHeaders(d, apiKey, headers, headerPreset), signal: ctrl.signal, redirect: "error" });
        clearTimeout(t);
        if (!res.ok) {
          errors.push(`${d} ${redactUrl(target)} -> HTTP ${res.status}`);
          continue;
        }
        const json = await res.json();
        const models = parseModelsResponse(d, json);
        if (models.length) return { ok: true, dialect: d, models };
        errors.push(`${d} ${redactUrl(target)} -> 0 models`);
      } catch (e) {
        errors.push(`${d} ${redactUrl(target)} -> ${e.name === "AbortError" ? "timeout" : e.message}`);
      }
    }
  }
  return { ok: false, error: errors.join("; ") };
}

export function redactUrl(url) {
  return String(url).replace(/([?&])key=[^&]*/g, "$1key=***");
}

// Empirical vision probe: send a 1x1 PNG and see whether the model accepts it.
export const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export async function probeVision(baseUrl, apiKey, model, { dialect = "auto", headers, headerPreset = "none", timeoutMs = 15000 } = {}) {
  const base = normalizeBase(baseUrl);
  const attempts =
    dialect === "auto" ? ["openai", "anthropic"] : [dialect];
  for (const d of attempts) {
    const url =
      d === "anthropic"
        ? `${/\/v1$/.test(base) ? base : `${base}/v1`}/messages`
        : `${/\/v1$/.test(base) ? base : `${base}/v1`}/chat/completions`;
    const body =
      d === "anthropic"
        ? {
            model,
            max_tokens: 10,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Reply with one word: OK" },
                  { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_1PX } },
                ],
              },
            ],
          }
        : {
            model,
            max_tokens: 10,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Reply with one word: OK" },
                  { type: "image_url", image_url: { url: `data:image/png;base64,${PNG_1PX}` } },
                ],
              },
            ],
          };
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(url, {
        method: "POST",
        headers: authHeaders(d, apiKey, headers, headerPreset, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
        signal: ctrl.signal,
        redirect: "error",
      });
      clearTimeout(t);
      const text = await res.text();
      if (res.ok) return { ok: true, vision: true, dialect: d };
      if (res.status === 400 && /image|multimodal|vision|modalit/i.test(text))
        return { ok: true, vision: false, dialect: d, detail: "rejected image input" };
      if (res.status === 404) continue;
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    } catch (e) {
      if (d === attempts[attempts.length - 1])
        return { ok: false, error: e.name === "AbortError" ? "timeout" : e.message };
    }
  }
  return { ok: false, error: "no endpoint accepted the probe" };
}
