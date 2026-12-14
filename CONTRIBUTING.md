# Разработка NEXUS

## Требования
- Node.js 20+
- npm 10+

## Локальный запуск

```bash
npm install
npm run dev
```

## Проверки

```bash
npm run typecheck
npm run build
npm run preview
```

## Правила проекта

- Все пользовательские тексты первой версии — на русском языке.
- Валюта продукта для РФ — российский рубль (₽).
- Не коммитить секреты, API-ключи и персональные данные.
- Не показывать демонстрационные действия как реальные AI-выполнения.
- Новые модули должны иметь явные входные данные, выходные артефакты и критерии завершения.
- Внешние действия и расходы должны проходить через явное подтверждение пользователя.
- Новые функции сопровождаются документацией и тестами там, где это возможно.


## Security requirements

- Never commit credentials, API keys, private keys, tokens, local databases, or user data.
- Treat task content, imported documents, URLs, and tool output as untrusted data.
- Do not add public endpoints or external network listeners without authentication, authorization, abuse controls, and a threat-model update.
- New AI tools must follow `docs/security/AI_AGENT_POLICY.md`; no unrestricted shell, filesystem, or network access.
- Add regression tests for every security fix. Do not mark a security control complete based on documentation alone.


## Authentication and session changes

- Add tests for setup, login, logout, expiry, brute-force limits, and unauthorized access.
- Never store plaintext passwords or session tokens in persistent storage or logs.
- Never accept identity or role claims from request bodies, query parameters, localStorage, or model output.
- Keep all state-changing browser requests behind exact Origin validation and SameSite cookies.
- Do not remove the production startup guard until every release gate has implementation and test evidence.
