const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { initializeApp, deleteApp } = require("firebase/app");
const { collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer,
  getFirestore, limit, query, setDoc, terminate, updateDoc } = require("firebase/firestore");

const PROJECT_ID = "demo-tactical-conversations";
const PORT = 8193;
const clients = [];

function client(uid, seed = false) {
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: "emulator-only", appId: "emulator-only" }, `conversation-${uid}`);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", PORT, seed || uid ? { mockUserToken: seed ? "owner" : { sub: uid } } : {});
  clients.push({ db, app });
  return db;
}

test.before(async () => {
  const rules = readFileSync(join(__dirname, "../../firestore.rules"), "utf8");
  const loaded = await fetch(`http://127.0.0.1:${PORT}/emulator/v1/projects/${PROJECT_ID}:securityRules`, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: rules }] } }),
  });
  assert.equal(loaded.ok, true, await loaded.text());
});
test.after(async () => {
  await Promise.all(clients.map(async ({ db, app }) => { await terminate(db); await deleteApp(app); }));
});

const denied = (promise) => assert.rejects(promise, { code: "permission-denied" });

test("only the two current teammates can read the question and its replies", async () => {
  const seed = client("seed", true);
  const teamId = "conversation-rules-team";
  const team = (db) => doc(db, "teams", teamId);
  const member = (db, uid) => doc(team(db), "members", uid);
  const threads = (db) => collection(team(db), "tacticalConversations");
  const conversation = (db) => doc(threads(db), "question");
  const replies = (db) => collection(conversation(db), "tacticalConversationReplies");
  const reply = (db) => doc(replies(db), "answer");

  await setDoc(team(seed), { createdBy: "owner" });
  await Promise.all([["player", "member"], ["captain", "captain"], ["owner", "owner"], ["admin", "admin"],
    ["staff", "staff"], ["guardian", "guardian"], ["teammate", "member"]]
    .map(([uid, role]) => setDoc(member(seed, uid), { role, canPostTacticalNotes: false })));
  await setDoc(doc(seed, "users", "old-member"), { activeTeamId: teamId });
  await setDoc(conversation(seed), { authorUid: "player", recipientUid: "captain", participantUids: ["player", "captain"],
    kind: "player", description: "質問", latestSequence: 2 });
  await setDoc(reply(seed), { sequence: 2, senderUid: "captain", text: "回答" });

  const player = client("player"), captain = client("captain"), owner = client("owner");
  const admin = client("admin"), staff = client("staff");
  const otherClients = [owner, admin, staff, client("guardian"), client("teammate"), client("old-member"), client("outsider"), client("")];
  for (const db of [player, captain]) {
    assert.equal((await getDocFromServer(conversation(db))).data().description, "質問");
    assert.equal((await getDocFromServer(reply(db))).data().text, "回答");
    assert.equal((await getDocsFromServer(query(replies(db), limit(30)))).size, 1);
    await denied(getDocsFromServer(replies(db)));
    await denied(getDocsFromServer(query(threads(db), limit(25))));
    await denied(setDoc(doc(threads(db), "new"), { authorUid: "player", recipientUid: "captain" }));
    await denied(updateDoc(conversation(db), { latestSequence: 99 }));
    await denied(setDoc(doc(replies(db), "new"), { sequence: 3, text: "偽の返信" }));
    await denied(deleteDoc(reply(db)));
  }
  await Promise.all(otherClients.flatMap((db) => [denied(getDocFromServer(conversation(db))),
    denied(getDocFromServer(reply(db))), denied(getDocsFromServer(query(replies(db), limit(30))))]));

  for (const db of [captain, owner, admin, staff]) {
    await denied(updateDoc(team(db), { tacticalPlayerConversationsEnabled: true }));
  }
  await setDoc(team(seed), { tacticalPlayerConversationsEnabled: false }, { merge: true });
  assert.equal((await getDocFromServer(conversation(captain))).exists(), true);
  await updateDoc(member(seed, "captain"), { role: "alumni" });
  await denied(getDocFromServer(conversation(player)));
  await denied(getDocFromServer(reply(captain)));
  await updateDoc(member(seed, "captain"), { role: "captain" });
  await deleteDoc(member(seed, "player"));
  await denied(getDocFromServer(conversation(player)));
  await denied(getDocFromServer(reply(captain)));
  await setDoc(member(seed, "player"), { role: "member" });
  await updateDoc(conversation(seed), { accountRemoved: true });
  await denied(getDocFromServer(conversation(player)));
  await denied(getDocFromServer(reply(captain)));
  await updateDoc(conversation(seed), { accountRemoved: false });
  await deleteDoc(team(seed));
  await denied(getDocFromServer(conversation(player)));
  await denied(getDocFromServer(reply(player)));
});
