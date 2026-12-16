import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_INPUT_BYTES = 1024 * 1024;
const RETRYABLE_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);
const NON_RETRYABLE_ERROR = /\b(?:invalid_api_key|incorrect_api_key|insufficient_quota|quota_exceeded|billing_hard_limit_reached|payment_required|model_not_found|invalid_request_error|context_length_exceeded|unsupported_parameter|unsupported_value|content_filter|policy_violation|account_disabled|account_suspended|authentication_error|unauthorized|forbidden)\b|(?:invalid|incorrect)\s+(?:api\s*key|credential)|(?:api\s*key|credential)\s+(?:is\s+)?(?:invalid|incorrect)|(?:insufficient|exceeded)\s+(?:quota|credits?)|(?:quota|credits?)\s+(?:is\s+)?(?:exhausted|exceeded)|(?:billing|payment)\s+(?:issue|required|failed)|(?:余额|额度|配额).{0,12}(?:不足|用尽|耗尽)|(?:账户|账号).{0,12}(?:停用|禁用|冻结)|(?:密钥|凭据).{0,12}(?:无效|错误)|(?:认证失败|未授权|权限不足|模型不存在|上下文长度超限|不支持的参数|内容策略拒绝)/iu;
const NETWORK_ERROR = /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_SOCKET_TIMEOUT)\b/i;
const TRANSIENT_ERROR = /\b(?:overloaded_error|rate_limit_error|internal_server_error|server_error|service_unavailable|gateway_timeout|bad_gateway|temporarily_unavailable|upstream_timeout)\b|temporarily unavailable|service is overloaded|server is overloaded|provider is overloaded|upstream.{0,24}(?:timeout|unavailable|error)|(?:request|connection|network).{0,24}(?:timed out|timeout|reset|closed)|socket hang up|too many requests|rate limit exceeded|please retry later|(?:服务暂时不可用|服务器繁忙|服务过载|网关超时|内部服务器错误|网络超时|连接超时|连接重置)/iu;
const STRUCTURED_RETRYABLE_NETWORK_FAILURE = /^[ \t]*Turn execution failed[ \t]*\r?\n(?=[^\r\n]*\bprovider=[^\s]+)(?=[^\r\n]*\bprovider_code=(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_SOCKET_TIMEOUT)\b)(?=[^\r\n]*\breason=network_error\b)(?=[^\r\n]*\bretryable=true\b)[^\r\n]*$/im;
const STRONG_RETRYABLE_ERROR = /\b(?:rate[_ -]limit[_ -](?:error|exceeded)|too many requests|overloaded_error|internal_server_error|server_error|service_unavailable|gateway_timeout|bad_gateway|temporarily_unavailable|upstream_timeout)\b/iu;
const PROVIDER_CONTEXT = /\b(?:api|provider|vendor|upstream|gateway|server|service|request|network)\b|(?:供应商|服务商|上游|接口|服务器|服务端|网络|请求)/iu;
const ERROR_CONTEXT = /\b(?:error|failed|failure|exception|unavailable|overloaded|timeout|timed out|reset|rate limit|too many requests)\b|(?:错误|失败|异常|不可用|超时|繁忙|过载)/iu;
const STATUS_PATTERNS = [
  /\bHTTP(?:\/\d(?:\.\d)?)?\s*(?:error\s*)?[:=]?\s*(\d{3})\b/gi,
  /\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/gi,
  /\b(?:returned|responded with|got)\s+(?:HTTP\s*)?(\d{3})\b/gi,
  /\b(?:error|failed|failure|exception)(?:\s+code)?\s*[:=]?\s*(\d{3})\b/gi,
  /\bcode\s*[:=]\s*["']?(\d{3})\b/gi,
  /\b(\d{3})\s+(?:bad request|unauthorized|forbidden|not found|too many requests|internal server error|bad gateway|service unavailable|gateway timeout|request timeout)\b/gi,
];

function extractResponseText(input) {
  const candidates = [
    input.last_assistant_message,
    input.lastAssistantMessage,
    input.responsePreview,
    input.response_preview,
    input.assistantResponse,
    input.assistant_response,
    input.response,
    input.message?.text,
    input.message?.content,
    input.text,
    input.content,
  ];
  return candidates.find((value) => typeof value === "string" && value.trim())?.trim() ?? "";
}

function extractStatus(text) {
  for (const pattern of STATUS_PATTERNS) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    if (match) return Number(match[1]);
  }
  return null;
}

export function isRetryableProviderError(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  if (NON_RETRYABLE_ERROR.test(text)) return false;
  if (/^[ \t]*Turn execution failed(?:[ \t]*\r?\n|$)/im.test(text)) {
    return STRUCTURED_RETRYABLE_NETWORK_FAILURE.test(text);
  }

  const status = extractStatus(text);
  if (status !== null) {
    return RETRYABLE_STATUS_CODES.has(status) && (PROVIDER_CONTEXT.test(text) || ERROR_CONTEXT.test(text));
  }
  if (NETWORK_ERROR.test(text)) return PROVIDER_CONTEXT.test(text) && ERROR_CONTEXT.test(text);
  if (STRONG_RETRYABLE_ERROR.test(text)) return true;
  return TRANSIENT_ERROR.test(text) && PROVIDER_CONTEXT.test(text) && ERROR_CONTEXT.test(text);
}

export function createStopHookOutput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.stop_hook_active === true || input.stopHookActive === true) return null;

  const eventName = input.hook_event_name ?? input.hookEventName ?? input.event;
  if (typeof eventName === "string" && eventName.toLowerCase() !== "stop") return null;

  if (!isRetryableProviderError(extractResponseText(input))) return null;

  return {
    continue: true,
    hookSpecificOutput: {
      hookEventName: "Stop",
      additionalContext: "The previous response ended because of a retryable provider error. Continue the same request by retrying the response; do not invent missing content or claim success until a complete answer is available.",
    },
  };
}

async function readHookInput() {
  let input = "";
  let size = 0;
  for await (const chunk of process.stdin) {
    size += Buffer.byteLength(chunk);
    if (size > MAX_INPUT_BYTES) return null;
    input += chunk;
  }

  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

async function run() {
  const output = createStopHookOutput(await readHookInput());
  if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run().catch(() => {});
}
