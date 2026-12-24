const test = require("node:test"), assert = require("node:assert/strict");
const { load, renderHarness } = require("../../scripts/calendarWeekStartTestHarness.cjs");
const { loadTeamService, loadJoinHandler } = require("../../scripts/emailVerificationTestHarness.cjs");
const { createPendingRegistrationStore } = require("../utils/pendingRegistration");
const registrationProfile = require("../utils/registrationProfile");
const idle = () => {}, tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const consent = { minimumAgeConfirmed: true, minorConsentRequirementAcknowledged: true, termsAccepted: true, privacyPolicyAcknowledged: true };
const input = role => ({ role, userName: "Synthetic user", teamName: "Synthetic team", inviteCode: "Ab12Cd", invitationId: "invite-1",
  sport: { category: "sports", name: "soccer", customName: "" }, legalConsent: consent });
function storageEnvironment(values = new Map()) {
  return { values, getItem: async key => values.get(key) || null, setItem: async (key, value) => values.set(key, value), removeItem: async key => values.delete(key) };
}

test("pending inputs survive relaunch, isolate accounts and exclude credentials/unrelated fields", async () => {
  const storage = storageEnvironment(), first = createPendingRegistrationStore(storage);
  await first.save("a", { ...input("admin"), teamId: "stable-team", teamInviteCode: "Ab12Cd", password: "DO_NOT_PERSIST", email: "DO_NOT_PERSIST", extra: "DO_NOT_PERSIST" });
  const raw = [...storage.values.values()][0]; assert.ok(!raw.includes("DO_NOT_PERSIST"));
  const next = createPendingRegistrationStore(storage); assert.equal((await next.read("a")).teamId, "stable-team");
  assert.equal(await next.read("b"), null); await next.remove("a");
  assert.equal(await createPendingRegistrationStore(storage).read("a"), null);
});

test("ad age eligibility uses only the verified user profile and never survives account changes or stale callbacks", async () => {
  const current = { uid: "age-a", emailVerified: true };
  const a = await authHarness(storageEnvironment(), current, { activeTeamId: "team" });
  assert.equal(a.value().adProfileResolved, false);
  const oldWatch = a.subscriptions.find(item => item.name === "authUser");
  oldWatch.next({ exists: () => true, data: () => ({ legalConsent: { minimumAgeConfirmed: true, minimumAge: 13 } }) });
  assert.equal(a.value().adProfileResolved, false);
  const oldAgeWatch = a.ageSubscriptions.at(-1);
  oldAgeWatch.next({ minimumAgeConfirmed: true, adultConfirmed: true });
  assert.equal(a.value().adProfileResolved, true); assert.equal(a.value().adMinimumAgeConfirmed, true);
  assert.equal(a.value().adAdultConfirmed, true);
  assert.equal(a.subscriptions.filter(item => item.name === "authUser").length, 1);
  a.addProfile("age-b", { activeTeamId: "other-team" });
  await a.changeUser({ uid: "age-b", emailVerified: true });
  assert.equal(a.value().adProfileResolved, false); assert.equal(a.value().adMinimumAgeConfirmed, false);
  oldWatch.next({ exists: () => true, data: () => ({ legalConsent: { minimumAgeConfirmed: true, minimumAge: 13 } }) });
  oldAgeWatch.next({ minimumAgeConfirmed: true, adultConfirmed: true });
  assert.equal(a.value().adProfileResolved, false);
  const latest = a.subscriptions.findLast(item => item.name === "authUser");
  latest.next({ exists: () => true, data: () => ({ legalConsent: { minimumAgeConfirmed: true, minimumAge: 12 } }) });
  a.ageSubscriptions.at(-1).next({ minimumAgeConfirmed: false, adultConfirmed: false });
  assert.equal(a.value().adProfileResolved, true); assert.equal(a.value().adMinimumAgeConfirmed, false);
  assert.equal(a.value().adAdultConfirmed, false);
  await a.changeUser(null); assert.equal(a.value().adProfileResolved, false); a.h.unmount();
});

test("slow initial reads cannot overwrite newer saved inputs or resurrect a removed registration", async () => {
  const slow = deferred(), storage = storageEnvironment(); storage.getItem = () => slow.promise;
  const store = createPendingRegistrationStore(storage), reading = store.read("a"), saving = store.save("a", input("member"));
  slow.resolve(null); await reading; await saving; assert.equal((await store.read("a")).inviteCode, "Ab12Cd");
  await store.remove("a"); assert.equal(storage.values.size, 0);
});

test("team selection reuses the account's age subscription and confirmed adulthood", async () => {
  const user = { uid: "age-team-user", emailVerified: true };
  const a = await authHarness(storageEnvironment(), user, { teamIds: ["a", "b"], activeTeamId: "a" });
  const age = a.ageSubscriptions.at(-1); age.next({ adultConfirmed: true, minimumAgeConfirmed: true });
  await a.value().selectTeam("a"); await a.value().selectTeam("b");
  assert.equal(a.value().adAdultConfirmed, true); assert.equal(a.value().adProfileResolved, true);
  assert.equal(a.ageSubscriptions.length, 1); assert.equal(age.stopped, false); a.h.unmount();
});

test("failed persistence is reported and never clears a saved recovery record", async () => {
  const storage = storageEnvironment(), store = createPendingRegistrationStore(storage);
  await store.save("a", input("member")); storage.removeItem = async () => { throw new Error("storage unavailable"); };
  await assert.rejects(store.remove("a"), /storage unavailable/); assert.equal((await store.read("a")).role, "member");
});

