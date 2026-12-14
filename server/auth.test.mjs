import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuthService } from "./auth.mjs";

const strongPassword = "A-very-long-unique-passphrase-2026";

async function withAuth(run, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-auth-"));
  const service = new AuthService({ file: path.join(directory, "nexus-auth.json"), ...options });
  try {
    await service.initialize();
    await run(service, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function requestWithCookie(token) {
  return { headers: { cookie: "nexus_session=" + token } };
}

test("creates one owner account with a salted password hash and restrictive file permissions", async () => {
  await withAuth(async (auth, directory) => {
    assert.deepEqual(auth.getStatus(), { setupRequired: true, authenticated: false, user: null });
    await assert.rejects(
      auth.setupOwner("owner", "short"),
      (error) => error.code === "weak_password" && error.statusCode === 422,
    );

    const user = await auth.setupOwner("Owner_1", strongPassword);
    assert.equal(user.username, "owner_1");
    assert.equal(user.role, "owner");
    assert.equal(auth.getStatus().setupRequired, false);
    assert.equal(await auth.verifyCredentials("OWNER_1", strongPassword) !== null, true);
    assert.equal(await auth.verifyCredentials("owner_1", "incorrect-password-value"), null);
    await assert.rejects(
      auth.setupOwner("second", strongPassword),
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
  await withAuth(async (auth) => {
    await auth.setupOwner("owner", strongPassword);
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
  await withAuth(async (auth) => {
    await auth.setupOwner("owner", strongPassword);
    const session = auth.createSession();
    const request = requestWithCookie(session.token);

    now += 400;
    assert.ok(auth.getSession(request));
    now += 400;
    assert.ok(auth.getSession(request));
    now += 501;
    assert.equal(auth.getSession(request), null);

  }, { now: () => now, sessionTtlMs: 1000, idleTtlMs: 500 });

  await withAuth(async (auth) => {
    await auth.setupOwner("owner", strongPassword);
    const absolute = auth.createSession();
    now += 999;
    assert.ok(auth.getSession(requestWithCookie(absolute.token)));
    now += 2;
    assert.equal(auth.getSession(requestWithCookie(absolute.token)), null);
  }, { now: () => now, sessionTtlMs: 1000, idleTtlMs: 2000 });
});

test("rejects duplicate cookies and malformed persisted credentials", async () => {
  await withAuth(async (auth, directory) => {
    await auth.setupOwner("owner", strongPassword);
    const session = auth.createSession();
    const duplicate = {
      headers: { cookie: "nexus_session=" + session.token + "; nexus_session=" + session.token },
    };
    assert.equal(auth.getSession(duplicate), null);
  });

  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-auth-corrupt-"));
  try {
    await writeFile(path.join(directory, "nexus-auth.json"), JSON.stringify({ schemaVersion: 1, user: { username: "owner" } }));
    const auth = new AuthService({ file: path.join(directory, "nexus-auth.json") });
    await assert.rejects(auth.initialize(), /не удалось прочитать защищённую учётную запись/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
