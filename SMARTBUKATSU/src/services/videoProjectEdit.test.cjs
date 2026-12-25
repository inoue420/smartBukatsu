const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("@babel/core");
const { canViewVideo } = require("../utils/videoViewingGuidance");

const { code } = transformSync(fs.readFileSync(path.join(__dirname, "firestoreService.js"), "utf8"), {
  configFile: false, babelrc: false, plugins: ["@babel/plugin-transform-modules-commonjs"],
});
const initial = { title: "試合", tagGroupId: "old" };
const changeGroup = { tagGroupId: "new", tagGroupName: "旧名", quickTags: ["旧タグ"] };
const canEdit = (video) => canViewVideo(video, "guardian");

function setup(video, group) {
  const reads = [], writes = [], exports = {};
  const sdk = {
    doc: (_, ...parts) => parts.join("/"),
    serverTimestamp: () => "now",
    runTransaction: (_, callback) => callback({
      async get(ref) {
        reads.push(ref);
        const value = ref === "teams/t/projects/v" ? video : group;
        return { exists: () => Boolean(value), data: () => value };
      },
      update(ref, patch) { writes.push([ref, { ...patch }]); },
    }),
  };
  vm.runInNewContext(code, { exports, require: (name) => name === "firebase/firestore" ? sdk : {} });
  const save = (changes, allowed = canEdit) => exports.saveVideoProjectEdit("t", "v", changes, initial, allowed);
  return { reads, writes, save };
}

test("rename reads only the video and leaves the concurrent tag selection alone", async () => {
  const e = setup({ ...initial, tagGroupId: "another" });
  await e.save({ title: "練習" });
  assert.deepEqual(e.reads, ["teams/t/projects/v"]);
  assert.deepEqual(e.writes, [["teams/t/projects/v", { title: "練習", updatedAt: "now" }]]);
});

test("changing tags uses the latest custom group and never sends the old title", async () => {
  const e = setup({ ...initial, title: "変更済み" }, { name: "新名", tags: ["新タグ"] });
  await e.save(changeGroup);
  assert.deepEqual(e.reads, ["teams/t/projects/v", "teams/t/tagGroups/new"]);
  assert.deepEqual(e.writes, [["teams/t/projects/v", {
    tagGroupId: "new", tagGroupName: "新名", quickTags: ["新タグ"], updatedAt: "now",
  }]]);
  const basic = setup(initial);
  await basic.save({ tagGroupId: null, tagGroupName: "基本タグ", quickTags: [] });
  assert.equal(basic.reads.length, 1);
  assert.equal(basic.writes.length, 1);
});

test("conflicts and inaccessible videos never write or recreate a document", async () => {
  for (const [video, changes, status] of [
    [undefined, changeGroup, "unavailable"],
    [{ ...initial, status: "deleted" }, changeGroup, "unavailable"],
    [{ ...initial, participants: "coach" }, changeGroup, "unavailable"],
    [{ ...initial, title: "変更済み" }, { title: "競合" }, "conflict"],
    [{ ...initial, tagGroupId: "another" }, changeGroup, "conflict"],
  ]) {
    const e = setup(video);
    assert.equal((await e.save(changes)).status, status);
    assert.equal(e.writes.length, 0);
    assert.equal(e.reads.length, 1);
  }
});

test("custom group disappearance or revoked access during lookup aborts the update", async () => {
  for (const group of [undefined, { status: "deleted" }]) {
    const e = setup(initial, group);
    assert.equal((await e.save(changeGroup)).status, "missing-group");
    assert.equal(e.writes.length, 0);
  }
  const e = setup(initial, { name: "試合用", tags: [] });
  assert.equal((await e.save(changeGroup, () => e.reads.length < 2)).status, "unavailable");
  assert.equal(e.writes.length, 0);
});