test("corrupt saved inputs cannot trigger a creation with a fresh ID on each retry", async () => {
  for (const raw of ["{broken", JSON.stringify(input("admin")), JSON.stringify({ role: "unexpected" })]) {
    const storage = storageEnvironment(new Map([["smartbukatsu:pending-registration:v1:a", raw]]));
    assert.equal(await createPendingRegistrationStore(storage).read("a"), null);
  }
});

async function authHarness(storage = storageEnvironment(), existing = null, profile = null, { fromCache = false } = {}) {
  const h = renderHarness(), calls = [], auth = { currentUser: null }; let callback, authEvent;
  const current = { uid: "synthetic", emailVerified: false, email: "synthetic@example.invalid",
    getIdToken: async force => { calls.push(["token", force]); if (env.tokenFailure) throw new Error("token offline"); } };
  const env = { h, calls, auth, storage, current, verifiedOnReload: false };
  const profiles = new Map(profile ? [[existing?.uid || current.uid, profile]] : []);
  const profileSnapshot = uid => ({ exists: () => profiles.has(uid), data: () => profiles.get(uid) });
  env.addProfile = (uid, data) => profiles.set(uid, data);
  const executeRegistration = async (...args) => { calls.push(["profile", ...args]);
    if (env.profileFailure) throw new Error("profile offline");
    profiles.set(args[0], { name: args[2], emailVerificationRequired: true }); };
  const saveTeam = kind => async (...args) => { calls.push([kind, ...args]);
    if (env.beforeSave) await env.beforeSave(); if (env.teamFailure) throw new Error("team offline");
    return { teamId: kind === "create" ? args[4]?.teamId || "new-team" : "joined-team" }; };
  const { AuthProvider } = load("src/AuthContext.js", { react: h.react,
    "./services/workspaceImageCache": { setWorkspaceCacheAccount: idle },
    "./hooks/useTeamInvitation": { completeTeamInvitation: (...args) => calls.push(["completedInvitation", ...args]) },
    "@react-native-async-storage/async-storage": { __esModule: true, default: storage },
    "./utils/pendingRegistration": { createPendingRegistrationStore },
    "./utils/registrationProfile": registrationProfile,
    "./firebase": { auth, db: "demo" },
    "firebase/auth": { onAuthStateChanged: (_auth, fn) => { callback = fn; return idle; },
      createUserWithEmailAndPassword: async () => { auth.currentUser = current; authEvent = callback(current); return { user: current }; },
      reload: async user => { calls.push(["reload"]); if (env.reloadWait) await env.reloadWait; user.emailVerified = env.verifiedOnReload; },
      sendEmailVerification: async () => { calls.push(["mail"]); if (env.mailFailure) throw new Error("mail offline"); },
      signOut: async () => { auth.currentUser = null; await callback(null); } },
    "firebase/firestore": { doc: (_db, name, uid, ...rest) => name === "teams" ? [uid, ...rest] : uid,
      getDoc: async uid => ({ ...profileSnapshot(uid), metadata: { fromCache } }),
      getDocFromServer: async uid => {
        if (Array.isArray(uid)) {
          calls.push(["serverMembership", ...uid]);
          if (env.checkMembership) return env.checkMembership();
          return { exists: () => true, data: () => ({ role: "admin" }) };
        }
        calls.push(["serverProfile", uid]);
        if (env.profileReadFailure) throw new Error("profile unavailable");
        return profileSnapshot(uid);
      },
      setDoc: async (uid, data) => { calls.push(["fallback", uid]); profiles.set(uid, data); }, serverTimestamp: () => "now" },
    "./services/notificationService": { unregisterPushTokenForCurrentDevice: idle, setPushRegistrationSession: idle },
    "./services/adAgeProfileService": { subscribeAdAgeProfile(uid, next) {
      const subscription = { uid, next, stopped: false };
      (env.ageSubscriptions ||= []).push(subscription);
      return () => { subscription.stopped = true; };
    } },
    "./services/firestoreSubscription": { measuredOnSnapshot: (name, ref, next, error) => {
      const subscription = { name, ref, next, error, stopped: false };
      (env.subscriptions ||= []).push(subscription);
      return () => { subscription.stopped = true; };
    } },
    "./services/firestoreService": { executeRegistration, saveRegistrationProfile: async (uid, name, legalConsent) => {
      if (!Object.values(legalConsent).every(Boolean)) throw new Error("利用条件");
      if (env.profileFailure) throw new Error("profile offline");
      profiles.set(uid, { name, emailVerificationRequired: true, legalConsent: { ...legalConsent, termsVersion: "v1", privacyPolicyVersion: "v1" } });
      calls.push(["completedProfile", uid, name]);
      return name;
    }, createRegistrationTeamIdentity: () => ({ teamId: "stable-team", teamInviteCode: "Ab12Cd" }),
      createTeam: saveTeam("create"), joinTeamWithInvite: saveTeam("join"), switchActiveTeam: async (_uid, teamId) => { calls.push(["switch", teamId]); } },
  }, "", {
    setTimeout: callback => { env.membershipTimeout = callback; return 1; },
    clearTimeout: () => { env.membershipTimeout = null; },
  });
  h.mount(() => AuthProvider({ children: null }));
  env.value = () => h.render().props.value;
  env.changeUser = async user => { auth.currentUser = user; await callback(user); h.render(); };
  env.signup = async role => { await env.value().signUp("synthetic@example.invalid", "synthetic-password", input(role)); await authEvent; h.render(); };
  await env.changeUser(existing); return env;
}

