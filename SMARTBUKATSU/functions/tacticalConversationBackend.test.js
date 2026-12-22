const test = require("node:test");
const assert = require("node:assert/strict");

// These integration tests use the local Firestore emulator only.
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8193";
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldPath, FieldValue } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { createTacticalConversationBackend } = require("./tacticalConversationBackend");

const app = initializeApp({ projectId: "demo-tactical-conversations" }, "conversation-backend-tests");
const firestore = getFirestore(app);
const backend = createTacticalConversationBackend({ firestore, Timestamp, FieldPath, FieldValue, HttpsError });
test.after(async () => { await firestore.terminate(); await deleteApp(app); });

async function environment() {
  const team = firestore.collection("teams").doc();
  const uid = (role) => `${team.id}-${role}`;
  const member = (role) => team.collection("members").doc(uid(role));
  const user = (role) => firestore.collection("users").doc(uid(role));
  const video = team.collection("projects").doc("game");
  const viewingProject = team.collection("highlightProjects").doc("review");
  const threads = team.collection("tacticalConversations");
  const batch = firestore.batch();
  batch.set(team, { createdBy: uid("owner") });
  for (const role of ["owner", "admin", "staff", "captain", "member", "guardian", "alumni"]) {
    batch.set(member(role), { role, canPostTacticalNotes: false });
    batch.set(user(role), { blockedUserUids: [] });
  }
  const sourceUrl = "https://example.test/game";
  const tags = [
    { id: 17, videoTime: 20, label: "得点", status: "shared" },
    { id: 19, videoTime: 32.5, label: "守備", useCustomClipDuration: true, preSeconds: 2, postSeconds: 4 },
    { id: 21, videoTime: 20, label: "個人用", status: "private" },
  ];
  batch.set(video, { videoUrl: sourceUrl, title: "試合", tags });
  batch.set(viewingProject, { videoIds: [video.id] });
  await batch.commit();

  const clip = { projectId: video.id, tagId: "17", viewingProjectId: viewingProject.id, sourceUrl,
    start: 15, end: 23, comment: "この位置でよいでしょうか。" };
  const otherClip = { ...clip, tagId: "19", start: 30.5, end: 36.5, comment: "" };
  const call = (operation, role, data = {}) => backend[operation]({ auth: { uid: uid(role) }, data: { teamId: team.id, ...data } });
  const create = (data = {}, role = "member") => call("create", role, { requestId: "initial-question-0001",
    kind: "teacher", recipientUid: uid("admin"), description: "", clips: [clip], ...data });
  const reply = (conversationId, role, requestId, data = {}) => call("reply", role, {
    conversationId, requestId, text: "次の練習で試しましょう。", ...data,
  });
  const mark = (conversationId, role, throughSequence) => call("markRead", role, { conversationId, throughSequence });
  const setEnabled = (enabled, role = "owner") => call("setPlayerConversations", role, { enabled });
  return { team, uid, member, user, video, viewingProject, tags, threads, clip, otherClip, call, create, reply, mark, setEnabled };
}

test("a player without posting permission can ask one supervisor, with ordered server-verified scenes", async () => {
  const env = await environment();
  const { conversationId } = await env.create({ clips: [env.otherClip, env.clip] });
  const saved = (await env.threads.doc(conversationId).get()).data();
  assert.deepEqual(saved.participantUids, [env.uid("member"), env.uid("admin")]);
  assert.deepEqual(saved.clips.map(({ tagId, start, label }) => [tagId, start, label]), [["19", 30.5, "守備"], ["17", 15, "得点"]]);
  assert.equal(saved.heading, env.clip.comment);
  assert.equal(saved.recipientReadThrough, 0);
  assert.equal(saved.awaitingTeacherUid, env.uid("admin"));
  for (const role of ["staff", "guardian", "captain", "alumni", "outsider"]) {
    await assert.rejects(env.create({ requestId: "other-recipient-0001", recipientUid: env.uid(role) }), { code: "permission-denied" });
  }
  await assert.rejects(env.create({ recipientUid: env.uid("member") }), { code: "invalid-argument" });
  await assert.rejects(env.create({ requestId: "invalid-author-0001" }, "staff"), { code: "permission-denied" });
  await assert.rejects(backend.list({ data: { teamId: env.team.id } }), { code: "unauthenticated" });
  assert.ok((await env.create({ requestId: "owner-recipient-0001", recipientUid: env.uid("owner") }, "captain")).conversationId);
});

