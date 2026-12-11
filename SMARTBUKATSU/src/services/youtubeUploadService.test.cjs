const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { transformSync } = require("@babel/core");
const { transferVideo } = require("./youtubeUploadProtocol");

const code = transformSync(fs.readFileSync(require.resolve("./youtubeUploadService"), "utf8"), {
  babelrc: false, configFile: false, plugins: ["@babel/plugin-transform-modules-commonjs"],
}).code;
const owner = { uid: "self", teamId: "team" };
const grant = { channelId: "channel", connection: "wrapped-test-credential" };

function fixture() {
  const local = new Map(), projects = new Map(), calls = [], chunks = [], writes = [];
  const state = { received: false, failResult: true, failSave: true, allowed: true };
  const storage = {
    async getItem(k) { return local.get(k) || null; },
    async setItem(k, v) {
      if (state.failIntent && k.endsWith(',"intent"]')) throw new Error("local intent write failed");
      if (state.failResult && JSON.parse(v).videoId) { state.failResult = false; throw new Error("local disk"); }
      local.set(k, v);
    },
    async removeItem(k) {
      if (state.failCleanup && k.endsWith(',"job"]')) {
        state.failCleanup = false;
        throw new Error("local cleanup failed");
      }
      local.delete(k);
    },
  };
  const modules = {
    "@react-native-async-storage/async-storage": storage,
    "expo-constants": { expoConfig: { scheme: "smartbukatsu" } },
    "expo-web-browser": { openAuthSessionAsync: async () => state.authResult },
    "react-native": { Platform: { get OS() { return state.os ?? "ios"; } } },
    "../firebase": { auth: { currentUser: { uid: owner.uid } }, db: {}, cloudFunctions: {} },
    "firebase/functions": { httpsCallable: (_functions, name) => async data => {
      calls.push(data.action || name);
      if (name === "getYoutubeUploadAccess") return { data: { allowed: state.allowed } };
      if (data.action === "authorize") {
        return { data: { url: "https://example.test/oauth", state: "oauth-state", flow: "mock-flow" } };
      }
      if (data.action === "connect") {
        state.requiredChannelId = data.requiredChannelId;
        state.onConnect?.();
        await state.waitForConnect;
        return { data: grant };
      }
      if (data.action === "start") {
        await state.waitForStart;
        if (state.failStart) throw new Error("start response lost");
        return { data: { session: "wrapped-test-session" } };
      }
      if (data.action === "resume") return { data: { location: "https://example.test/upload", accessToken: "ephemeral" } };
      throw new Error("unexpected action");
    } },
    "firebase/firestore": {
      doc: (_ref, ...parts) => ({ id: parts.at(-1) || "fixed-id" }), collection: () => ({}), serverTimestamp: () => "now",
      runTransaction: async (_db, work) => {
        if (state.failSave) { state.failSave = false; throw new Error("offline"); }
        return work({ get: async ref => ({ exists: () => projects.has(ref.id), data: () => projects.get(ref.id) }),
          set: (ref, data) => { writes.push(ref.id); projects.set(ref.id, data); } });
      },
    },
    expo: { requireOptionalNativeModule: () => state.native, requireNativeModule: () => ({ FileSystemFile: class {
      exists = true; size = state.fileSize ?? 4; modificationTime = 123;
      open() { return { readBytes(n) { return new Uint8Array(n); }, close() {} }; }
    } }) },
    "expo/fetch": { async fetch(_url, init) {
      const range = init.headers["Content-Range"];
      chunks.push(range);
      if (state.largeProbe && range === `bytes */${state.fileSize}`) {
        return new Response(null, { status: 308, headers: state.largeProbe });
      }
      if (!state.received && range === "bytes */4") return new Response(null, { status: 308 });
      state.received = true;
      return Response.json({ id: "abcdefghijk" }, { status: 201 });
    } },
    "./youtubeUploadProtocol": { transferVideo },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    assert.ok(name in modules, name); return modules[name];
  }, setTimeout, URL });
  return { api: module.exports, state, projects, local, calls, chunks, writes };
}

test("OAuth cancel or a refused callback does not exchange a code or persist a connection", async () => {
  const { api, state, calls, local } = fixture();
  state.authResult = { type: "cancel" };
  assert.equal(await api.connectYoutube(owner, () => {}), null);
  state.authResult = { type: "success", url: "smartbukatsu://youtube-oauth?state=oauth-state&error=denied" };
  await assert.rejects(api.connectYoutube(owner, () => {}), /Google連携が完了しませんでした/);
  assert.deepEqual(calls, ["authorize", "authorize"]);
  assert.equal(local.size, 0);
});