for (const role of ["member", "admin"]) test(`${role}: signup saves only profile/inputs and sends mail; verified confirmation alone saves the team`, async () => {
  const a = await authHarness(); await a.signup(role);
  assert.equal(a.calls.filter(c => ["join", "create"].includes(c[0])).length, 0);
  assert.equal(a.calls.find(c => c[0] === "profile").at(-1).deferTeam, true);
  assert.equal(a.value().emailVerificationPending, true); assert.equal(a.value().activeTeamId, null);
  assert.equal(await a.value().refreshEmailVerification(), false); assert.equal(a.calls.filter(c => c[0] === "token").length, 0);
  a.verifiedOnReload = true;
  assert.equal(await a.value().refreshEmailVerification(), true);
  assert.equal(a.value().emailVerificationPending, false); assert.equal(a.storage.values.size, 0);
  const kind = role === "admin" ? "create" : "join", operation = a.calls.find(c => c[0] === kind);
  assert.ok(operation); assert.ok(a.calls.findIndex(c => c[0] === "token") < a.calls.indexOf(operation));
  assert.equal(a.calls.filter(c => c[0] === "profile").length, 1);
  assert.equal(a.value().activeTeamId, role === "admin" ? "stable-team" : "joined-team");
  a.h.unmount();
});

test("verified login after a restart keeps the recovery screen until registration completes", async () => {
  const first = await authHarness(); await first.signup("admin"); first.h.unmount();
  const verified = { ...first.current, emailVerified: true };
  const next = await authHarness(first.storage, verified, { emailVerificationRequired: true }); next.verifiedOnReload = true;
  assert.equal(next.value().emailVerificationPending, true);
  await next.value().refreshEmailVerification(); assert.equal(next.value().emailVerificationPending, false);
  assert.equal(next.calls.find(c => c[0] === "create")[5].teamId, "stable-team"); next.h.unmount();
});

test("failed mail delivery leaves no team; a later confirmation can finish registration", async () => {
  const a = await authHarness(); a.mailFailure = true;
  await assert.rejects(a.signup("member"), /mail offline/);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 0); assert.equal(a.value().emailVerificationPending, true);
  a.mailFailure = false; await a.value().resendVerificationEmail(); a.verifiedOnReload = true;
  await a.value().refreshEmailVerification(); assert.equal(a.calls.filter(c => c[0] === "join").length, 1); a.h.unmount();
});

test("profile failure can recover from saved consent/inputs before attempting a team save", async () => {
  const a = await authHarness(); a.profileFailure = true;
  await assert.rejects(a.signup("member"), /profile offline/); assert.equal(a.calls.filter(c => c[0] === "mail").length, 0);
  a.profileFailure = false; a.verifiedOnReload = true; await a.value().refreshEmailVerification();
  assert.equal(a.calls.filter(c => c[0] === "profile").length, 2);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 1); a.h.unmount();
});

test("token and team failures preserve pending inputs and block entry until a successful retry", async () => {
  const a = await authHarness(); await a.signup("admin"); a.verifiedOnReload = true; a.tokenFailure = true;
  await assert.rejects(a.value().refreshEmailVerification(), /token offline/);
  assert.equal(a.calls.filter(c => c[0] === "create").length, 0); assert.equal(a.value().emailVerificationPending, true);
  a.tokenFailure = false; a.teamFailure = true;
  await assert.rejects(a.value().refreshEmailVerification(), /team offline/); assert.equal(a.storage.values.size, 1);
  assert.equal(a.value().emailVerificationPending, true);
  a.teamFailure = false; await a.value().refreshEmailVerification();
  const attempts = a.calls.filter(c => c[0] === "create"); assert.equal(attempts[0][5].teamId, attempts[1][5].teamId); a.h.unmount();
});

test("double confirmation shares one operation and logout during reload prevents all team writes", async () => {
  const a = await authHarness(); await a.signup("member"); a.verifiedOnReload = true;
  const hold = deferred(); a.beforeSave = () => hold.promise;
  const first = a.value().refreshEmailVerification(), second = a.value().refreshEmailVerification(); assert.equal(first, second);
  await tick(); assert.equal(a.calls.filter(c => c[0] === "join").length, 1); hold.resolve(); await first;
  assert.equal(a.value().emailVerificationPending, false); a.h.unmount();
  const b = await authHarness(); await b.signup("admin"); b.verifiedOnReload = true; const wait = deferred(); b.reloadWait = wait.promise;
  const refreshing = b.value().refreshEmailVerification(); await b.changeUser(null); wait.resolve();
  await assert.rejects(refreshing, /ログイン状態/); assert.equal(b.calls.filter(c => c[0] === "create").length, 0); assert.equal(b.value().user, null); b.h.unmount();
});

test("legacy unverified users may select existing teams but new membership operations require verification", async () => {
  const user = { uid: "legacy", emailVerified: false }, a = await authHarness(storageEnvironment(), user, { emailVerificationRequired: false });
  assert.equal(a.value().emailVerificationPending, false); await a.value().selectTeam("existing");
  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"), /メールアドレス/);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 0); assert.equal(a.value().emailVerificationPending, true); a.h.unmount();
});

function emitProfile(a, data) {
  a.subscriptions.findLast(s => s.name === "authUser" && !s.stopped).next({ exists: () => true, data: () => data });
  a.h.render();
}