test("only current shared scenes from the team's viewing projects can be attached", async () => {
  const env = await environment();
  const otherTeam = await environment();
  const tryClips = (clips) => env.create({ clips });
  await assert.rejects(tryClips([]), { code: "invalid-argument" });
  await assert.rejects(tryClips([env.otherClip]), { code: "invalid-argument" });
  await assert.rejects(tryClips([env.clip, env.clip]), { code: "invalid-argument" });
  await assert.rejects(tryClips([{ ...env.clip, tagId: "21" }]), { code: "failed-precondition" });
  await assert.rejects(tryClips([{ ...env.clip, start: 1 }]), { code: "failed-precondition" });
  await assert.rejects(tryClips([{ ...env.clip, sourceUrl: "https://example.test/other" }]), { code: "failed-precondition" });
  await assert.rejects(env.create({ teamId: otherTeam.team.id }), { code: "permission-denied" });
  await env.viewingProject.update({ videoIds: [] });
  await assert.rejects(tryClips([env.clip]), { code: "failed-precondition" });
  await env.viewingProject.update({ videoIds: [env.video.id] });
  await env.video.update({ participants: "coach" });
  await assert.rejects(tryClips([env.clip]), { code: "failed-precondition" });
  await env.video.update({ participants: "all", status: "deleted" });
  await assert.rejects(tryClips([env.clip]), { code: "failed-precondition" });
  assert.equal((await env.threads.get()).size, 0);
});

test("read progress and unanswered questions update separately through repeated replies", async () => {
  const env = await environment();
  const { conversationId } = await env.create({ description: "全体コメント" });
  const teacherInbox = () => env.call("list", "admin", { unansweredOnly: true });
  const unread = async (role) => (await env.call("list", role)).items[0].unread;
  let question = (await teacherInbox()).items[0];
  assert.equal(question.heading, "全体コメント");
  assert.equal(question.awaitingTeacherReply, true);
  assert.equal(question.unread, true);
  await env.mark(conversationId, "admin", 1);
  question = (await teacherInbox()).items[0];
  assert.equal(question.awaitingTeacherReply, true);
  assert.equal(question.unread, false);
  const answer = await env.reply(conversationId, "admin", "supervisor-reply-0001", { clipIndex: 0 });
  assert.equal(answer.sequence, 2);
  assert.equal((await teacherInbox()).items.length, 0);
  assert.equal(await unread("member"), true);
  await env.mark(conversationId, "member", 2);
  assert.equal(await unread("member"), false);
  const followup = await env.reply(conversationId, "member", "player-followup-0001");
  assert.equal(followup.sequence, 3);
  assert.equal((await teacherInbox()).items[0].unread, true);
  await env.mark(conversationId, "admin", 3);
  assert.equal((await env.mark(conversationId, "admin", 1)).readThrough, 3);
  await assert.rejects(env.mark(conversationId, "admin", 99), { code: "invalid-argument" });
  await assert.rejects(env.reply(conversationId, "admin", "invalid-clip-reply-0001", { clipIndex: 5 }), { code: "invalid-argument" });
  assert.equal((await teacherInbox()).items[0].awaitingTeacherReply, true);
  const replies = await env.threads.doc(conversationId).collection("tacticalConversationReplies").orderBy("sequence").get();
  assert.deepEqual(replies.docs.map((doc) => [doc.data().sequence, doc.data().clipIndex]), [[2, 0], [3, null]]);
});

test("only the recipient teacher can complete a question and a follow-up reopens it", async () => {
  const env = await environment();
  const { conversationId } = await env.create();
  const ref = env.threads.doc(conversationId);
  const complete = (role, expectedSequence) => env.call("complete", role, { conversationId, expectedSequence });
  const completed = (role = "admin", cursor) => env.call("list", role, { completedOnly: true, cursor });
  const unanswered = () => env.call("list", "admin", { unansweredOnly: true });

  assert.deepEqual((await completed()).items, []);
  for (const role of ["member", "owner", "staff"]) {
    await assert.rejects(complete(role, 1), { code: "permission-denied" });
  }
  await assert.rejects(completed("member"), { code: "permission-denied" });
  assert.equal((await unanswered()).items.length, 1);
  assert.deepEqual(await complete("admin", 1), { completed: true, sequence: 1 });
  const first = (await ref.get()).data();
  assert.ok(first.teacherCompletedAt);
  assert.equal(first.recipientReadThrough, 0);
  assert.equal(first.latestSequence, 1);
  assert.equal((await unanswered()).items.length, 0);
  assert.equal((await completed()).items[0].unread, true);
  assert.equal((await completed()).items[0].completed, true);
  assert.equal((await completed("owner")).items.length, 0);
  await complete("admin", 1);
  assert.ok((await ref.get()).data().teacherCompletedAt.isEqual(first.teacherCompletedAt));

  await env.reply(conversationId, "admin", "teacher-after-complete-0001");
  assert.equal((await completed()).items.length, 1);
  await env.reply(conversationId, "member", "member-reopens-0001");
  await assert.rejects(complete("admin", 2), { code: "failed-precondition" });
  assert.equal((await completed()).items.length, 0);
  const reopened = (await unanswered()).items[0];
  assert.equal(reopened.id, conversationId);
  assert.equal(reopened.completed, false);
  assert.equal(reopened.unread, true);
});

