const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("@babel/core");

const source = fs.readFileSync(path.join(__dirname, "recordedTagService.js"), "utf8");
const { code } = transformSync(source, { configFile: false, babelrc: false,
  plugins: ["@babel/plugin-transform-modules-commonjs"] });

const a = { id: "a", label: "得点", videoTime: 10, uid: "self", status: "private" };
const b = { id: "b", label: "守備", videoTime: 20, status: "shared", extra: "preserved" };
const viewer = () => ({ userRole: "owner", currentUserUid: "self" });

function setup(initial = { tags: [a, b] }) {
  let project = initial, version = 0;
  const writes = [];
  const module = { exports: {} };
  const modules = {
    "../firebase": { db: {} },
    "../utils/recordedTagEditing": require("../utils/recordedTagEditing"),
    "../utils/recordedTagPermissions": require("../utils/recordedTagPermissions"),
    "firebase/firestore": {
      doc: (_db, ...segments) => segments.join("/"),
      serverTimestamp: () => "server-time",
      async runTransaction(_db, callback) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const readVersion = version, snapshot = project;
          let fields;
          const result = await callback({
            get: async (ref) => { assert.equal(ref, "teams/team/projects/video"); return { data: () => snapshot }; },
            update: (_ref, update) => { fields = update; },
          });
          if (version !== readVersion) continue;
          if (fields) {
            writes.push(fields);
            project = { ...project, ...fields };
            version++;
          }
          return result;
        }
        throw new Error("Contention");
      },
    },
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: (name) => modules[name] });
  return { ...module.exports, writes, get tags() { return project.tags; } };
}

test("concurrent edits to different tags retain both changes and preserve other fields", async () => {
  const service = setup();
  const results = await Promise.all([
    service.saveProjectRecordedTag("team", "video", a, { label: "速攻" }, viewer),
    service.saveProjectRecordedTag("team", "video", b, { label: "反則" }, viewer),
  ]);
  assert.equal(results.every((result) => result.status === "saved"), true);
  assert.equal(service.writes.length, 2);
  assert.equal(service.tags[0].label, "速攻");
  assert.equal(service.tags[1].label, "反則");
  assert.equal(service.tags[1].extra, "preserved");
});

test("recording and publishing alongside an edit operate on the latest array", async () => {
  const service = setup(), recorded = { id: "c", label: "新規", status: "private" };
  const first = service.saveProjectRecordedTag("team", "video", a, { label: "速攻" }, viewer);
  const record = service.mutateProjectRecordedTags("team", "video", (tags) => ({ status: "saved", tags: [...tags, recorded] }));
  const publish = service.mutateProjectRecordedTags("team", "video", (tags) => ({ status: "saved",
    tags: tags.map((tag) => tag.id === a.id ? { ...tag, status: "shared" } : tag) }));
  await Promise.all([first, record, publish]);
  assert.equal(service.tags[0].label, "速攻");
  assert.equal(service.tags[0].status, "shared");
  assert.equal(service.tags[2].status, "private");
});

test("an edit already in flight, a stale draft, and a deleted tag all reject a second write", async () => {
  const service = setup();
  const first = service.saveProjectRecordedTag("team", "video", a, { label: "変更" }, viewer);
  assert.equal((await service.saveProjectRecordedTag("team", "video", a, null, viewer)).status, "pending");
  assert.equal((await first).status, "saved");
  assert.equal((await service.saveProjectRecordedTag("team", "video", a, null, viewer)).status, "conflict");
  assert.equal((await service.saveProjectRecordedTag("team", "video", { id: "missing" }, { label: "再作成" }, viewer)).status, "unavailable");
  assert.equal(service.writes.length, 1);
  const deleted = setup({ status: "deleted", tags: [a] });
  assert.equal((await deleted.saveProjectRecordedTag("team", "video", a, { label: "変更" }, viewer)).status, "unavailable");
  assert.equal(deleted.writes.length, 0);
});
