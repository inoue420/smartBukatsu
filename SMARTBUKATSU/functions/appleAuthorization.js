const { createHash, createPrivateKey, createPublicKey, sign, verify } = require("node:crypto");

const APPLE = "https://appleid.apple.com";
const IOS_APPLE_CLIENT_IDS = ["com.sharprise.smartbukatsu", "com.sharprise.smartbukatsu.dev"];
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function selectIosAppleRevocationSettings(settings, clientId) {
  // Older app builds did not send a bundle identifier.
  if (clientId === undefined) return settings;
  if (!IOS_APPLE_CLIENT_IDS.includes(clientId)) throw new Error("apple-configuration-invalid");
  const override = settings.iosClients?.[clientId];
  if (override && typeof override === "object" && !Array.isArray(override)) {
    return { ...settings, ...override, clientId };
  }
  if (override === undefined && settings.clientId === clientId) return settings;
  throw new Error("apple-configuration-invalid");
}

function appleClientSecret({ teamId, clientId, keyId, privateKey }, now) {
  if (![teamId, clientId, keyId, privateKey].every(value => typeof value === "string" && value)) {
    throw new Error("apple-configuration-invalid");
  }
  const header = encode({ alg: "ES256", kid: keyId });
  const claims = encode({ iss: teamId, sub: clientId, aud: APPLE, iat: now, exp: now + 300 });
  const message = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(message), {
    key: createPrivateKey(privateKey), dsaEncoding: "ieee-p1363",
  });
  return `${message}.${signature.toString("base64url")}`;
}

async function appleRequest(fetch, path, form) {
  const options = { redirect: "error", signal: AbortSignal.timeout(10000) };
  if (form) {
    options.method = "POST";
    options.body = new URLSearchParams(form);
  }
  const response = await fetch(`${APPLE}/auth/${path}`, options);
  if (!response.ok) throw new Error("apple-request-failed");
  return response;
}

async function verifyAppleIdentity(token, { clientId, providerUid, nonce, code }, fetch = globalThis.fetch, now = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string") throw new Error("apple-identity-invalid");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("apple-identity-invalid");
  const [header, payload, signature] = parts;
  const decode = value => JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  const { alg, kid } = decode(header);
  if (alg !== "RS256" || typeof kid !== "string") throw new Error("apple-identity-invalid");
  const { keys } = await (await appleRequest(fetch, "keys")).json();
  const key = keys?.find(candidate => candidate.kid === kid && candidate.kty === "RSA" && candidate.alg === alg);
  if (!key || !verify("RSA-SHA256", Buffer.from(`${header}.${payload}`),
    createPublicKey({ key, format: "jwk" }), Buffer.from(signature, "base64url"))) {
    throw new Error("apple-identity-invalid");
  }
  const claims = decode(payload);
  if (claims.iss !== APPLE || claims.aud !== clientId || typeof claims.sub !== "string" || !claims.sub ||
      (providerUid && claims.sub !== providerUid) || (nonce && claims.nonce !== nonce) ||
      !Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now + 60) {
    throw new Error("apple-identity-invalid");
  }
  if (code) {
    const codeHash = createHash("sha256").update(code).digest().subarray(0, 16).toString("base64url");
    if (claims.c_hash !== codeHash) throw new Error("apple-identity-invalid");
  }
}

async function revokeAppleAuthorization({ code, providerUid, settings }, fetch = globalThis.fetch, now = Math.floor(Date.now() / 1000)) {
  const client = { client_id: settings.clientId, client_secret: appleClientSecret(settings, now) };
  // Apple consumes the single-use authorization code. Never persist the resulting tokens.
  const tokens = await (await appleRequest(fetch, "token", {
    ...client, code, grant_type: "authorization_code",
    ...(settings.redirectUri ? { redirect_uri: settings.redirectUri } : {}),
  })).json();
  if (!providerUid) throw new Error("apple-identity-invalid");
  await verifyAppleIdentity(tokens.id_token, { clientId: client.client_id, providerUid }, fetch, now);
  if (typeof tokens.refresh_token !== "string" || !tokens.refresh_token) throw new Error("apple-token-missing");
  await appleRequest(fetch, "revoke", { ...client, token: tokens.refresh_token, token_type_hint: "refresh_token" });
}

module.exports = { verifyAppleIdentity, revokeAppleAuthorization, selectIosAppleRevocationSettings };
