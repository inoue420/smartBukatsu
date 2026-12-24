const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkspaceImages, permitted, readable, jpeg } = require("./workspacePostAttachmentBackend");
const member = { uid: "m", role: "member", grades: ["A"] };
const channel = { id: "ch_A", name: "A", memberAudience: "grades", allowedGrades: ["A"], isReadOnly: true };
const team = { channels: [channel] };
const image = Buffer.from("ffd8ffc0000b080001000101011100ffda0008010100003f0000ffd9","hex").toString("base64");

test("posting and reading use separate permissions and current grade", () => {
  assert.equal(permitted(team, channel, member, [], true), false);
  assert.equal(permitted(team, channel, member, [], false), true);
  for (const other of [null, { ...member, grades: [] }, { role: "alumni" }, { role: "guardian" }])
    assert.equal(permitted(team, channel, other, [], false), false);
  assert.equal(permitted({ ...team, workspaceImagesEnabled: false }, channel, { role: "staff" }, [], true), false);
});
test("JPEG limits, visibility, moderation and expiry", () => {
  assert.equal(jpeg(image, 400, 1024).width, 1);
  for (const args of [[image, 0, 1024], [image, 400, 10], ["hello", 400, 1024]])
    assert.ok(!jpeg(...args));
  const post = { status: "sent", visibleToUids: ["m"], imageBatch: "batch", attachments: [{ expiresAt: new Date(100).toISOString() }] };
  assert.ok(readable(post, "m", 99));
  assert.ok(!readable(post, "m", 100));
  assert.ok(!readable(post, "other", 0));
  assert.ok(!readable({ ...post, moderationStatus: "hidden" }, "m", 0));
  assert.ok(!readable({ ...post, status: "deleted" }, "m", 0));
});

test("a failed batch stays queued without blocking later deletes", async () => {
  const removed = [], retry = [];
  const docs = ["bad", "good"].map(id => ({
    exists: true, data: () => ({ teamId: "demo", postId: id, ids: [id] }),
    ref: { delete: async () => removed.push(id), update: async ({ due }) => retry.push([id, due]) },
  }));
  const firestore = { collection: () => ({ where: () => ({ limit: () => ({ get: async () => ({ docs }) }) }) }) };
  const getStorage = () => ({ bucket: () => ({ file: path => ({
    delete: async () => { if (path.includes("bad")) throw new Error("storage"); },
  }) }) });
  const result = await createWorkspaceImages({ firestore, getStorage }).cleanup();
  assert.deepEqual(result, { attempted: 2, failed: 1 });
  assert.deepEqual(removed, ["good"]);
  assert.equal(retry[0][0], "bad");
  assert.ok(retry[0][1] > Date.now());
});

const host = "127.0.0.1:8196", projectId = "demo-workspace-images";
test("emulator: finalize, retry, read, revoke, legacy text, rules, delete and cleanup",
  { skip: process.env.FIRESTORE_EMULATOR_HOST !== host || process.env.GCLOUD_PROJECT !== projectId }, async t => {
    const sdk = require("firebase/firestore"), app = require("firebase/app");
    const admin = require("firebase-admin/app"), store = require("firebase-admin/firestore");
    const server = admin.initializeApp({ projectId });
    const db = store.getFirestore(server);
    const client = app.initializeApp({ projectId });
    const local = sdk.getFirestore(client);
    sdk.connectFirestoreEmulator(local, "127.0.0.1", 8196, { mockUserToken: { sub: "m" } });
    t.after(async () => { await sdk.terminate(local); await app.deleteApp(client); await admin.deleteApp(server); });
    const files = new Map();
    const getStorage = () => ({ bucket: () => ({ file: key => ({
      save: async bytes => files.set(key, bytes), download: async () => [files.get(key)],
      delete: async () => files.delete(key),
    }) }) });
    const backend = createWorkspaceImages({ firestore: db, FieldValue: store.FieldValue, getStorage,
      HttpsError: Error, inspectUserContent: () => ({ blockedReasons: [] }) });
    const root = db.doc("teams/demo");
    await root.set(team);
    await root.collection("members").doc("coach").set({ role: "staff", name: "Coach" });
    const profile = root.collection("members").doc("m");
    await profile.set(member);
    const postId = "img_12345678901234567890", teamId = "demo";
    const data = { teamId, postId, channelId: "ch_A", content: "message", uid: "coach",
      images: Array(3).fill({ full: image, thumb: image }) };
    const request = { auth: { uid: "coach" }, data };
    await assert.rejects(backend.submit({ auth: { uid: "m" }, data: { ...data, uid: "m" } }));
    await assert.rejects(backend.submit({ ...request, data: { ...data, images: Array(4).fill(data.images[0]) } }));
    await backend.submit(request);
    await backend.submit(request);
    assert.equal(files.size, 6);
    const post = root.collection("workspacePosts").doc(postId), snapshot = await post.get();
    const read = { auth: { uid: "m" }, data: { postId, teamId, imageId: snapshot.data().attachments[0].id } };
    assert.equal((await backend.read(read)).base64, image);
    const imageIds = snapshot.data().attachments.map(item => item.id);
    const batch = { ...read, data: { ...read.data, small: true, imageIds } };
    assert.deepEqual((await backend.read(batch)).images.map(item => item.id), imageIds);
    for (const input of [{ small: false }, { imageIds: ["wrong"] }, { imageIds: [...imageIds, "four"] }]) {
      await assert.rejects(backend.read({ ...read, data: { ...batch.data, ...input } }));
    }
    const ref = sdk.doc(local, post.path);
    const denied = action => assert.rejects(action, err => err.code === "permission-denied");
    await denied(sdk.updateDoc(ref, { attachments: [] }));
    await denied(sdk.updateDoc(ref, { channelId: "other" }));
    await denied(sdk.updateDoc(ref, { status: "deleted" }));
    await sdk.updateDoc(ref, { readByUids: ["m"] });
    const legacy = sdk.doc(local, "teams/demo/workspacePosts/old");
    await denied(sdk.setDoc(legacy, { authorUid: "m", attachments: [{}] }));
    await sdk.setDoc(legacy, { authorUid: "m", attachments: [], content: "text" });
    await sdk.updateDoc(legacy, { content: "new" });
    await profile.update({ grades: ["B"] });
    await assert.rejects(backend.read(batch));
    await assert.rejects(backend.read(read));
    await post.update({ status: "deleted" });
    await backend.postChanged({ data: { before: snapshot, after: await post.get() } });
    assert.equal(files.size, 0);
    await backend.submit({ ...request, data: { ...data, postId: "img_12345678901234567891" } });
    const queue = db.collection("workspaceImageBatches");
    await (await queue.get()).docs[0].ref.update({ due: 0 });
    await backend.cleanup();
    assert.equal(files.size, 0);
    await backend.submit({ ...request, data: { ...data, postId: "img_12345678901234567892" } });
    const before = await root.get();
    await root.update({ channels: [] });
    await backend.teamChanged({ params: { teamId }, data: { before, after: await root.get() } });
    assert.equal(files.size, 0);
  });
