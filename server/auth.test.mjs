import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthService } from "./auth.mjs";

const strongPassword = "test password test password";

async function withAuth(run, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-auth-"));
  const service = new AuthService({ file: path.join(directory, "nexus-auth.json"), legacyFile: null, ...options });
  try {
    const initialized = await service.initialize();
    await run(service, directory, initialized.bootstrapToken);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function requestWithCookie(token) {
  return { headers: { cookie: "nexus_session=" + token } };
}

test("creates one owner account with a salted password hash and restrictive file permissions", async () => {
  await withAuth(async (auth, directory, bootstrapToken) => {
    assert.deepEqual(auth.getStatus(), { setupRequired: true, authenticated: false, user: null });
    assert.equal(typeof bootstrapToken, "string");
    assert.equal(bootstrapToken.length, 43);
    assert.equal(Object.hasOwn(auth.getStatus(), "bootstrapToken"), false);
    await assert.rejects(
      auth.setupOwner("owner", strongPassword, "invalid-bootstrap-token"),
      (error) => error.code === "invalid_setup_token" && error.statusCode === 403,
    );
    await assert.rejects(
      auth.setupOwner("owner", "short", bootstrapToken),
      (error) => error.code === "weak_password" && error.statusCode === 422,
    );

    const user = await auth.setupOwner("Owner_1", strongPassword, bootstrapToken);
    assert.equal(user.username, "owner_1");
    assert.equal(user.role, "owner");
    assert.equal(auth.getStatus().setupRequired, false);
    assert.equal(await auth.verifyCredentials("OWNER_1", strongPassword) !== null, true);
    assert.equal(await auth.verifyCredentials("owner_1", "incorrect-password-value"), null);
    await assert.rejects(
      auth.setupOwner("second", strongPassword, bootstrapToken),
      (error) => error.code === "setup_already_completed" && error.statusCode === 409,
    );

    const stored = JSON.parse(await readFile(path.join(directory, "nexus-auth.json"), "utf8"));
    assert.equal(stored.user.username, "owner_1");
    assert.equal(stored.user.passwordHash.length, 128);
    assert.notEqual(stored.user.passwordHash, strongPassword);
    assert.equal((await stat(path.join(directory, "nexus-auth.json"))).mode & 0o777, 0o600);
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
  });
});

test("sessions use opaque HttpOnly SameSite cookies and can be revoked", async () => {
  await withAuth(async (auth, _directory, bootstrapToken) => {
    await auth.setupOwner("owner", strongPassword, bootstrapToken);
    const session = auth.createSession();
    const request = requestWithCookie(session.token);

    assert.equal(auth.getSession(request).id, session.user.id);
    assert.match(auth.cookie(session.token), /HttpOnly/u);
    assert.match(auth.cookie(session.token), /SameSite=Strict/u);
    assert.match(auth.cookie(session.token), /Path=\//u);
    assert.doesNotMatch(auth.cookie(session.token), /Domain=/u);

    auth.destroySession(request);
    assert.equal(auth.getSession(request), null);
    assert.match(auth.clearCookie(), /Max-Age=0/u);
  });
});

test("sessions expire after inactivity and at the absolute lifetime", async () => {
  let now = 1_000_000;
  await withAuth(async (auth, _directory, bootstrapToken) => {
    await auth.setupOwner("owner", strongPassword, bootstrapToken);
    const session = auth.createSession();
    const request = requestWithCookie(session.token);

    now += 400;
    assert.ok(auth.getSession(request));
    now += 400;
    assert.ok(auth.getSession(request));
    now += 501;
    assert.equal(auth.getSession(request), null);

  }, { now: () => now, sessionTtlMs: 1000, idleTtlMs: 500 });

  await withAuth(async (auth, _directory, bootstrapToken) => {
    await auth.setupOwner("owner", strongPassword, bootstrapToken);
    const absolute = auth.createSession();
    now += 999;
    assert.ok(auth.getSession(requestWithCookie(absolute.token)));
    now += 2;
    assert.equal(auth.getSession(requestWithCookie(absolute.token)), null);
  }, { now: () => now, sessionTtlMs: 1000, idleTtlMs: 2000 });
});

test("rejects duplicate cookies and malformed persisted credentials", async () => {
  await withAuth(async (auth, _directory, bootstrapToken) => {
    await auth.setupOwner("owner", strongPassword, bootstrapToken);
    const session = auth.createSession();
    const duplicate = {
      headers: { cookie: "nexus_session=" + session.token + "; nexus_session=" + session.token },
    };
    assert.equal(auth.getSession(duplicate), null);
  });

  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-auth-corrupt-"));
  try {
    await writeFile(path.join(directory, "nexus-auth.json"), JSON.stringify({ schemaVersion: 1, user: { username: "owner" } }));
    const auth = new AuthService({ file: path.join(directory, "nexus-auth.json"), legacyFile: null });
    await assert.rejects(auth.initialize(), /Не удалось прочитать защищённую учётную запись/iu);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("bounds concurrent sessions and evicts the least recently used token", async () => {
  await withAuth(async (auth, _directory, bootstrapToken) => {
    await auth.setupOwner("owner", strongPassword, bootstrapToken);
    const first = auth.createSession();
    const second = auth.createSession();
    const third = auth.createSession();

    assert.equal(auth.getSession(requestWithCookie(first.token)), null);
    assert.ok(auth.getSession(requestWithCookie(second.token)));
    assert.ok(auth.getSession(requestWithCookie(third.token)));
  }, { maxSessions: 2 });
});

test("migrates a legacy owner file into the new user data directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "nexus-auth-migrate-"));
  try {
    const legacyDirectory = path.join(root, "legacy-data");
    const newDirectory = path.join(root, "new-data");
    const legacyFile = path.join(legacyDirectory, "nexus-auth.json");
    const newFile = path.join(newDirectory, "nexus-auth.json");

    const legacyAuth = new AuthService({ file: legacyFile, legacyFile: null });
    const initial = await legacyAuth.initialize();
    await legacyAuth.setupOwner("owner", strongPassword, initial.bootstrapToken);
    if (process.platform !== "win32") await chmod(legacyFile, 0o644);

    const migratedAuth = new AuthService({ file: newFile, legacyFile });
    const status = await migratedAuth.initialize();
    assert.equal(status.setupRequired, false);
    assert.equal(await migratedAuth.verifyCredentials("owner", strongPassword) !== null, true);
    assert.equal((await readFile(legacyFile, "utf8")).length > 0, true);
    assert.equal((await stat(newFile)).isFile(), true);
    if (process.platform !== "win32") {
      assert.equal((await stat(newFile)).mode & 0o777, 0o600);
      assert.equal((await stat(newDirectory)).mode & 0o777, 0o700);
      assert.equal((await stat(legacyFile)).mode & 0o777, 0o600);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