test("verified existing users retain access during storage read failure, but new joins wait for recovery", async () => {
  const storage = storageEnvironment();
  const read = storage.getItem;
  storage.getItem = async () => { throw new Error("Synthetic storage read failure"); };
  const user = { uid: "legacy", emailVerified: true }, profile = { activeTeamId: "existing", teamIds: ["existing"], emailVerificationRequired: false };
  const a = await authHarness(storage, user, profile);
  emitProfile(a, profile);
  assert.equal(a.value().emailVerificationPending, false);
  assert.equal(a.value().activeTeamId, "existing");
  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"), /登録情報/);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 0);
  assert.equal(a.value().emailVerificationPending, false);
  await a.value().selectTeam("existing");
  storage.getItem = read;
  await a.value().joinAndSelectTeam("Ab12Cd", "Synthetic");
  assert.equal(a.calls.filter(c => c[0] === "join").length, 1);
  a.h.unmount();
});

test("storage recovery restores a saved registration before allowing another team operation", async () => {
  const storage = storageEnvironment();
  await createPendingRegistrationStore(storage).save("legacy", { ...input("admin"), teamId: "original-registration", teamInviteCode: "Ax12bc", profileSaved: true });
  const read = storage.getItem;
  storage.getItem = async () => { throw new Error("Synthetic storage read failure"); };
  const user = { uid: "legacy", emailVerified: true }, profile = { activeTeamId: "existing", teamIds: ["existing"], emailVerificationRequired: true };
  const a = await authHarness(storage, user, profile); emitProfile(a, profile);
  assert.equal(a.value().emailVerificationPending, false);
  storage.getItem = read;
  await assert.rejects(a.value().createAndSelectTeam("New team", "Synthetic", input("admin").sport), /登録/);
  assert.equal(a.calls.filter(c => c[0] === "create").length, 0);
  assert.equal(a.value().pendingRegistration.teamId, "original-registration");
  assert.equal(a.value().emailVerificationPending, true);
  a.h.unmount();
});

test("mail confirmation completes only the invitation in the recovered draft after a successful join", async () => {
  const storage = storageEnvironment();
  const user = { uid: "synthetic", emailVerified: false, getIdToken: async () => {} };
  await createPendingRegistrationStore(storage).save(user.uid, { ...input("member"), profileSaved: true });
  const read = storage.getItem;
  storage.getItem = async () => { throw new Error("storage unavailable"); };
  const a = await authHarness(storage, user, { name: "Synthetic", emailVerificationRequired: true });
  assert.equal(a.value().pendingRegistration, null);
  storage.getItem = read;
  a.verifiedOnReload = true;
  a.teamFailure = true;
  await assert.rejects(a.value().refreshEmailVerification(), /team offline/);
  assert.equal(a.calls.some(([type]) => type === "completedInvitation"), false);

  a.teamFailure = false;
  assert.equal(await a.value().refreshEmailVerification(), true);
  assert.deepEqual(a.calls.filter(([type]) => type === "completedInvitation"),
    [["completedInvitation", "invite-1", "Ab12Cd"]]);
  assert.equal(a.value().pendingRegistration, null);
  a.h.unmount();
});

test("storage recovery keeps blocking both team operations until the server checks the profile", async () => {
  const storage = storageEnvironment();
  const read = storage.getItem;
  storage.getItem = async () => { throw new Error("storage unavailable"); };
  const user = { uid: "social", emailVerified: true, providerData: [{ providerId: "google.com" }] };
  const a = await authHarness(storage, user, { name: "Synthetic", emailVerificationRequired: true });
  storage.getItem = read;
  a.profileReadFailure = true;

  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"), /profile unavailable/);
  await assert.rejects(a.value().createAndSelectTeam("Synthetic team", "Synthetic", input("admin").sport), /profile unavailable/);
  assert.equal(a.calls.filter(([type]) => type === "serverProfile").length, 2);
  assert.equal(a.calls.filter(([type]) => type === "join" || type === "create").length, 0);

  a.profileReadFailure = false;
  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"), /初回登録/);
  assert.equal(a.value().registrationProfile.status, "required");
  await a.value().completeRegistrationProfile("Synthetic", consent);
  await a.value().joinAndSelectTeam("Ab12Cd", "Synthetic");
  assert.equal(a.calls.filter(([type]) => type === "join").length, 1);
  a.h.unmount();
});

test("a cached profile alone cannot finish registration recovery", async () => {
  const user = { uid: "legacy", emailVerified: true };
  const profile = { name: "Synthetic", activeTeamId: "existing", teamIds: ["existing"] };
  const a = await authHarness(storageEnvironment(), user, profile, { fromCache: true });
  emitProfile(a, profile);
  await a.value().selectTeam("existing");
  a.profileReadFailure = true;
  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"), /profile unavailable/);
  assert.equal(a.calls.filter(([type]) => type === "join").length, 0);
  a.profileReadFailure = false;
  await a.value().joinAndSelectTeam("Ab12Cd", "Synthetic");
  assert.equal(a.calls.filter(([type]) => type === "join").length, 1);
  a.h.unmount();
});

