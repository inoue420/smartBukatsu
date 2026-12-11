const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createYoutubeUpload, oauthReturn, uploadMetadata } = require("./youtubeUpload");

function setup() {
  const settings = { key: crypto.randomBytes(32).toString("base64"), clientId: "test-client",
    clientSecret: "mock", redirectUri: "https://example.test/oauth" };
  const requests = [];
  let eligible = true;
  const googleState = { expired: false, channel: "channel", longUploadsStatus: "eligible" };
  const scopes = ["upload", "readonly"].map(s => "https://www.googleapis.com/auth/youtube." + s).join(" ");
  const http = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/token") && options.body.get("grant_type") === "refresh_token" && googleState.expired) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (url.endsWith("/token") && googleState.tokenResponse) return googleState.tokenResponse;
    if (url.endsWith("/token")) return Response.json({ access_token: "access-test", refresh_token: "refresh-test",
      scope: scopes, expires_in: 3600 });
    if (url.includes("/channels?")) {
      assert.equal(new URL(url).searchParams.get("part"), "snippet,status");
      if (googleState.lookupFailed) throw new Error("offline");
      if (googleState.channelResponse) return googleState.channelResponse;
      return Response.json({ items: [{ id: googleState.channel, snippet: { title: "Team" }, status: {
        longUploadsStatus: googleState.longUploadsStatus,
      } }] });
    }
    if (url.includes("/upload/")) return new Response(null, { headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?id=mock" } });
    if (url.endsWith("/revoke")) return new Response(null);
    if (url.includes("/videos?")) return Response.json({ items: [{ snippet: { channelId: "channel" }, processingDetails: { processingStatus: "succeeded" }, status: { privacyStatus: "private" } }] });
    throw new Error("unexpected request");
  };
  class Failure extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
  const handler = createYoutubeUpload({ access: async () => ({ allowed: eligible }), HttpsError: Failure, settings: () => settings, http });
  const call = (action, fields = {}, uid = "one", teamId = "team") => handler({ auth: { uid }, data: { expectedUid: uid, teamId, action, ...fields } });
  async function connect(fields = {}) {
    const start = await call("authorize", { scheme: "smartbukatsu-dev" });
    const result = await call("connect", { ...start, code: "mock-code", ...fields });
    return { start, ...result };
  }
  return { call, connect, requests, googleState, disable() { eligible = false; } };
}

const sample = { channelId: "channel", title: "試合", description: "", privacy: "unlisted", kids: false,
  accepted: true, size: 123, mime: "video/mp4" };

test("privacy, kids designation, explicit consent and limits are validated before insertion", () => {
  assert.equal(uploadMetadata(sample).status.privacyStatus, "unlisted");
  for (const override of [{ privacy: undefined }, { privacy: "public" }, { kids: null }, { accepted: false },
    { size: 0 }, { size: 1.5 }, { title: " " }, { title: "<bad>" }, { description: "あ".repeat(1667) }]) {
    assert.equal(uploadMetadata({ ...sample, ...override }), null);
  }
  assert.equal(uploadMetadata({ ...sample, privacy: "public", publicConfirmed: true, kids: true }).status.selfDeclaredMadeForKids, true);
});

test("code exchange binds PKCE, uid, team and state; device gets no readable refresh token", async () => {
  const f = setup();
  const { start, connection } = await f.connect();
  const params = new URL(start.url).searchParams;
  const verifier = f.requests[0].options.body.get("code_verifier");
  assert.equal(params.get("code_challenge"), crypto.createHash("sha256").update(verifier).digest("base64url"));
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("prompt"), "consent select_account");
  assert.ok(!connection.includes("refresh-test"));
  for (const args of [["two", "team"], ["one", "foreign"]]) {
    await assert.rejects(f.call("connect", { ...start, code: "x" }, ...args), { code: "failed-precondition" });
  }
  await assert.rejects(f.call("connect", { ...start, state: "wrong", code: "x" }), { code: "failed-precondition" });
  assert.equal(f.requests.length, 2);
});

const youtubeError = (status, ...reasons) => Response.json({
  error: { errors: reasons.map(reason => ({ reason })) },
}, { status });

test("only the connect channel lookup distinguishes signup-required 401 from a missing channel", async () => {
  const f = setup();
  const { connection } = await f.connect();
  f.googleState.channelResponse = youtubeError(401, "unauthorized", "youtubeSignupRequired");
  await assert.rejects(f.connect(), {
    code: "failed-precondition", details: { reason: "youtube-signup-required" },
  });
  f.googleState.channelResponse = youtubeError(401, "youtubeSignupRequired");
  await assert.rejects(f.call("channel", { connection }), {
    code: "failed-precondition", details: { reconnect: true },
  });
  f.googleState.channelResponse = Response.json({ items: [] });
  await assert.rejects(f.connect(), {
    code: "failed-precondition", details: { reason: "youtube-channel-not-found" },
    message: "このアカウントでは投稿先チャンネルを確認できませんでした。",
  });
});

test("multiple channels and malformed channel responses do not imply that a channel needs to be created", async () => {
  const f = setup();
  f.googleState.channelResponse = Response.json({ items: [{ id: "one" }, { id: "two" }] });
  await assert.rejects(f.connect(), {
    code: "failed-precondition", details: undefined, message: "投稿するYouTubeチャンネルを1件選択してください。",
  });
  for (const response of [
    new Response("not JSON"), Response.json(null), Response.json({}),
    Response.json({ items: {} }), Response.json({ items: [{ id: "channel" }] }),
  ]) {
    f.googleState.channelResponse = response;
    await assert.rejects(f.connect(), { code: "unavailable", details: undefined });
  }
});

