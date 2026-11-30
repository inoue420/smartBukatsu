const { createHash, randomBytes } = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAndroidAppleSignIn, parseAndroidAppleSettings } = require("./androidAppleSignIn");

const config = { clientId: "test.services", redirectUri: "https://auth.example.invalid/apple-return",
  handoffKey: randomBytes(32).toString("hex") };
const verifier = "a".repeat(64);
const nonceHash = "b".repeat(64);
const verifierHash = createHash("sha256").update(verifier).digest("hex");
const auth = { uid: "original-firebase-user" };
const code = "synthetic-code";
const identityToken = "synthetic-identity-token";

function fixture() {
  const records = new Map(), verified = [];
  let clock = 1000000;
  let queue = Promise.resolve();
  const firestore = {
    collection(name) { assert.equal(name, "androidAppleSignInHandoffs"); return { doc: id => ({ id }) }; },
    runTransaction(operation) {
      const result = queue.then(() => operation({
        get: async ref => ({ exists: records.has(ref.id), data: () => records.get(ref.id) }),
        create(ref, value) { assert.ok(!records.has(ref.id)); records.set(ref.id, value); },
        set(ref, value) { records.set(ref.id, value); },
      }));
      queue = result.catch(() => {});
      return result;
    },
  };
  class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const api = createAndroidAppleSignIn({ firestore, HttpsError, settings: () => parseAndroidAppleSettings(JSON.stringify(config)),
    now: () => clock, async verifyIdentity(token, criteria) {
      if (token !== identityToken || criteria.nonce !== nonceHash || criteria.code !== code) throw new Error("invalid");
      verified.push(criteria);
    } });
  const start = (caller = auth, returnUri = "smartbukatsu-dev://apple-auth") => api.begin({ auth: caller, data: { nonceHash, verifierHash, returnUri } });
  const callback = async (state, values = {}, method = "POST") => {
    const output = {};
    const response = { set: fields => { output.headers = fields; return response; }, status: status => { output.status = status; return response; },
      type: type => { output.type = type; return response; }, send: body => { output.body = body; return response; } };
    await api.callback({ method, is: () => true, body: { state, code, id_token: identityToken, ...values } }, response);
    return output;
  };
  const finish = (state, overrides = {}) => api.finish({ auth, data: { state, verifier }, ...overrides });
  return { start, callback, finish, records, verified, advance: ms => { clock += ms; } };
}

test("the browser link carries no credential and the claim binds one verifier and Firebase UID", async () => {
  const f = fixture();
  const { state, authorizationUrl } = f.start();
  const url = new URL(authorizationUrl);
  assert.equal(url.origin, "https://appleid.apple.com");
  assert.equal(url.searchParams.get("response_mode"), "form_post");
  assert.equal(url.searchParams.get("nonce"), nonceHash);
  assert.equal(url.searchParams.get("state"), state);
  assert.equal(f.records.size, 0);
  const output = await f.callback(state, { user: JSON.stringify({ name: { firstName: "Test", lastName: "User" } }) });
  assert.equal(output.status, 200);
  assert.match(output.body, /smartbukatsu-dev:\/\/apple-auth/);
  assert.equal(output.headers["Cache-Control"], "no-store");
  for (const value of [state, code, identityToken, verifier]) assert.ok(!output.body.includes(value));
  assert.ok(!JSON.stringify([...f.records.values()]).includes(identityToken));
  await assert.rejects(f.finish(state, { auth: { uid: "different-firebase-user" } }), { code: "permission-denied" });
  await assert.rejects(f.finish(state, { data: { state, verifier: "d".repeat(64) } }), { code: "permission-denied" });
  const attempts = await Promise.allSettled([f.finish(state), f.finish(state)]);
  assert.deepEqual(attempts[0].value, { code, identityToken, suggestedName: "User Test" });
  assert.equal(attempts[1].reason.code, "failed-precondition");
  await f.callback(state);
  assert.deepEqual(Object.keys([...f.records.values()][0]), ["expiresAt"]);
  await assert.rejects(f.finish(state), { code: "failed-precondition" });
});

test("invalid or expired responses cannot create a grant, and cancellation does not persist credentials", async () => {
  const f = fixture(), { state } = f.start(null);
  assert.equal((await f.callback(state, {}, "GET")).status, 400);
  const changed = `${state[0] === "A" ? "B" : "A"}${state.slice(1)}`;
  assert.equal((await f.callback(changed)).status, 400);
  assert.equal((await f.callback(state, { code: "wrong" })).status, 400);
  assert.match((await f.callback(state, { error: "user_cancelled_authorize" })).body, /\?result=cancelled/);
  assert.equal(f.records.size, 0);
  assert.equal((await f.callback(state)).status, 200);
  f.advance(4 * 60 * 1000);
  await assert.rejects(f.finish(state, { auth: null }), { code: "failed-precondition" });
  f.advance(6 * 60 * 1000);
  assert.equal((await f.callback(state)).status, 400);
  await assert.rejects(f.finish(state, { auth: null }), { code: "permission-denied" });
});

test("the configured web callback uses HTTPS and the browser return location is allow-listed", () => {
  for (const invalid of [{ redirectUri: "http://auth.example.invalid/return" }, { redirectUri: "https://127.0.0.1" },
    { handoffKey: "invalid" }]) {
    assert.throws(() => parseAndroidAppleSettings(JSON.stringify({ ...config, ...invalid })), /android-apple-configuration-invalid/);
  }
  assert.throws(() => fixture().start(null, "https://other.example.invalid/return"), { code: "invalid-argument" });
});