test("storage failure never bypasses verification or releases a user without a team into registration", async () => {
  for (const [verified, required, hasTeam, pending] of [[false, false, true, false], [false, true, true, true], [true, false, false, true]]) {
    const storage = storageEnvironment(); storage.getItem = async () => { throw new Error("Synthetic storage read failure"); };
    const profile = { emailVerificationRequired: required, ...(hasTeam ? { activeTeamId: "existing", teamIds: ["existing"] } : {}) };
    const a = await authHarness(storage, { uid: "legacy", emailVerified: verified }, profile); emitProfile(a, profile);
    assert.equal(a.value().emailVerificationPending, pending);
    await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"));
    assert.equal(a.calls.filter(c => c[0] === "join").length, 0);
    a.h.unmount();
  }
});

test("late storage recovery for a previous account cannot start a team save or restore its draft", async () => {
  const storage = storageEnvironment(); storage.getItem = async () => { throw new Error("Synthetic storage read failure"); };
  const profile = { activeTeamId: "existing", teamIds: ["existing"], emailVerificationRequired: false };
  const a = await authHarness(storage, { uid: "legacy", emailVerified: true }, profile); emitProfile(a, profile);
  const wait = deferred(); storage.getItem = () => wait.promise;
  const joining = a.value().joinAndSelectTeam("Ab12Cd", "Synthetic"); await tick();
  await a.changeUser(null); wait.resolve(null);
  await assert.rejects(joining, /ログイン状態/);
  assert.equal(a.value().user, null); assert.equal(a.value().pendingRegistration, null);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 0); a.h.unmount();
});

test("registration retry clears membership revocation only after a successful save", async () => {
  const a = await authHarness(); await a.signup("member"); a.verifiedOnReload = true;
  const remove = a.storage.removeItem; a.storage.removeItem = async () => { throw new Error("Synthetic cleanup failure"); };
  await assert.rejects(a.value().refreshEmailVerification(), /cleanup/);
  emitProfile(a, { activeTeamId: "joined-team", teamIds: ["joined-team"], emailVerificationRequired: true });
  a.subscriptions.findLast(s => s.name === "authMembership" && !s.stopped).next({ exists: () => false }); a.h.render();
  assert.equal(a.value().teamSelectionRequired, true);
  a.storage.removeItem = remove; a.teamFailure = true;
  await assert.rejects(a.value().refreshEmailVerification(), /team offline/);
  assert.equal(a.value().teamSelectionRequired, true);
  a.teamFailure = false; await a.value().refreshEmailVerification();
  assert.equal(a.value().activeTeamId, "joined-team");
  assert.equal(a.value().emailVerificationPending, false);
  assert.equal(a.value().teamSelectionRequired, false); a.h.unmount();
});

test("storage failure preserves consent and permits verified team details to be re-entered", async () => {
  const storage = storageEnvironment(); storage.setItem = async () => { throw new Error("storage unavailable"); };
  const a = await authHarness(storage);
  await assert.rejects(a.signup("member"), /端末に保存できません/);
  assert.equal(a.calls.filter(c => c[0] === "profile").length, 1);
  assert.equal(a.calls.filter(c => c[0] === "join").length, 0);
  a.verifiedOnReload = true; await a.value().refreshEmailVerification();
  assert.equal(a.value().emailVerificationPending, false); assert.equal(a.calls.filter(c => c[0] === "join").length, 0); a.h.unmount();
});

test("unverified users cannot skip registration; a failed verified join can return to team input without joining", async () => {
  const a = await authHarness(); await a.signup("member");
  await assert.rejects(a.value().restartTeamRegistration(), /先にメール/);
  a.verifiedOnReload = true; a.teamFailure = true;
  await assert.rejects(a.value().refreshEmailVerification(), /team offline/);
  assert.equal(a.value().isEmailVerified, true); assert.equal(a.value().emailVerificationPending, true);
  await a.value().restartTeamRegistration();
  assert.equal(a.value().emailVerificationPending, false); assert.equal(a.value().activeTeamId, null);
  assert.equal(a.storage.values.size, 0); assert.equal(a.calls.filter(c => c[0] === "join").length, 1); a.h.unmount();
});

test("failed local cleanup keeps the completed registration retryable with its original team ID", async () => {
  const a = await authHarness(); await a.signup("admin"); a.verifiedOnReload = true;
  const remove = a.storage.removeItem; a.storage.removeItem = async () => { throw new Error("cleanup unavailable"); };
  await assert.rejects(a.value().refreshEmailVerification(), /cleanup unavailable/);
  assert.equal(a.value().emailVerificationPending, true); assert.equal(a.storage.values.size, 1);
  await assert.rejects(a.value().restartTeamRegistration(), /作成済み/);
  a.storage.removeItem = remove; await a.value().refreshEmailVerification();
  const writes = a.calls.filter(c => c[0] === "create");
  assert.equal(writes.length, 1);
  assert.equal(a.value().activeTeamId, writes[0][5].teamId);
  assert.equal(a.value().emailVerificationPending, false); a.h.unmount();
});

