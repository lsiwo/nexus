# NEXUS Agents — first runtime

## Current agent

**Task Architect** is the first connected agent. It turns an existing task brief into a structured plan containing a summary, 3–8 steps, deliverables, acceptance criteria, risks, and clarification questions.

It is a planning agent, not an executor. It cannot call tools, run code, access the filesystem, browse websites, send messages, create calendar events, or make payments. Proposed steps remain proposals until a person performs or approves the relevant work.

## Provider architecture

The provider adapter uses the OpenAI-compatible Chat Completions format and runs only in the API process. It supports:

- Local Ollama at http://127.0.0.1:11434/v1 by default.
- Cloud providers through HTTPS and a server-side API key.

The frontend never receives the API key. The provider URL is fixed by local server configuration, not by the browser or model. Redirects are rejected. Cloud URLs using localhost, private IP literals, or local/internal hostnames are rejected. The provider response is bounded to 256 KiB and the request timeout is 3–60 seconds.

## Configuration

Copy .env.example to .env and set:

~~~dotenv
NEXUS_LLM_BASE_URL=http://127.0.0.1:11434/v1
NEXUS_LLM_MODEL=qwen3.5:4b
NEXUS_LLM_API_KEY=
NEXUS_LLM_TIMEOUT_MS=30000
~~~

For a local first run, install Ollama and run ollama pull qwen3.5:4b. The official Ollama library lists this multimodal 4B model at approximately 3.3–4.0 GB. For cloud services, use the provider's HTTPS OpenAI-compatible base URL and put its key in NEXUS_LLM_API_KEY. Do not commit .env, share it, or paste the key into a browser field. The repository ignores .env files.

## API

- GET /api/agents/status — reports whether Task Architect has a configured provider. It never returns the API key or provider URL.
- POST /api/agents/plan — accepts only a task UUID, loads the authenticated owner's saved task, calls the provider, validates the response, and saves the plan.

The endpoint is session-protected, rate-limited, and allows one active planner run per owner. It captures the brief version before generation and refuses to save if the brief changed while the model was responding.

## Security boundary

- The system prompt explicitly treats task content as untrusted data.
- Model output must be valid JSON with a strict schema and bounded field lengths.
- No tool definitions are sent to the provider.
- Existing tool authorization remains default-deny.
- A generated plan does not change task status to completed.
- Public production startup remains blocked until the release gates in SECURITY.md and docs/security/RELEASE_GATE.md are met.

## Verification

Run:

~~~powershell
npm ci
npm test
npm run build
~~~
