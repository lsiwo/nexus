const DISABLED_REASON = "AI tool execution is disabled until multi-user authorization, sandbox isolation, outbound network controls, quotas, audit decisions, and explicit approval gates are implemented and independently tested.";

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