test("initial creation waits for server membership and retries only that read after a timeout", async () => {
  const a = await authHarness();
  await a.signup("admin");
  a.verifiedOnReload = true;
  const pending = deferred();
  a.checkMembership = () => pending.promise;
  const creating = a.value().refreshEmailVerification();
  await tick();
  const profileListener = a.subscriptions.find(sub => sub.name === "authUser");
  const profile = { activeTeamId: "stable-team", teamIds: ["stable-team"] };
  profileListener.next({ exists: () => true, data: () => profile, metadata: { hasPendingWrites: true } });
  assert.equal(a.value().activeTeamId, null);
  assert.equal(a.value().emailVerificationPending, true);
  assert.equal(a.value().createdTeamAccess.status, "checking");
  assert.equal(a.subscriptions.some(sub => sub.name === "authMembership"), false);
  a.membershipTimeout();
  await creating;
  assert.equal(a.value().emailVerificationPending, false);
  assert.equal(a.value().createdTeamAccess.status, "retry");

  a.checkMembership = () => ({ exists: () => true, data: () => ({ role: "admin" }) });
  assert.equal((await a.value().retryCreatedTeam()).status, "ready");
  assert.equal(a.value().activeTeamId, "stable-team");
  assert.equal(a.value().teamSelectionRequired, false);
  assert.equal(a.calls.filter(call => call[0] === "create").length, 1);
  pending.resolve({ exists: () => false });
  await tick();
  assert.equal(a.value().activeTeamId, "stable-team");
  const checks = a.calls.filter(call => call[0] === "serverMembership");
  assert.deepEqual(checks, [
    ["serverMembership", "stable-team", "members", "synthetic"],
    ["serverMembership", "stable-team", "members", "synthetic"],
  ]);

  // Delayed profile and cache snapshots cannot undo a confirmed selection.
  profileListener.next({ exists: () => true, data: () => ({}), metadata: { hasPendingWrites: true } });
  assert.equal(a.value().activeTeamId, "stable-team");
  emitProfile(a, profile);
  profileListener.next({ exists: () => true, data: () => ({}), metadata: { fromCache: true } });
  assert.equal(a.value().activeTeamId, "stable-team");
  const member = a.subscriptions.findLast(sub => sub.name === "authMembership");
  member.next({ exists: () => false, metadata: { fromCache: true } });
  assert.equal(a.value().activeTeamId, "stable-team");
  member.next({ exists: () => false, metadata: { fromCache: false } });
  assert.equal(a.value().activeTeamId, null);
  assert.equal(a.value().teamSelectionRequired, true);
  a.h.unmount();
});

test("server permission denial after creation returns to team selection", async () => {
  const a = await authHarness();
  await a.signup("admin");
  a.verifiedOnReload = true;
  a.checkMembership = () => { throw Object.assign(new Error("denied"), { code: "permission-denied" }); };
  await a.value().refreshEmailVerification();
  emitProfile(a, { activeTeamId: "stable-team", teamIds: ["stable-team"] });
  assert.equal(a.value().activeTeamId, null);
  assert.equal(a.value().createdTeamAccess.status, "denied");
  assert.equal(a.value().emailVerificationPending, false);
  assert.equal(a.value().teamSelectionRequired, true);
  const restarted = await authHarness(a.storage, a.current, {
    activeTeamId: "stable-team", teamIds: ["stable-team"], emailVerificationRequired: true,
  });
  emitProfile(restarted, { activeTeamId: "stable-team", teamIds: ["stable-team"], emailVerificationRequired: true });
  assert.equal(restarted.value().emailVerificationPending, false);
  assert.equal(restarted.value().activeTeamMembershipPending, true);
  const member = restarted.subscriptions.findLast(sub => sub.name === "authMembership");
  member.error({ code: "permission-denied" });
  assert.equal(restarted.value().activeTeamId, null);
  assert.equal(restarted.value().teamSelectionRequired, true);
  assert.equal(restarted.calls.some(call => call[0] === "create"), false);
  restarted.h.unmount();
  a.h.unmount();
});

test("creation from team management can reopen the saved team without a second save or switch", async () => {
  const owner = { uid: "owner", emailVerified: true };
  const profile = { activeTeamId: "old-team", teamIds: ["old-team"] };
  const a = await authHarness(storageEnvironment(), owner, profile);
  emitProfile(a, profile);
  a.checkMembership = () => { throw new Error("offline"); };
  const result = await a.value().createAndSelectTeam("Synthetic team", "Owner", input("admin").sport);
  assert.equal(result.status, "retry");
  assert.equal(a.value().activeTeamId, "old-team");
  assert.equal(a.value().createdTeamAccess.teamId, "new-team");
  await assert.rejects(a.value().createAndSelectTeam("Synthetic team", "Owner", input("admin").sport), /作成済み/);

  a.checkMembership = () => ({ exists: () => true, data: () => ({ role: "admin" }) });
  await a.value().retryCreatedTeam();
  assert.equal(a.value().activeTeamId, "new-team");
  assert.equal(a.value().createdTeamAccess, null);
  assert.equal(a.calls.filter(call => call[0] === "create").length, 1);
  assert.equal(a.calls.filter(call => call[0] === "switch").length, 0);
  a.h.unmount();
});

for (const os of ["android", "ios"]) test(`${os}: confirmation screen reports a join failure and offers a retry`, async () => {
  const h = renderHarness(), alerts = []; let fails = true, verified = false, refreshes = 0;
  const native = Object.fromEntries(["ActivityIndicator", "Text", "View", "TouchableOpacity"].map(name => [name, name]));
  native.StyleSheet = { create: value => value }; native.Alert = { alert: (...args) => alerts.push(args) };
  const Screen = load("src/screens/EmailVerificationScreen.js", { react: h.react, "react-native": native,
    "../components/AccountDeletionAction": { __esModule: true, default: "AccountDeletionAction" },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" },
    "../AuthContext": { useAuth: () => ({ user: { email: "synthetic@example.invalid" }, isEmailVerified: verified,
      pendingRegistration: { ...input("member"), invitationId: "original-invitation" },
      refreshEmailVerification: async () => { refreshes++; if (fails) throw new Error("Synthetic invalid invitation"); return true; },
      restartTeamRegistration: async () => {}, resendVerificationEmail: idle, signOut: idle }) },
  }).default;
  h.mount(() => Screen());
  const button = label => h.find(n => n.type === "TouchableOpacity" && h.text(n) === label);
  await button("確認状態を再取得").props.onPress(); h.render(); assert.match(alerts.at(-1)[1], /invalid invitation/);
  verified = true; h.update(); assert.ok(button("チーム情報を入力し直す"));
  fails = false; await button("登録を完了").props.onPress(); h.render(); assert.equal(refreshes, 2); h.unmount();
});

