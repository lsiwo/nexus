import { randomBytes, randomUUID, scrypt, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/u;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const COOKIE_NAME = "nexus_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const IDLE_TTL_MS = 30 * 60 * 1000;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);

export class AuthError extends Error {
  constructor(message, statusCode = 400, code = "auth_error") {
    super(message);
    this.name = "AuthError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function normalizeUsername(value) {
  if (typeof value !== "string") {
    throw new AuthError("Укажите имя пользователя.", 422, "invalid_username");
  }
  const username = value.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username)) {
    throw new AuthError("Имя пользователя должно содержать 3–32 символа: латиницу, цифры, точку, дефис или подчёркивание.", 422, "invalid_username");
  }
  return username;
}

function normalizePassword(value) {
  if (typeof value !== "string") {
    throw new AuthError("Укажите пароль.", 422, "invalid_password");
  }
  const password = value.normalize("NFKC");
  const length = Array.from(password).length;
  if (length < 14 || length > 128 || Buffer.byteLength(password, "utf8") > 512 || CONTROL_CHARACTERS.test(password)) {
    throw new AuthError("Пароль должен содержать 14–128 символов без управляющих символов.", 422, "weak_password");
  }
  return password;
}

async function derivePassword(password, salt) {
  return await scryptAsync(password, salt, KEY_LENGTH, SCRYPT_OPTIONS);
}

function publicUser(user) {
  return { id: user.id, username: user.username, role: "owner", createdAt: user.createdAt };
}

function readCookie(request) {
  const header = request.headers?.cookie;
  if (typeof header !== "string") return null;
  const values = header.split(";").map((part) => part.trim()).filter((part) => part.startsWith(COOKIE_NAME + "="));
  if (values.length !== 1) return null;
  const value = values[0].slice(COOKIE_NAME.length + 1);
  return /^[A-Za-z0-9_-]{40,64}$/u.test(value) ? value : null;
}

function hashToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export class AuthService {
  constructor({
    file = path.join(process.cwd(), "data", "nexus-auth.json"),
    legacyFile = path.join(process.cwd(), "data", "nexus-auth.json"),
    sessionTtlMs = SESSION_TTL_MS,
    idleTtlMs = IDLE_TTL_MS,
    secureCookies = process.env.NODE_ENV === "production",
    maxSessions = 10,
    now = () => Date.now(),
  } = {}) {
    this.file = path.resolve(file);
    this.legacyFile = legacyFile ? path.resolve(legacyFile) : null;
    this.sessionTtlMs = sessionTtlMs;
    this.idleTtlMs = idleTtlMs;
    this.secureCookies = secureCookies;
    this.maxSessions = maxSessions;
    this.now = now;
    this.user = null;
    this.bootstrapTokenHash = null;
    this.sessions = new Map();
    this.initialized = false;
    this.writeQueue = Promise.resolve();
  }

  async initialize() {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(path.dirname(this.file), 0o700);

    let content = null;
    let sourceFile = this.file;
    try {
      content = await readFile(this.file, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw new Error("Не удалось прочитать защищённую учётную запись NEXUS: " + error.message);
      }
      if (this.legacyFile && this.legacyFile !== this.file) {
        try {
          content = await readFile(this.legacyFile, "utf8");
          sourceFile = this.legacyFile;
        } catch (legacyError) {
          if (legacyError?.code !== "ENOENT") {
            throw new Error("Не удалось прочитать старую учётную запись NEXUS: " + legacyError.message);
          }
        }
      }
    }

    if (content !== null) {
      try {
        const parsed = JSON.parse(content);
        const user = parsed?.user;
        if (
          parsed?.schemaVersion !== 1 ||
          !user ||
          typeof user.id !== "string" ||
          typeof user.username !== "string" ||
          !USERNAME_PATTERN.test(user.username) ||
          typeof user.salt !== "string" ||
          !/^[a-f0-9]{32}$/u.test(user.salt) ||
          typeof user.passwordHash !== "string" ||
          !/^[a-f0-9]{128}$/u.test(user.passwordHash) ||
          typeof user.createdAt !== "string"
        ) {
          throw new Error("Неверная структура файла учётной записи.");
        }
        this.user = user;
      } catch (error) {
        throw new Error("Не удалось прочитать защищённую учётную запись NEXUS: " + error.message);
      }

      if (sourceFile !== this.file) {
        if (process.platform !== "win32") {
          await chmod(sourceFile, 0o600);
          await chmod(path.dirname(sourceFile), 0o700);
        }
        await this.persistUser(this.user);
      } else if (process.platform !== "win32") {
        await chmod(this.file, 0o600);
      }
    }

    const bootstrapToken = this.user ? null : randomBytes(32).toString("base64url");
    this.bootstrapTokenHash = bootstrapToken ? hashToken(bootstrapToken) : null;
    this.initialized = true;
    return { ...this.getStatus(), bootstrapToken };
  }

  assertInitialized() {
    if (!this.initialized) throw new Error("AuthService ещё не инициализирован.");
  }

  getStatus(request) {
    this.assertInitialized();
    const session = request ? this.getSession(request) : null;
    return {
      setupRequired: !this.user,
      authenticated: Boolean(session),
      user: session,
    };
  }

  async persistUser(user) {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(path.dirname(this.file), 0o700);
    const temporaryFile = this.file + "." + process.pid + "." + randomUUID() + ".tmp";
    let handle;
    try {
      handle = await open(temporaryFile, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ schemaVersion: 1, user }, null, 2), "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporaryFile, this.file);
      if (process.platform !== "win32") await chmod(this.file, 0o600);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await unlink(temporaryFile).catch(() => undefined);
      throw error;
    }
  }

  setupOwner(usernameValue, passwordValue, bootstrapTokenValue) {
    this.assertInitialized();
    const operation = this.writeQueue.then(async () => {
      if (this.user) throw new AuthError("Учётная запись владельца уже создана.", 409, "setup_already_completed");
      const suppliedHash = hashToken(typeof bootstrapTokenValue === "string" ? bootstrapTokenValue : "");
      const supplied = Buffer.from(suppliedHash, "hex");
      const expected = this.bootstrapTokenHash ? Buffer.from(this.bootstrapTokenHash, "hex") : Buffer.alloc(32);
      if (!this.bootstrapTokenHash || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw new AuthError("Неверный одноразовый код первичной настройки.", 403, "invalid_setup_token");
      }
      const username = normalizeUsername(usernameValue);
      const password = normalizePassword(passwordValue);
      const salt = randomBytes(16);
      const passwordHash = await derivePassword(password, salt);
      const user = {
        id: randomUUID(),
        username,
        salt: salt.toString("hex"),
        passwordHash: Buffer.from(passwordHash).toString("hex"),
        createdAt: new Date(this.now()).toISOString(),
      };
      await this.persistUser(user);
      this.user = user;
      this.bootstrapTokenHash = null;
      return publicUser(user);
    });
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }

  async verifyCredentials(usernameValue, passwordValue) {
    this.assertInitialized();
    let username;
    let password;
    try {
      username = normalizeUsername(usernameValue);
      password = normalizePassword(passwordValue);
    } catch {
      await derivePassword(typeof passwordValue === "string" ? passwordValue.slice(0, 128) : "", DUMMY_SALT);
      return null;
    }

    if (!this.user || username !== this.user.username) {
      await derivePassword(password, DUMMY_SALT);
      return null;
    }

    const candidate = Buffer.from(await derivePassword(password, Buffer.from(this.user.salt, "hex")));
    const expected = Buffer.from(this.user.passwordHash, "hex");
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return null;
    return publicUser(this.user);
  }

  createSession() {
    this.assertInitialized();
    if (!this.user) throw new AuthError("Сначала создайте учётную запись владельца.", 409, "setup_required");
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    for (const [key, session] of this.sessions) {
      if (now >= session.expiresAt || now - session.lastSeenAt >= this.idleTtlMs) this.sessions.delete(key);
    }
    if (this.sessions.size >= this.maxSessions) {
      const oldest = [...this.sessions.entries()].sort((left, right) => left[1].lastSeenAt - right[1].lastSeenAt);
      while (this.sessions.size >= this.maxSessions && oldest.length) this.sessions.delete(oldest.shift()[0]);
    }
    this.sessions.set(hashToken(token), {
      userId: this.user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + this.sessionTtlMs,
    });
    return { token, user: publicUser(this.user) };
  }

  getSession(request) {
    this.assertInitialized();
    const token = readCookie(request);
    if (!token) return null;
    const key = hashToken(token);
    const session = this.sessions.get(key);
    if (!session) return null;
    const now = this.now();
    if (now >= session.expiresAt || now - session.lastSeenAt >= this.idleTtlMs || !this.user || session.userId !== this.user.id) {
      this.sessions.delete(key);
      return null;
    }
    session.lastSeenAt = now;
    return publicUser(this.user);
  }

  destroySession(request) {
    const token = readCookie(request);
    if (!token) return;
    this.sessions.delete(hashToken(token));
  }

  cookie(token) {
    const parts = [
      COOKIE_NAME + "=" + token,
      "Path=/",
      "HttpOnly",
      "SameSite=Strict",
      "Max-Age=" + Math.floor(this.sessionTtlMs / 1000),
    ];
    if (this.secureCookies) parts.push("Secure");
    return parts.join("; ");
  }

  clearCookie() {
    const parts = [COOKIE_NAME + "=", "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0"];
    if (this.secureCookies) parts.push("Secure");
    return parts.join("; ");
  }
}