test("completed questions are paged in completion order", async () => {
  const env = await environment();
  const { conversationId } = await env.create();
  const question = (await env.threads.doc(conversationId).get()).data();
  const batch = firestore.batch();
  for (let number = 1; number <= 26; number++) {
    batch.create(env.threads.doc(`completed-${number}`), { ...question, awaitingTeacherUid: null,
      teacherCompletedAt: Timestamp.fromMillis(1000 * number) });
  }
  await batch.commit();
  const first = await env.call("list", "admin", { completedOnly: true });
  assert.equal(first.items.length, 25);
  assert.equal(first.items[0].id, "completed-26");
  assert.equal(first.items.at(-1).id, "completed-2");
  const second = await env.call("list", "admin", { completedOnly: true, cursor: first.nextCursor });
  assert.deepEqual(second.items.map(({ id }) => id), ["completed-1"]);
  assert.equal(second.nextCursor, null);
});

test("selection settings, current roles, mutual blocks and current membership govern every send", async () => {
  const env = await environment();
  const peerQuestion = { kind: "player", recipientUid: env.uid("captain") };
  await assert.rejects(env.create(peerQuestion), { code: "failed-precondition" });
  for (const role of ["staff", "captain", "outsider"]) {
    await assert.rejects(env.setEnabled(true, role), { code: "permission-denied" });
  }
  await env.setEnabled(true, "admin");
  const { conversationId } = await env.create(peerQuestion);
  await env.reply(conversationId, "captain", "captain-reply-0001");
  await env.setEnabled(false);
  await assert.rejects(env.reply(conversationId, "captain", "captain-reply-0002"), { code: "failed-precondition" });
  assert.equal((await env.call("list", "captain")).items.length, 1);
  assert.equal((await env.call("list", "owner")).items.length, 0);
  await env.mark(conversationId, "member", 2);
  const teacherThread = (await env.create({ requestId: "teacher-question-0001" })).conversationId;
  await env.reply(teacherThread, "admin", "teacher-reply-0001");
  await env.setEnabled(true);
  await env.user("member").update({ blockedUserUids: [env.uid("captain")] });
  await assert.rejects(env.reply(conversationId, "captain", "captain-reply-0003"), { code: "permission-denied" });
  await env.user("member").update({ blockedUserUids: [] });
  await env.user("captain").update({ blockedUserUids: [env.uid("member")] });
  await assert.rejects(env.reply(conversationId, "captain", "captain-reply-0004"), { code: "permission-denied" });
  await env.user("captain").update({ blockedUserUids: [] });
  await env.member("captain").update({ role: "staff" });
  await assert.rejects(env.reply(conversationId, "captain", "captain-reply-0005"), { code: "permission-denied" });
  await env.member("captain").delete();
  await assert.rejects(env.mark(conversationId, "member", 2), { code: "permission-denied" });
  assert.equal((await env.call("list", "member")).items.some((item) => item.id === conversationId), false);
});

test("concurrent retries create a single question and reply per author request", async () => {
  const env = await environment();
  const [first, duplicate] = await Promise.all([env.create(), env.create()]);
  assert.deepEqual(first, duplicate);
  assert.equal((await env.threads.get()).size, 1);
  await assert.rejects(env.create({ description: "別の内容" }), { code: "already-exists" });
  const id = first.conversationId;
  const attempts = await Promise.all([
    env.reply(id, "admin", "duplicate-reply-0001"),
    env.reply(id, "admin", "duplicate-reply-0001"),
    env.reply(id, "member", "duplicate-reply-0001"),
  ]);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.notEqual(attempts[0].replyId, attempts[2].replyId);
  assert.deepEqual([attempts[0].sequence, attempts[2].sequence].sort(), [2, 3]);
  await assert.rejects(env.reply(id, "admin", "duplicate-reply-0001", { text: "別の内容" }), { code: "already-exists" });
  assert.equal((await env.threads.doc(id).collection("tacticalConversationReplies").get()).size, 2);
});