function teamEnvironment() {
  const data = new Map(), stats = { reads: 0, calls: 0, commits: 0 }, auth = { currentUser: { uid: "synthetic", emailVerified: true } };
  const reference = path => ({ path, id: path.split("/").at(-1) });
  const sdk = { collection: (_db, ...segments) => reference(segments.join("/")),
    doc: (base, ...segments) => segments.length ? reference(segments.join("/")) : reference(base.path + "/Ax12bcSynthetic"),
    serverTimestamp: () => "now", arrayUnion: (...values) => ({ union: values }),
    getDoc: async ref => { stats.reads++; return { exists: () => data.has(ref.path), data: () => data.get(ref.path) }; },
    setDoc: async () => assert.fail("team creation must be atomic"),
    writeBatch: () => { const writes = []; return { set: (...args) => writes.push(args), commit: async () => {
      if (stats.failBefore) throw new Error("batch offline");
      stats.beforeCommit?.(); stats.beforeCommit = null;
      for (const [ref, fields, options] of writes) {
        const value = { ...(options?.merge ? data.get(ref.path) : {}), ...fields };
        if (fields.teamIds?.union) value.teamIds = [...new Set([...(data.get(ref.path)?.teamIds || []), ...fields.teamIds.union])];
        data.set(ref.path, value);
      }
      stats.commits++; if (stats.lostResponse) { stats.lostResponse = false; throw new Error("response lost"); }
    } }; },
  };
  const service = loadTeamService("demo", sdk, auth, () => async () => { stats.calls++; return { data: { teamId: "joined" } }; });
  return { data, stats, auth, sdk, service };
}

test("service guards reject unverified users before any Firestore read/write or callable invocation", async () => {
  const a = teamEnvironment(); a.auth.currentUser.emailVerified = false;
  await assert.rejects(a.service.createTeam("synthetic", "Synthetic", "User", input("admin").sport), e => e.code === "auth/email-not-verified");
  await assert.rejects(a.service.joinTeamWithInvite("synthetic", "Ab12Cd"), e => e.code === "auth/email-not-verified");
  assert.equal(a.stats.reads, 0); assert.equal(a.stats.calls, 0); assert.equal(a.data.size, 0);
});

test("account deletion forwards the native client ID for iOS Apple reauthentication", async () => {
  const user = { uid: "synthetic", getIdToken: async force => assert.equal(force, true) };
  const calls = [];
  const service = loadTeamService("demo", {}, { currentUser: user }, (_functions, name) => async data => {
    calls.push({ name, data });
    return { data: { deleted: true } };
  });
  const proof = { appleAuthorizationCode: "synthetic-code", applePlatform: "ios", appleIosClientId: "com.sharprise.smartbukatsu.dev" };
  await service.deleteCurrentUserAccount(user, proof);
  await service.deleteCurrentUserAccount(user, { ...proof, applePlatform: "android" });
  assert.deepEqual(calls, [
    { name: "deleteUserAccount", data: { expectedUid: user.uid, ...proof } },
    { name: "deleteUserAccount", data: { expectedUid: user.uid, appleAuthorizationCode: "synthetic-code", applePlatform: "android" } },
  ]);
});

test("a failed atomic team save creates nothing; retry after a lost response returns the same team without rewriting", async () => {
  const a = teamEnvironment(), identity = { teamId: "stable-team", teamInviteCode: "Ab12Cd" }, sport = input("admin").sport;
  a.stats.failBefore = true; await assert.rejects(a.service.createTeam("synthetic", "Synthetic", "User", sport, identity), /batch offline/);
  assert.equal(a.data.size, 0); a.stats.failBefore = false; a.stats.lostResponse = true;
  await assert.rejects(a.service.createTeam("synthetic", "Synthetic", "User", sport, identity), /response lost/);
  assert.equal(a.data.size, 4); assert.equal(a.data.get("teams/stable-team/members/synthetic").role, "admin");
  const result = await a.service.createTeam("synthetic", "Synthetic", "User", sport, identity);
  assert.equal(result.teamId, "stable-team"); assert.equal(a.stats.commits, 1); assert.equal(a.data.size, 4);
});

test("team creation preserves legacy activeTeamId and incomplete membership arrays without another read", async () => {
  for (const teamIds of [undefined, [], ["another-team"]]) {
    const a = teamEnvironment();
    a.data.set("users/synthetic", { activeTeamId: "legacy-team", ...(teamIds ? { teamIds } : {}) });
    for (const id of ["legacy-team", "another-team"]) {
      a.data.set(`teams/${id}`, { name: id, createdBy: "synthetic" });
      a.data.set(`teams/${id}/members/synthetic`, { role: "admin" });
    }
    await a.service.createTeam("synthetic", "Synthetic new", "User", input("admin").sport, { teamId: "new-team", teamInviteCode: "Ne12ab" });
    assert.deepEqual(a.data.get("users/synthetic").teamIds, [...(teamIds || []), "legacy-team", "new-team"]);
    assert.equal(a.data.get("users/synthetic").activeTeamId, "new-team");
    assert.equal(a.stats.reads, 2 + 2 * (teamIds?.length ? 2 : 1));
  }
});

