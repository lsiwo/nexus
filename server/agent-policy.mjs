const DISABLED_REASON = "AI tool execution is disabled until multi-user authorization, sandbox isolation, outbound network controls, quotas, audit decisions, and explicit approval gates are implemented and independently tested.";

const TOOL_CATEGORIES = new Map([
  ["shell.execute", "shell"],
  ["filesystem.read", "filesystem_read"],
  ["filesystem.write", "filesystem_write"],
  ["network.fetch", "network"],
  ["browser.navigate", "browser"],
  ["email.send", "messaging"],
  ["messaging.send", "messaging"],
  ["calendar.create", "calendar"],
  ["payments.create", "payments"],
]);

export function getAgentExecutionStatus() {
  return Object.freeze({
    enabled: false,
    executionAvailable: false,
    policy: "default-deny",
    registeredTools: [],
    reason: DISABLED_REASON,
  });
}

/**
 * Return a low-sensitivity category for audit records.
 * Never return caller-supplied tool names, arguments, URLs, or payloads.
 */
export function classifyToolRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request)) return "unknown";
  if (typeof request.tool !== "string") return "unknown";
  return TOOL_CATEGORIES.get(request.tool) || "unknown";
}

/**
 * Fail-closed authorization boundary for future agent integrations.
 * This function never executes a tool and currently denies every request.
 */
export function authorizeToolRequest(_request) {
  return Object.freeze({
    allowed: false,
    code: "agent_execution_disabled",
    reason: DISABLED_REASON,
  });
}
