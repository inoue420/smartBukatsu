const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { load } = require("../../scripts/calendarWeekStartTestHarness.cjs");

const returnUri = "smartbukatsu-dev://apple-auth";
const authorizationUrl = "https://appleid.apple.com/auth/authorize?synthetic";
const digest = value => createHash("sha256").update(value).digest("hex");

function setup(browser) {
  const calls = [], user = { uid: "current" }, auth = { currentUser: user };
  let count = 0;
  const { requestAndroidAppleCredential } = load("src/services/androidAppleSignIn.js", {
    "expo-crypto": { CryptoDigestAlgorithm: { SHA256: "SHA256" }, getRandomBytesAsync: async size => Buffer.alloc(size, ++count),
      digestStringAsync: async (_algorithm, value) => digest(value) },
    "expo-web-browser": { openAuthSessionAsync: async (url, uri) => { calls.push(["browser", url, uri]); return browser(auth); } },
    "firebase/functions": { httpsCallable: (_functions, name) => async args => {
      calls.push([name, args]);
      return { data: name === "beginAndroidAppleSignIn" ? { state: "synthetic-state", authorizationUrl }
        : { identityToken: "synthetic-token", code: "synthetic-code", suggestedName: "Test User" } };
    } },
    "../firebase": { auth, cloudFunctions: {} },
  });
  return { invoke: () => requestAndroidAppleCredential(returnUri, user), calls };
}

test("the app opens only the Apple browser and exchanges the verifier over the callable", async () => {
  const a = setup(() => ({ type: "success", url: returnUri }));
  const proof = await a.invoke();
  const [[startName, start], browser, [finishName, finish]] = a.calls;
  assert.equal(startName, "beginAndroidAppleSignIn");
  assert.equal(start.returnUri, returnUri);
  assert.equal(start.nonceHash, digest(proof.rawNonce));
  assert.equal(start.verifierHash, digest(finish.verifier));
  assert.notEqual(proof.rawNonce, finish.verifier);
  assert.deepEqual(browser, ["browser", authorizationUrl, returnUri]);
  assert.equal(finishName, "finishAndroidAppleSignIn");
  assert.equal(finish.state, "synthetic-state");
  assert.equal(proof.code, "synthetic-code");
});

test("cancel, a forged redirect and account switch never redeem the browser result", async () => {
  for (const result of [{ type: "dismiss" }, { type: "success", url: `${returnUri}?result=cancelled` }]) {
    const a = setup(() => result);
    assert.equal(await a.invoke(), null);
    assert.equal(a.calls.length, 2);
  }
  const wrong = setup(() => ({ type: "success", url: `${returnUri}-other` }));
  await assert.rejects(wrong.invoke(), /social-auth\/invalid-response/);
  assert.equal(wrong.calls.length, 2);
  const switched = setup(auth => { auth.currentUser = { uid: "other" }; return { type: "success", url: returnUri }; });
  await assert.rejects(switched.invoke(), { code: "auth/user-mismatch" });
  assert.equal(switched.calls.length, 2);
});
