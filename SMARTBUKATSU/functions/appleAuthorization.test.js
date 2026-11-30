const { createHash, generateKeyPairSync, sign, verify } = require("node:crypto");
const test = require("node:test");
const assert = require("node:assert/strict");
const { revokeAppleAuthorization, verifyAppleIdentity } = require("./appleAuthorization");

const apple = generateKeyPairSync("rsa", { modulusLength: 2048 });
const team = generateKeyPairSync("ec", { namedCurve: "P-256" });
const now = 1000;
const settings = { teamId: "team", clientId: "bundle", keyId: "team-key", privateKey: team.privateKey.export({ format: "pem", type: "pkcs8" }) };
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = value => JSON.parse(Buffer.from(value, "base64url").toString("utf8"));

function appleServer(claims = {}, failure) {
  const requests = [];
  const signed = `${encode({ alg: "RS256", kid: "apple-key" })}.${encode({ iss: "https://appleid.apple.com", aud: "bundle", sub: "provider-user", iat: now, exp: now + 300, ...claims })}`;
  const idToken = `${signed}.${sign("RSA-SHA256", Buffer.from(signed), apple.privateKey).toString("base64url")}`;
  const fetch = async (url, options) => {
    const action = url.split("/").at(-1);
    requests.push(action);
    if (action === failure) return { ok: false };
    if (action === "keys") return { ok: true, json: async () => ({ keys: [{ ...apple.publicKey.export({ format: "jwk" }), kid: "apple-key", alg: "RS256" }] }) };
    const form = Object.fromEntries(options.body);
    assert.equal(form.client_id, "bundle");
    const [header, secret, signature] = form.client_secret.split(".");
    assert.equal(decode(header).alg, "ES256");
    assert.equal(decode(secret).sub, "bundle");
    assert.equal(verify("sha256", Buffer.from(`${header}.${secret}`), { key: team.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")), true);
    if (action === "token") {
      assert.equal(form.code, "synthetic-code");
      assert.equal(form.redirect_uri, claims.redirectExpected);
      return { ok: true, json: async () => ({ id_token: idToken, refresh_token: "synthetic-refresh" }) };
    }
    assert.equal(form.token, "synthetic-refresh");
    assert.equal(form.token_type_hint, "refresh_token");
    return { ok: true };
  };
  return { fetch, requests, idToken };
}

const request = { code: "synthetic-code", providerUid: "provider-user", settings };

test("exchanges code and revokes only after confirming the signed Apple subject and client", async () => {
  const a = appleServer();
  await revokeAppleAuthorization(request, a.fetch, now);
  assert.deepEqual(a.requests, ["token", "keys", "revoke"]);
  for (const claims of [{ sub: "another-user" }, { aud: "wrong-bundle" }, { exp: now }]) {
    const mismatch = appleServer(claims);
    await assert.rejects(revokeAppleAuthorization(request, mismatch.fetch, now), /apple-identity-invalid/);
    assert.deepEqual(mismatch.requests, ["token", "keys"]);
  }
});

test("used codes and unavailable Apple revocation propagate failure", async () => {
  for (const step of ["token", "revoke"]) {
    const a = appleServer({}, step);
    await assert.rejects(revokeAppleAuthorization(request, a.fetch, now), /apple-request-failed/);
    assert.equal(a.requests.at(-1), step);
  }
});

test("browser tokens bind both nonce and authorization code, and Android revocation uses the registered redirect", async () => {
  const codeHash = createHash("sha256").update(request.code).digest().subarray(0, 16).toString("base64url");
  const browser = appleServer({ nonce: "expected-nonce", c_hash: codeHash });
  const criteria = { clientId: "bundle", nonce: "expected-nonce", code: request.code };
  await verifyAppleIdentity(browser.idToken, criteria, browser.fetch, now);
  await assert.rejects(verifyAppleIdentity(browser.idToken, { ...criteria, nonce: "wrong-nonce" }, browser.fetch, now), /apple-identity-invalid/);
  await assert.rejects(verifyAppleIdentity(browser.idToken, { ...criteria, code: "wrong-code" }, browser.fetch, now), /apple-identity-invalid/);
  const redirectUri = "https://auth.example.invalid/apple-return";
  const a = appleServer({ redirectExpected: redirectUri });
  await revokeAppleAuthorization({ ...request, settings: { ...settings, redirectUri } }, a.fetch, now);
  assert.deepEqual(a.requests, ["token", "keys", "revoke"]);
});