test("a late OAuth response cannot replace a connection after the upload screen has changed", async () => {
  const { api, state, calls, local } = fixture();
  state.authResult = { type: "success", url: "smartbukatsu://youtube-oauth?state=oauth-state&code=mock-code" };
  let release, markStarted;
  state.waitForConnect = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  state.onConnect = markStarted;
  let current = true;
  const connecting = api.connectYoutube(owner, () => {
    if (!current) throw new Error("利用画面が変わりました。");
  }, "channel");
  await started;
  assert.deepEqual(calls, ["authorize", "connect"]);
  assert.equal(state.requiredChannelId, "channel");
  current = false;
  release();
  await assert.rejects(connecting, /利用画面が変わりました/);
  assert.equal(local.size, 0);

  current = true;
  assert.equal(await api.connectYoutube(owner, () => {}, "channel"), grant);
  assert.equal((await api.loadUpload(owner, "connection")).connection, grant.connection);
});

test("relinking to the original channel replaces the connection and preserves the pending upload", async () => {
  const { api, state, calls } = fixture();
  const pending = { projectId: "fixed-id", channelId: grant.channelId, session: "previous-session" };
  await api.storeUpload(owner, "job", pending);
  await api.storeUpload(owner, "connection", { teamId: owner.teamId, connection: "different-channel" });
  state.authResult = { type: "success", url: "smartbukatsu://youtube-oauth?state=oauth-state&code=mock-code" };

  assert.equal(await api.connectYoutube(owner, () => {}, pending.channelId), grant);
  assert.equal(state.requiredChannelId, pending.channelId);
  assert.equal((await api.loadUpload(owner, "connection")).connection, grant.connection);
  assert.deepEqual({ ...await api.loadUploadRegistration(owner) }, pending);
  assert.deepEqual(calls, ["authorize", "connect"]);
});

test("accepts a local video larger than 1 GiB and longer than 120 minutes", () => {
  const f = fixture();
  f.state.fileSize = 8 * 1024 ** 3;
  const duration = 121 * 60 * 1000;
  const source = f.api.inspectVideo({ uri: "file:///video.mp4", duration });
  assert.equal(source.duration, duration);
  assert.equal(source.size, f.state.fileSize);
  assert.throws(() => f.api.inspectVideo({ uri: "file:///video.mp4", duration: 0 }), /長さと容量/);
});

test("Android directs oversized foreground uploads to a supported path and preserves resumable sessions", async () => {
  const f = fixture(), api = f.api;
  f.state.os = "android";
  const asset = { uri: "file:///video.mp4", duration: 121 * 60 * 1000 };
  f.state.fileSize = 0x7fffffff;
  assert.equal(api.inspectVideo(asset).size, f.state.fileSize);
  f.state.fileSize = 3 * 1024 ** 3;
  assert.throws(() => api.inspectVideo(asset), /YouTubeに投稿してから動画URLを登録/);
  f.state.native = {};
  const source = api.inspectVideo(asset);
  assert.equal(source.size, f.state.fileSize);
  const job = await api.startUpload(owner, grant, source, { title: "試合", privacy: "unlisted" }, { title: "試合" });
  f.state.native = null;
  f.state.failResult = false;
  f.state.largeProbe = {};
  const send = () => api.sendUpload(owner, grant, job, new AbortController().signal, () => {}, () => {});
  await assert.rejects(send(), /YouTubeに投稿してから動画URLを登録/);
  assert.equal((await api.loadUpload(owner, "job")).session, job.session);
  assert.deepEqual(f.chunks, [`bytes */${source.size}`]);
  f.state.largeProbe = { range: "bytes=0-2147483647" };
  assert.equal((await send()).videoId, "abcdefghijk");
  assert.match(f.chunks.at(-1), /^bytes 2147483648-/);
});