test("ordinary authorization, permission, token, and network failures keep their error paths", async () => {
  const f = setup();
  f.googleState.channelResponse = youtubeError(401, "authorizationRequired");
  await assert.rejects(f.connect(), { code: "failed-precondition", details: { reconnect: true } });
  f.googleState.channelResponse = youtubeError(403, "insufficientPermissions");
  await assert.rejects(f.connect(), { code: "failed-precondition", details: undefined });
  f.googleState.channelResponse = youtubeError(403, "unsupportedSupervisedAccount");
  await assert.rejects(f.connect(), { code: "failed-precondition", details: undefined });
  f.googleState.lookupFailed = true;
  await assert.rejects(f.connect(), { code: "unavailable", details: undefined });
  f.googleState.tokenResponse = Response.json({ error: "invalid_grant" }, { status: 400 });
  await assert.rejects(f.connect(), { code: "failed-precondition", details: { reconnect: true } });
  f.googleState.tokenResponse = Response.json({ refresh_token: "refresh-test", scope: "https://www.googleapis.com/auth/youtube.readonly" });
  await assert.rejects(f.connect(), { code: "failed-precondition", details: undefined, message: /両方の権限/ });
});

test("resuming a post directs relinking to the original channel even when the chosen account has no channel", async () => {
  const f = setup();
  const required = { requiredChannelId: "channel" };
  const message = "再開する動画を投稿した元のチャンネルを選んでください。";
  assert.equal((await f.connect(required)).channelId, "channel");
  f.googleState.channel = "another-channel";
  await assert.rejects(f.connect(required), { code: "failed-precondition", message });
  f.googleState.channelResponse = Response.json({ items: [] });
  await assert.rejects(f.connect(required), { code: "failed-precondition", message });
  f.googleState.channelResponse = youtubeError(401, "youtubeSignupRequired");
  await assert.rejects(f.connect(required), { code: "failed-precondition", message });
});

test("start only sends metadata; resume refreshes credentials, and status reports actual privacy", async () => {
  const f = setup();
  const { connection } = await f.connect();
  await assert.rejects(f.call("start", { ...sample, connection, channelId: "foreign" }), { code: "invalid-argument" });
  const { session } = await f.call("start", { ...sample, size: 8 * 1024 ** 3, connection });
  const start = f.requests.find(req => req.url.includes("/upload/"));
  assert.equal(start.options.headers["X-Upload-Content-Length"], "8589934592");
  assert.deepEqual(JSON.parse(start.options.body).status, { privacyStatus: "unlisted", selfDeclaredMadeForKids: false });
  const permit = await f.call("resume", { session, connection });
  assert.equal(permit.accessToken, "access-test");
  assert.match(permit.location, /^https:\/\/www\.googleapis\.com\//);
  assert.deepEqual(await f.call("status", { connection, videoId: "abcdefghijk" }), { phase: "succeeded", privacy: "private" });
  f.disable();
  await assert.rejects(f.call("resume", { session, connection }), { code: "permission-denied" });
  await assert.rejects(f.call("disconnect", { connection }, "two"), { code: "failed-precondition" });
  assert.deepEqual(await f.call("disconnect", { connection }), { revoked: true });
});

test("channel eligibility is refreshed for the original linked channel", async () => {
  const f = setup();
  const { connection, longUploadsStatus } = await f.connect();
  assert.equal(longUploadsStatus, "eligible");
  f.googleState.longUploadsStatus = "allowed";
  assert.equal((await f.call("channel", { connection })).longUploadsStatus, "allowed");
  f.googleState.longUploadsStatus = undefined;
  assert.equal((await f.call("channel", { connection })).longUploadsStatus, "longUploadsUnspecified");
  f.googleState.channel = "other-channel";
  await assert.rejects(f.call("channel", { connection }), { code: "failed-precondition" });
});

test("expired consent can resume the same session only for its original channel after reauthorization", async () => {
  const f = setup();
  const first = await f.connect();
  const { session } = await f.call("start", { ...sample, connection: first.connection });
  f.googleState.expired = true;
  await assert.rejects(f.call("resume", { session, connection: first.connection }),
    error => error.code === "failed-precondition" && error.details?.reconnect === true);
  f.googleState.expired = false;
  f.googleState.channel = "other-channel";
  const other = await f.connect();
  await assert.rejects(f.call("resume", { session, connection: other.connection }), { code: "failed-precondition" });
  f.googleState.channel = "channel";
  const renewed = await f.connect();
  assert.ok((await f.call("resume", { session, connection: renewed.connection })).location);
  assert.equal(f.requests.filter(req => req.url.includes("/upload/")).length, 1);
});

test("callback restricts return schemes and rejects ambiguous, malformed requests", () => {
  const state = "p." + "a".repeat(43);
  const res = { set() {}, redirect(status, url) { return { status, url }; }, status(status) { return { send: () => status }; } };
  const result = oauthReturn({ method: "GET", query: { state, code: "a&b", redirect: "untrusted" } }, res);
  assert.equal(new URL(result.url).protocol, "smartbukatsu:");
  assert.equal(new URL(result.url).searchParams.get("code"), "a&b");
  assert.equal(oauthReturn({ method: "GET", query: { state: [state], code: "x" } }, res), 400);
});
