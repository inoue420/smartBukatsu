const test = require("node:test");
const assert = require("node:assert/strict");
const { transformFileSync } = require("@babel/core");
const path = require("node:path");

function load(name, mocks, clock) {
  const { code } = transformFileSync(path.join(__dirname, name + ".js"), {
    babelrc: false, configFile: false, plugins: ["@babel/plugin-transform-modules-commonjs"],
  });
  const exports = {};
  new Function("exports", "require", "Date", code)(exports, id => mocks[id], clock);
  return exports;
}
const day = 86400000;
function device() {
  let now = 1;
  const files = new Map(), calls = [];
  const disk = {
    __esModule: true,
    cacheDirectory: "cache/", makeDirectoryAsync: async () => {},
    readDirectoryAsync: async root => [...files.keys()].map(key => key.slice(root.length)),
    getInfoAsync: async key => ({ exists: files.has(key), size: files.get(key)?.length }),
    deleteAsync: async key => { for (const file of files.keys()) if (file.startsWith(key)) files.delete(file); },
    readAsStringAsync: async key => files.get(key),
    writeAsStringAsync: async (key, data) => { files.set(key, data); },
  };
  const options = { uid: "a", teamId: "t", postId: "p", ids: ["one", "two", "three"], small: true, expires: day * 90 };
  const auth = { currentUser: { uid: "a" } };
  const state = { files, disk, calls, options, advance: n => { now += n; }, auth };
  state.start = () => {
    const mocks = { "expo-file-system/legacy": disk, "../firebase": { auth }, "firebase/firestore": {},
      "expo-image-manipulator": {}, "firebase/functions": { httpsCallable: () => async req => {
        calls.push(req);
        if (state.wait) await state.wait;
        const base64 = "abcd";
        return { data: req.imageIds && !state.legacy
          ? { images: req.imageIds.map(id => ({ id, base64 })) } : { base64 } };
      } } };
    const clock = { now: () => now };
    state.cache = mocks["./workspaceImageCache"] = load("workspaceImageCache", mocks, clock);
    const service = load("workspacePostAttachmentService", mocks, clock);
    state.get = patch => service.loadWorkspaceImages({ ...options, ...patch });
    return state.cache.setWorkspaceCacheAccount(auth.currentUser.uid);
  };
  return state;
}

test("cold batch, concurrent dedup, restart hit, missing file and full image isolation", async () => {
  const d = device(); await d.start();
  const [result] = await Promise.all([d.get(), d.get()]);
  assert.equal(d.calls.length, 1);
  assert.equal(d.calls[0].imageIds.length, 3);
  await d.start();
  await d.get();
  assert.equal(d.calls.length, 1);
  d.files.delete(result.two);
  await d.get();
  assert.equal(d.calls[1].imageId, "two");
  assert.equal(d.calls[1].imageIds, undefined);
  await d.get({ small: false, ids: ["one"] });
  await d.get({ small: false, ids: ["one"] });
  assert.equal(d.calls.length, 3);
  await d.get({ teamId: "b" });
  assert.equal(d.calls.length, 4);
});

test("30 day sliding TTL, server expiry, per-user isolation and logout", async () => {
  const d = device(); await d.start(); await d.get();
  d.advance(25 * day); await d.get();
  d.advance(20 * day); await d.get();
  assert.equal(d.calls.length, 1);
  d.advance(31 * day); await d.get();
  assert.equal(d.calls.length, 2);
  d.auth.currentUser.uid = "b";
  await d.cache.setWorkspaceCacheAccount("b");
  await assert.rejects(d.get());
  await d.get({ uid: "b" });
  assert.equal(d.calls.length, 3);
  d.advance(15 * day); await d.cache.pruneWorkspaceImages();
  assert.equal([...d.files.keys()].filter(k => k.endsWith(".jpg")).length, 0);
  await assert.rejects(d.get({ uid: "b" }));
  await d.cache.setWorkspaceCacheAccount(null);
  assert.equal(d.files.size, 0);
});

test("evicts least recently used across teams when the device limit is reached", async () => {
  const d = device();
  const size = 3 * 1024 * 1024;
  d.disk.getInfoAsync = async key => ({ exists: d.files.has(key), size });
  await d.start();
  const get = i => d.get({ teamId: "group" + i, small: false, ids: ["one"] });
  for (let i = 0; i < 33; i++) { await get(i); d.advance(1); }
  await get(0); d.advance(1);
  const key = [...d.files.keys()].find(k => k.endsWith(".jpg"));
  assert.ok(key);
  await get(33);
  assert.ok(d.files.has(key));
  assert.equal([...d.files.keys()].filter(k => k.endsWith(".jpg")).length, 33);
  await get(1);
  assert.equal(d.calls.length, 35);
});

test("old single calls, corrupted files and unavailable storage still allow viewing", async () => {
  const d = device(); d.legacy = true; await d.start();
  const images = await d.get();
  assert.equal(d.calls.length, 3);
  d.files.set(images.one, "bad");
  await d.get();
  assert.equal(d.calls.length, 4);
  d.disk.writeAsStringAsync = async () => { throw new Error("full"); };
  const fallback = await d.get({ refresh: true, ids: ["one"] });
  assert.match(fallback.one, /^data:image/);
});

test("late network completion after logout never restores files", async () => {
  const d = device(); await d.start();
  let resolve;
  d.wait = new Promise(done => { resolve = done; });
  const pending = d.get();
  await new Promise(done => setImmediate(done));
  await d.cache.setWorkspaceCacheAccount(null);
  resolve();
  await assert.rejects(pending);
  assert.equal(d.files.size, 0);
});
