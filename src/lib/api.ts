export type ApiAuthUser = {
  id: string;
  username: string;
  role: "owner";
  createdAt: string;
};

export type ApiAuthStatus = {
  setupRequired: boolean;
  authenticated: boolean;
  user: ApiAuthUser | null;
};

export async function getAuthStatus(): Promise<ApiAuthStatus> {
  return request("/api/auth/status");
}

export async function setupOwner(username: string, password: string, setupToken: string): Promise<ApiAuthUser> {
  const result = await request<{ user: ApiAuthUser }>("/api/auth/setup", {
    method: "POST",
    body: JSON.stringify({ username, password, setupToken }),
  });
  return result.user;
}

export async function login(username: string, password: string): Promise<ApiAuthUser> {
  const result = await request<{ user: ApiAuthUser }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  return result.user;
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>("/api/auth/logout", {
    method: "POST",
    body: "{}",
  });
}

export type ApiTaskStatus = "queued" | "in_progress" | "completed";

export type ApiPlanStep = {
  id: string;
  title: string;
  description: string;
  deliverable?: string;
  acceptanceCriteria?: string[];
  status: "pending" | "in_progress" | "completed";
  order: number;
};

export type ApiAgentPlan = {
  summary: string;
  steps: Array<{
    id: string;
    title: string;
    description: string;
    deliverable: string;
    acceptanceCriteria: string[];
  }>;
  risks: string[];
  questions: string[];
  generatedAt: string;
  model: string;
};

export type ApiAgentStatus = {
  planner: {
    id: string;
    name: string;
    ready: boolean;
    mode: "local" | "cloud" | null;
    model: string | null;
    reason: string | null;
    toolsEnabled: false;
  };
  toolExecution: {
    enabled: boolean;
    executionAvailable: boolean;
    policy: string;
    registeredTools: string[];
    reason: string;
  };
};

export type ApiBriefVersion = {
  version: number;
  goal: string;
  context: string;
  constraints: string[];
  acceptanceCriteria: string[];
  createdAt: string;
  createdBy: string | null;
};

export type ApiTaskBrief = {
  goal: string;
  context: string;
  constraints: string[];
  acceptanceCriteria: string[];
};

export type ApiTask = {
  id: string;
  projectId: string;
  title: string;
  description: string;
  detail: string;
  category: string;
  status: ApiTaskStatus;
  brief: ApiTaskBrief;
  briefVersions?: ApiBriefVersion[];
  plan: ApiPlanStep[];
  agentPlan?: ApiAgentPlan;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

type ApiErrorPayload = {
  error?: {
    message?: string;
    code?: string;
  };
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event("nexus:unauthorized"));
    }
    const errorPayload = payload as ApiErrorPayload;
    throw new Error(errorPayload.error?.message || "Ошибка связи с NEXUS API.");
  }

  return payload as T;
}

export async function getApiHealth(): Promise<{ status: string; version: string; storage: string; aiExecution?: string }> {
  return request("/api/health");
}

export async function getAgentStatus(): Promise<ApiAgentStatus> {
  return request("/api/agents/status");
}

export async function generateAgentPlan(taskId: string): Promise<ApiTask> {
  const result = await request<{ task: ApiTask }>("/api/agents/plan", {
    method: "POST",
    body: JSON.stringify({ taskId }),
  });
  return result.task;
}

export async function listTasks(): Promise<ApiTask[]> {
  const result = await request<{ tasks: ApiTask[] }>("/api/tasks");
  return result.tasks;
}

export async function createTask(title: string): Promise<ApiTask> {
  const result = await request<{ task: ApiTask }>("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  return result.task;
}

export async function updateTaskBrief(
  id: string,
  input: {
    expectedVersion: number;
    goal: string;
    context: string;
    constraints: string[];
    acceptanceCriteria: string[];
  },
): Promise<ApiTask> {
  const result = await request<{ task: ApiTask }>("/api/tasks/" + encodeURIComponent(id) + "/brief", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return result.task;
}

export async function updateTaskStatus(id: string, status: ApiTaskStatus): Promise<ApiTask> {
  const result = await request<{ task: ApiTask }>("/api/tasks/" + encodeURIComponent(id) + "/status", {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  return result.task;
}

export type ApiProject = {
  id: string;
  name: string;
  description: string;
  status: "active" | "draft";
  createdAt: string;
  updatedAt: string;
};

export type ApiEvent = {
  id: string;
  type: string;
  taskId: string;
  title: string;
  createdAt: string;
  from?: string;
  to?: string;
  status?: string;
  briefVersion?: number;
};

export async function listProjects(): Promise<ApiProject[]> {
  const result = await request<{ projects: ApiProject[] }>("/api/projects");
  return result.projects;
}

export async function listEvents(): Promise<ApiEvent[]> {
  const result = await request<{ events: ApiEvent[] }>("/api/events");
  return result.events;
}