test("list pages remain bounded and order same-time conversations by ID", async () => {
  const env = await environment();
  const { conversationId } = await env.create();
  const saved = (await env.threads.doc(conversationId).get()).data();
  const batch = firestore.batch();
  for (let number = 1; number <= 26; number++) {
    batch.create(env.threads.doc(`page-${String(number).padStart(2, "0")}`), saved);
  }
  await batch.commit();
  const first = await env.call("list", "member");
  assert.equal(first.items.length, 25);
  assert.equal(first.items[0].id, "page-26");
  assert.ok(first.nextCursor);
  const second = await env.call("list", "member", { cursor: first.nextCursor });
  assert.equal(second.items.length, 2);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 27);
  assert.equal("clips" in first.items[0], false);
  assert.equal((await env.call("list", "captain")).items.length, 0);
  await assert.rejects(env.call("list", "member", { unansweredOnly: true }), { code: "permission-denied" });
});

test("account deletion also anonymizes past teams, preserving other participants' replies", async () => {
  const env = await environment();
  const { conversationId } = await env.create();
  const thread = env.threads.doc(conversationId);
  const replies = thread.collection("tacticalConversationReplies");
  const teacherReply = await env.reply(conversationId, "admin", "teacher-answer-0001");
  const playerReply = await env.reply(conversationId, "member", "player-answer-0001");
  await env.member("member").delete();
  assert.deepEqual(await backend.relatedTeamIds(env.uid("member")), [env.team.id]);
  assert.equal(await backend.anonymizeTeam(env.team, env.uid("member")), 2);
  assert.equal(await backend.anonymizeTeam(env.team, env.uid("member")), 0);
  assert.deepEqual(await backend.relatedTeamIds(env.uid("member")), []);
  const saved = (await thread.get()).data();
  assert.equal(saved.authorUid, null);
  assert.equal(saved.accountRemoved, true);
  assert.deepEqual(saved.participantUids, [env.uid("admin")]);
  assert.equal(saved.description, "");
  assert.equal(saved.fingerprint, undefined);
  assert.equal((await replies.doc(playerReply.replyId).get()).data().senderUid, null);
  assert.equal((await replies.doc(teacherReply.replyId).get()).data().senderUid, env.uid("admin"));
  await env.member("member").set({ role: "member" });
  assert.equal((await env.call("list", "admin")).items.length, 0);
  await assert.rejects(env.reply(conversationId, "admin", "teacher-answer-0002"), { code: "permission-denied" });
});

test("saved questions and replies create one notification each on the local emulator", async () => {
  const notificationApp = initializeApp({ projectId: "demo-tactical-conversations" });
  const notificationDb = getFirestore(notificationApp);
  try {
    const { handleTacticalConversationCreated } = require("./notifications");
    const env = await environment();
    const preferences = (role) => env.user(role).collection("notificationPreferences").doc("default");
    await Promise.all([preferences("admin").set({ masterEnabled: false }), preferences("member").set({ masterEnabled: false })]);
    const { conversationId } = await env.create({ description: "質問の本文" });
    const conversation = env.threads.doc(conversationId);
    const base = { teamId: env.team.id, conversationId };
    const first = { params: base, data: await conversation.get() };
    await Promise.all([handleTacticalConversationCreated(first), handleTacticalConversationCreated(first)]);
    const { replyId } = await env.reply(conversationId, "admin", "notify-answer-0001", { text: "返信の本文" });
    await handleTacticalConversationCreated({ params: { ...base, replyId },
      data: await conversation.collection("tacticalConversationReplies").doc(replyId).get() });
    const teacher = await env.user("admin").collection("notifications").get();
    const player = await env.user("member").collection("notifications").get();
    assert.equal(teacher.size, 1);
    assert.equal(player.size, 1);
    assert.deepEqual(teacher.docs[0].data().target, { screen: "TacticalConversations", params: { conversationId, question: true } });
    assert.deepEqual(player.docs[0].data().target, { screen: "TacticalConversations", params: { conversationId, replyId } });
    assert.doesNotMatch(JSON.stringify([teacher.docs[0].data(), player.docs[0].data()]), /質問の本文|返信の本文/);
  } finally {
    await notificationDb.terminate();
    await deleteApp(notificationApp);
  }
});
