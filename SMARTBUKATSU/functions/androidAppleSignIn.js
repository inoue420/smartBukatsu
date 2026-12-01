const { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { verifyAppleIdentity } = require("./appleAuthorization");

const COLLECTION = "androidAppleSignInHandoffs";
const STATE_AGE_MS = 10 * 60 * 1000;
const HANDOFF_AGE_MS = 4 * 60 * 1000;
const RETURN_URIS = new Set(["smartbukatsu://apple-auth", "smartbukatsu-dev://apple-auth"]);
const digest = value => createHash("sha256").update(value).digest("hex");
const isDigest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function parseAndroidAppleSettings(value) {
  try {
    const { clientId, redirectUri, handoffKey } = JSON.parse(value);
    const redirect = new URL(redirectUri);
    if (redirect.protocol === "https:" && /^[\w.-]+\.[a-z]+$/.test(redirect.hostname) && !redirect.port &&
        !redirect.username && !redirect.password && !redirect.search && !redirect.hash &&
        typeof clientId === "string" && /^[A-Za-z0-9.-]+$/.test(clientId) && isDigest(handoffKey)) {
      return { clientId, redirectUri, key: Buffer.from(handoffKey, "hex") };
    }
  } catch {
    // Never include config values or parser output in a callable error.
  }
  throw new Error("android-apple-configuration-invalid");
}

function seal(value, key, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

function unseal(value, key, context) {
  const sealed = Buffer.from(value, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12))
    .setAAD(Buffer.from(context)).setAuthTag(sealed.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8"));
}

function readState(value, config, now) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{60,1024}$/.test(value)) return null;
  if (Buffer.from(value, "base64url").toString("base64url") !== value) return null;
  try {
    const state = unseal(value, config.key, "android-apple-state");
    return state.expiresAt > now && state.clientId === config.clientId && state.redirectUri === config.redirectUri &&
      RETURN_URIS.has(state.returnUri) ? state : null;
  } catch {
    return null;
  }
}

function suggestedName(user) {
  if (typeof user !== "string" || user.length > 2048) return "";
  try {
    const { name } = JSON.parse(user);
    return [name?.lastName, name?.firstName].filter(part => typeof part === "string")
      .map(part => part.trim().slice(0, 80)).filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

function returnPage(response, uri) {
  response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" });
  if (!uri) return response.status(400).type("text").send("認証を完了できませんでした。アプリに戻ってもう一度お試しください。");
  // Chrome requires a user gesture to open the app from a browser redirect.
  return response.status(200).type("html").send(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SMARTBUKATSU</title><body><h1>SMARTBUKATSU</h1><p><a href="${uri}">アプリに戻る</a></p></body></html>`);
}

function createAndroidAppleSignIn({ firestore, HttpsError, settings, now = Date.now, verifyIdentity = verifyAppleIdentity }) {
  const refFor = state => firestore.collection(COLLECTION).doc(digest(state));

  const begin = request => {
    const { nonceHash, verifierHash, returnUri } = request.data || {};
    if (!isDigest(nonceHash) || !isDigest(verifierHash) || nonceHash === verifierHash || !RETURN_URIS.has(returnUri)) {
      throw new HttpsError("invalid-argument", "認証リクエストが無効です。");
    }
    const config = settings();
    const state = seal({ nonceHash, verifierHash, uid: request.auth?.uid ?? null, clientId: config.clientId,
      redirectUri: config.redirectUri, returnUri, expiresAt: now() + STATE_AGE_MS }, config.key, "android-apple-state");
    const query = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri, state,
      response_type: "code id_token", response_mode: "form_post", scope: "name email", nonce: nonceHash });
    return { state, authorizationUrl: `https://appleid.apple.com/auth/authorize?${query}` };
  };

  const callback = async (request, response) => {
    if (request.method !== "POST" || !request.is("application/x-www-form-urlencoded") || request.rawBody?.length > 16384) {
      return returnPage(response);
    }
    try {
      const config = settings();
      const { state: sealedState, code, id_token: identityToken, error, user } = request.body || {};
      const state = readState(sealedState, config, now());
      if (!state) return returnPage(response);
      if (error === "user_cancelled_authorize") return returnPage(response, `${state.returnUri}?result=cancelled`);
      if (error || typeof code !== "string" || !/^[\x21-\x7e]{1,2048}$/.test(code) ||
          typeof identityToken !== "string" || identityToken.length > 8192) return returnPage(response);
      await verifyIdentity(identityToken, { clientId: config.clientId, nonce: state.nonceHash, code });
      const ref = refFor(sealedState);
      await firestore.runTransaction(async transaction => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists || state.expiresAt <= now()) return;
        transaction.create(ref, {
          expiresAt: new Date(state.expiresAt),
          grantExpiresAt: Math.min(now() + HANDOFF_AGE_MS, state.expiresAt),
          encryptedGrant: seal({ identityToken, code, suggestedName: suggestedName(user) }, config.key, `android-apple-grant:${ref.id}`),
        });
      });
      return returnPage(response, state.returnUri);
    } catch {
      return returnPage(response);
    }
  };

  const finish = async request => {
    const { state: sealedState, verifier } = request.data || {};
    const config = settings();
    const state = readState(sealedState, config, now());
    if (!state || state.uid !== (request.auth?.uid ?? null) || !isDigest(verifier) ||
        !timingSafeEqual(Buffer.from(state.verifierHash, "hex"), Buffer.from(digest(verifier), "hex"))) {
      throw new HttpsError("permission-denied", "認証リクエストが無効です。");
    }
    const ref = refFor(sealedState);
    const result = await firestore.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const grant = snapshot.data();
      if (!grant?.encryptedGrant || grant.grantExpiresAt <= now() || state.expiresAt <= now()) return null;
      const credentials = unseal(grant.encryptedGrant, config.key, `android-apple-grant:${ref.id}`);
      // Keep just the expiry until TTL removes it, so a duplicate POST cannot recreate the grant.
      transaction.set(ref, { expiresAt: grant.expiresAt });
      return credentials;
    });
    if (!result) throw new HttpsError("failed-precondition", "認証の有効期限が切れたか、既に完了しています。");
    return result;
  };

  return { begin, callback, finish };
}

module.exports = { createAndroidAppleSignIn, parseAndroidAppleSettings };
