import { isIP } from "node:net";

const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:11434/v1";
const MAX_PROVIDER_RESPONSE_BYTES = 256 * 1024;

export class LlmProviderError extends Error {
  constructor(message, statusCode = 502, code = "agent_provider_error") {
    super(message);
    this.name = "LlmProviderError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function normalizedHost(hostname) {
  return String(hostname || "").toLowerCase().replace(/^\[|\]$/gu, "");
}

function isLoopbackHost(hostname) {
  const host = normalizedHost(hostname);
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function isUnsafeRemoteHost(hostname) {
  const host = normalizedHost(hostname);
  if (!host || isIP(host) !== 0 || !host.includes(".")) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".test") ||
    host.endsWith(".invalid") ||
    host === "metadata.google.internal"
  ) return true;
  return false;
}

function parseTimeout(value) {
  if (value === undefined || value === "") return 30_000;
  if (!/^\d{1,5}$/u.test(String(value))) return null;
  const timeout = Number(value);
  return Number.isSafeInteger(timeout) && timeout >= 3_000 && timeout <= 60_000 ? timeout : null;
}

export function getLlmProviderConfig(env = process.env) {
  const rawBaseUrl = typeof env.NEXUS_LLM_BASE_URL === "string" && env.NEXUS_LLM_BASE_URL.trim()
    ? env.NEXUS_LLM_BASE_URL.trim()
    : DEFAULT_LOCAL_BASE_URL;
  const model = typeof env.NEXUS_LLM_MODEL === "string" ? env.NEXUS_LLM_MODEL.trim() : "";
  const apiKey = typeof env.NEXUS_LLM_API_KEY === "string" ? env.NEXUS_LLM_API_KEY.trim() : "";
  const timeoutMs = parseTimeout(env.NEXUS_LLM_TIMEOUT_MS);

  if (!model) {
    return {
      configured: false,
      mode: "local",
      model: null,
      reason: "Модель не настроена. Укажите NEXUS_LLM_MODEL в локальном файле .env.",
    };
  }
  if (model.length > 120 || /[\u0000-\u001f\u007f]/u.test(model)) {
    return { configured: false, mode: null, model: null, reason: "Имя модели в конфигурации некорректно." };
  }
  if (apiKey.length > 512 || /[\u0000-\u001f\u007f]/u.test(apiKey)) {
    return { configured: false, mode: null, model, reason: "Ключ провайдера в конфигурации некорректен." };
  }
  if (timeoutMs === null) {
    return { configured: false, mode: null, model, reason: "NEXUS_LLM_TIMEOUT_MS должен быть от 3000 до 60000 миллисекунд." };
  }

  let url;
  try {
    url = new URL(rawBaseUrl);
  } catch {
    return { configured: false, mode: null, model, reason: "Адрес ИИ-провайдера в конфигурации некорректен." };
  }

  if (url.username || url.password || url.search || url.hash || url.pathname.split("/").includes("..")) {
    return { configured: false, mode: null, model, reason: "Адрес ИИ-провайдера содержит запрещённые компоненты." };
  }

  const local = isLoopbackHost(url.hostname);
  if (local) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { configured: false, mode: null, model, reason: "Локальный провайдер должен использовать HTTP или HTTPS." };
    }
  } else {
    if (url.protocol !== "https:") {
      return { configured: false, mode: null, model, reason: "Для облачного ИИ-провайдера разрешён только HTTPS." };
    }
    if (isUnsafeRemoteHost(url.hostname)) {
      return { configured: false, mode: null, model, reason: "Адрес облачного ИИ-провайдера не прошёл проверку безопасности." };
    }
    if (!apiKey) {
      return { configured: false, mode: "cloud", model, reason: "Для облачного ИИ-провайдера требуется NEXUS_LLM_API_KEY." };
    }
  }

  const baseUrl = url.origin + url.pathname.replace(/\/+$/u, "");
  return {
    configured: true,
    baseUrl,
    model,
    apiKey,
    timeoutMs,
    mode: local ? "local" : "cloud",
  };
}

export function getLlmProviderStatus(env = process.env) {
  const config = getLlmProviderConfig(env);
  return {
    provider: "OpenAI-compatible",
    ready: config.configured,
    mode: config.mode || null,
    model: config.model || null,
    reason: config.reason || null,
  };
}

export async function completeChat(messages, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  maxTokens = 1_600,
  temperature = 0.2,
} = {}) {
  const config = getLlmProviderConfig(env);
  if (!config.configured) {
    throw new LlmProviderError(config.reason || "ИИ-провайдер не настроен.", 503, "agent_provider_not_configured");
  }
  if (typeof fetchImpl !== "function") {
    throw new LlmProviderError("В этой версии Node.js недоступен HTTP-клиент.", 503, "agent_provider_unavailable");
  }
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 8) {
    throw new TypeError("Messages must be an array with 1–8 entries.");
  }

  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (config.apiKey) headers.Authorization = "Bearer " + config.apiKey;

  let response;
  try {
    response = await fetchImpl(config.baseUrl + "/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(config.timeoutMs),
      headers,
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature,
        max_tokens: maxTokens,
      }),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new LlmProviderError("ИИ-провайдер не ответил за отведённое время.", 504, "agent_provider_timeout");
    }
    throw new LlmProviderError("Не удалось связаться с ИИ-провайдером. Проверьте адрес и доступность сервиса.", 502, "agent_provider_unavailable");
  }

  let raw;
  try {
    raw = await response.text();
  } catch {
    throw new LlmProviderError("Не удалось прочитать ответ ИИ-провайдера.", 502, "agent_provider_error");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_PROVIDER_RESPONSE_BYTES) {
    throw new LlmProviderError("Ответ ИИ-провайдера превысил допустимый размер.", 502, "agent_provider_response_too_large");
  }
  if (!response.ok) {
    throw new LlmProviderError("ИИ-провайдер отклонил запрос (HTTP " + response.status + ").", 502, "agent_provider_error");
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new LlmProviderError("ИИ-провайдер вернул некорректный JSON.", 502, "agent_provider_invalid_response");
  }

  const messageContent = payload?.choices?.[0]?.message?.content;
  const content = typeof messageContent === "string"
    ? messageContent
    : Array.isArray(messageContent)
      ? messageContent.map((part) => typeof part?.text === "string" ? part.text : "").join("")
      : "";

  if (!content.trim()) {
    throw new LlmProviderError("ИИ-провайдер вернул пустой ответ.", 502, "agent_provider_empty_response");
  }

  return { content, model: config.model };
}