test("normalizing legacy IDs does not overwrite another concurrently remembered membership", async () => {
  const a = teamEnvironment();
  a.data.set("users/synthetic", { activeTeamId: "legacy-team" });
  a.data.set("teams/legacy-team", { name: "Synthetic legacy", createdBy: "synthetic" });
  a.data.set("teams/legacy-team/members/synthetic", { role: "admin" });
  a.stats.beforeCommit = () => a.data.set("users/synthetic", { activeTeamId: "concurrent-team", teamIds: ["concurrent-team"] });
  await a.service.createTeam("synthetic", "Synthetic new", "User", input("admin").sport, { teamId: "new-team", teamInviteCode: "Ne12ab" });
  assert.deepEqual(a.data.get("users/synthetic").teamIds, ["concurrent-team", "legacy-team", "new-team"]);
  assert.equal(a.stats.reads, 4);
});

test("deferred registration writes consent/profile only; existing immediate callers also cannot save an unverified team", async () => {
  const a = teamEnvironment(), profiles = [];
  a.sdk.runTransaction = (_db, write) => write({ get: a.sdk.getDoc, set: (ref, update, options) => {
    profiles.push([ref, update, options]); a.data.set(ref.path, { ...a.data.get(ref.path), ...update });
  } });
  const service = loadTeamService("demo", a.sdk, a.auth);
  a.auth.currentUser.emailVerified = false;
  const result = await service.executeRegistration("synthetic", "admin", "User", "Team", "", { legalConsent: consent, deferTeam: true });
  assert.equal(result.type, "pending"); assert.equal(profiles.length, 1); assert.equal(a.data.size, 1);
  assert.equal(profiles[0][1].legalConsent.termsVersion, "synthetic-terms");
  assert.equal(profiles[0][1].legalConsent.privacyPolicyVersion, "synthetic-privacy");
  a.data.get("users/synthetic").teamIds = ["existing-team"];
  assert.equal(await service.saveRegistrationProfile("synthetic", "Another name", consent), "User");
  assert.equal(profiles.length, 1);
  assert.deepEqual(a.data.get("users/synthetic").teamIds, ["existing-team"]);
  await assert.rejects(service.executeRegistration("synthetic", "member", "User", "", "Ab12Cd", { legalConsent: {} }), /利用条件/);
});

test("verified Google user resumes an absent profile, confirms consent once and uses the existing team flow", async () => {
  const user = { uid: "new-google", emailVerified: true, providerData: [{ providerId: "google.com" }] };
  const a = await authHarness(storageEnvironment(), user);
  assert.equal(a.value().registrationProfile.status, "required");
  await assert.rejects(a.value().joinAndSelectTeam("Ab12Cd", "User"), /初回登録/);
  await assert.rejects(a.value().completeRegistrationProfile("User", { ...consent, termsAccepted: false }), /利用条件/);
  a.profileFailure = true;
  await assert.rejects(a.value().completeRegistrationProfile("User", consent), /profile offline/);
  assert.equal(a.value().registrationProfile.status, "required");
  a.profileFailure = false;
  await a.value().completeRegistrationProfile("User", consent);
  assert.equal(a.value().registrationProfile, null);
  assert.equal(a.value().emailVerificationPending, false);
  await a.changeUser(null);
  await a.changeUser(user);
  assert.equal(a.value().registrationProfile, null);
  assert.equal(a.calls.some(call => call[0] === "mail"), false);
  await a.value().joinAndSelectTeam("Ab12Cd", "User");
  assert.equal(a.value().activeTeamId, "joined-team");
  a.h.unmount();
});

test("legacy members keep their teams after linking; missing email and Apple profiles are recovered", async () => {
  for (const providerId of ["password", "apple.com"]) {
    const user = { uid: "interrupted", emailVerified: false, providerData: [{ providerId }] };
    const a = await authHarness(storageEnvironment(), user);
    assert.equal(a.value().registrationProfile.status, "required");
    await a.value().completeRegistrationProfile("User", consent);
    assert.equal(a.value().emailVerificationPending, true);
    assert.equal(a.calls.filter(call => call[0] === "mail").length, 1);
    a.h.unmount();
  }
  const legacy = await authHarness(storageEnvironment(), { uid: "legacy", emailVerified: true, providerData: [{ providerId: "google.com" }] }, { activeTeamId: "legacy-team" });
  assert.equal(legacy.value().registrationProfile, null);
  legacy.h.unmount();
});

test("callable rejects missing or unverified authentication before starting a transaction", async () => {
  let reads = 0; const handler = loadJoinHandler({ runTransaction: () => { reads++; throw new Error("should not run"); } }, {});
  await assert.rejects(handler({ data: {} }), { code: "unauthenticated" });
  for (const token of [{}, { email_verified: false }, { email_verified: "true" }]) {
    await assert.rejects(handler({ auth: { uid: "synthetic", token }, data: { inviteCode: "Ab12Cd" } }), { code: "failed-precondition" });
  }
  assert.equal(reads, 0);
  await assert.rejects(handler({ auth: { uid: "synthetic", token: { email_verified: true } }, data: { inviteCode: "" } }), { code: "invalid-argument" });
});