test("native client persists the session before transfer and recovers a lost local result and failed Firestore save", async () => {
  const f = fixture(), api = f.api;
  const source = api.inspectVideo({ uri: "file:///video.mp4", duration: 900, mimeType: "video/mp4" });
  await api.startUpload(owner, grant, source, { title: "試合", privacy: "unlisted" },
    { title: "登録名", participants: "team", type: "試合", tagGroupId: null });
  const pending = await api.loadUpload(owner, "job");
  const send = () => api.sendUpload(owner, grant, pending, new AbortController().signal, () => {}, () => {});
  await assert.rejects(send(), /local disk/);
  const done = await send();
  assert.equal(f.calls.filter(action => action === "start").length, 1);
  assert.deepEqual(f.chunks, ["bytes */4", "bytes 0-3/4", "bytes */4"]);
  assert.equal(done.videoId, "abcdefghijk");
  assert.ok(!JSON.stringify([...f.local.values()]).includes("ephemeral"));
  const draft = { title: "監督用の練習記録", participants: "coach", type: "練習", tagGroupId: "practice" };
  const project = { ...draft, id: done.projectId, videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", createdBy: owner.uid };
  await assert.rejects(api.saveUploadedProject(owner, project), /offline/);
  const restored = await api.loadUpload(owner, "job");
  assert.deepEqual({ ...restored.draft }, draft);
  assert.equal(restored.videoId, done.videoId);
  assert.equal(restored.projectId, done.projectId);
  assert.equal(restored.title, "試合");
  await api.saveUploadedProject(owner, { ...project, ...restored.draft });
  assert.equal(f.projects.get(project.id).participants, "coach");
  assert.equal(f.projects.get(project.id).title, draft.title);
  f.projects.get(project.id).tags = ["existing tag"];
  await api.saveUploadedProject(owner, project);
  assert.equal(f.projects.size, 1);
  assert.deepEqual(f.writes, [project.id]);
  assert.deepEqual(f.projects.get(project.id).tags, ["existing tag"]);
  assert.equal(await api.loadUpload(owner, "job"), null);
});

test("a different signed-in user or revoked permission cannot save a recovered result", async () => {
  const f = fixture();
  f.state.allowed = false;
  const project = { id: "fixed-id", videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", createdBy: owner.uid };
  await assert.rejects(f.api.saveUploadedProject(owner, project), /投稿権限/);
  await assert.rejects(f.api.canUpload({ ...owner, uid: "other" }), /ログイン状態/);
  assert.equal(f.projects.size, 0);
});

test("a failed start leaves a team-scoped intent, with no ready result and the same ID on retry", async () => {
  const { api, state, local, calls } = fixture();
  const source = api.inspectVideo({ uri: "file:///video.mp4", duration: 900 });
  const metadata = { title: "試合", privacy: "unlisted" };
  const draft = { title: "登録名" };
  const start = pending => api.runUploadOperation(owner, () => api.startUpload(owner, grant, source, metadata, draft, pending));
  let releaseStart;
  state.waitForStart = new Promise(resolve => { releaseStart = resolve; });
  state.failStart = true;
  const started = start();
  const failure = assert.rejects(started, /start response lost/);
  let loaded = false;
  const reading = api.loadUploadRegistration(owner).then(record => { loaded = true; return record; });
  await new Promise(setImmediate);
  assert.ok([...local.values()].some(raw => JSON.parse(raw).projectId === "fixed-id"));
  assert.equal(loaded, false);
  assert.equal(await api.loadUploadRegistration({ ...owner, teamId: "other" }), null);
  await assert.rejects(api.loadUploadRegistration({ ...owner, uid: "other" }), /ログイン状態/);
  await assert.rejects(start(), /前の操作/);
  releaseStart();
  await failure;
  const intent = await reading;
  assert.equal(intent.projectId, "fixed-id");
  assert.equal(intent.session, undefined);
  assert.equal(api.getUploadedVideoUrl(intent), null);
  state.failStart = false;
  const resumed = await start(intent);
  assert.equal(resumed.projectId, intent.projectId);
  assert.equal((await api.loadUploadRegistration(owner)).session, "wrapped-test-session");
  assert.equal(await api.loadUpload(owner, "intent"), null);
  assert.equal(calls.filter(action => action === "start").length, 2);
  await api.runUploadOperation(owner, () => api.discardUploadRegistration(owner));
  assert.equal(await api.loadUploadRegistration(owner), null);
});

test("an intent write failure blocks the form in this session and never contacts YouTube", async () => {
  const { api, state, calls } = fixture();
  state.failIntent = true;
  await assert.rejects(api.startUpload(owner, grant, {}, { title: "試合" }, {}), /local intent write failed/);
  assert.equal((await api.loadUploadRegistration(owner)).projectId, "fixed-id");
  assert.deepEqual(calls, []);
  await api.discardUploadRegistration(owner);
  assert.equal(await api.loadUploadRegistration(owner), null);
});

test("only a matching completed record can create a project, and cleanup retry does not write twice", async () => {
  const { api, state, projects, writes } = fixture();
  state.failSave = false;
  state.failResult = false;
  const project = { id: "fixed-id", title: "試合", videoUrl: "https://www.youtube.com/watch?v=abcdefghijk", createdBy: owner.uid };
  await assert.rejects(api.saveUploadedProject(owner, project), /投稿記録が見つかりません/);
  await api.storeUpload(owner, "job", { projectId: project.id, session: "pending" });
  await assert.rejects(api.saveUploadedProject(owner, project), /一致しません/);
  await api.storeUpload(owner, "job", { projectId: project.id, videoId: "abcdefghijk" });
  await assert.rejects(api.saveUploadedProject(owner, { ...project, videoUrl: "https://youtu.be/zzzzzzzzzzz" }), /一致しません/);
  await assert.rejects(api.saveUploadedProject(owner, { ...project, id: "unrelated-id" }), /一致しません/);
  assert.equal(projects.size, 0);

  state.failCleanup = true;
  await assert.rejects(api.saveUploadedProject(owner, project), /local cleanup failed/);
  assert.deepEqual(writes, [project.id]);
  assert.equal(projects.get(project.id).videoUrl, project.videoUrl);
  assert.equal((await api.loadUploadRegistration(owner)).projectId, project.id);
  await api.saveUploadedProject(owner, project);
  assert.equal(await api.loadUploadRegistration(owner), null);
  assert.deepEqual(writes, [project.id]);
});
