const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const sdk = require("firebase/firestore"), { initializeApp, deleteApp } = require("firebase/app");
const fr = require("node:module").createRequire(path.join(__dirname, "../../functions/package.json"));
const adminApp = fr("firebase-admin/app"), admin = fr("firebase-admin/firestore");
const { loadTeamService, loadJoinHandler } = require("../../scripts/emailVerificationTestHarness.cjs");
const projectId = "demo-loading-optimization", host = "127.0.0.1:8189";
if (process.env.FIRESTORE_EMULATOR_HOST !== host || process.env.GCLOUD_PROJECT !== projectId) throw new Error("Use the dedicated local demo emulator.");

test("email verification: real Rules, atomic team creation and existing participation transaction", async t => {
  const currentRules = fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8");
  const response = await fetch(`http://${host}/emulator/v1/projects/${projectId}:securityRules`, { method: "PUT",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: { files: [
      { name: "firestore.rules", content: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }] } }) });
  assert.equal(response.ok, true, await response.text());
  const serverApp = adminApp.initializeApp({ projectId }, "email-verification"), db = admin.getFirestore(serverApp), clients = [];
  const client = (uid, verified, firebase) => {
    const app = initializeApp({ projectId, apiKey: "emulator-only", appId: "emulator-only" }, `verification-${uid}-${clients.length}`);
    const value = sdk.getFirestore(app), token = { sub: uid, ...(verified === undefined ? {} : { email_verified: verified }),
      ...(firebase ? { firebase } : {}) };
    sdk.connectFirestoreEmulator(value, "127.0.0.1", 8189, { mockUserToken: token }); clients.push({ app, db: value }); return value;
  };
  const denied = promise => assert.rejects(promise, error => error.code === "permission-denied");
  const sport = { category: "sports", name: "soccer" }, identity = { teamId: "verification-created-team", teamInviteCode: "Ax12bc" };
  try {
    await t.test("pre-batch creator lookup rejects new registration; getAfter permits retrying the same registration", async () => {
      const afterLookup = "getAfter(/databases/$(database)/documents/teams/$(teamId)).data.createdBy";
      assert.ok(currentRules.includes(afterLookup));
      const beforeLookup = "get(/databases/$(database)/documents/teams/$(teamId)).data.createdBy";
      const oldRules = process.env.SMARTBUKATSU_COMPATIBILITY_RULES
        ? fs.readFileSync(process.env.SMARTBUKATSU_COMPATIBILITY_RULES, "utf8")
        : currentRules.replace(afterLookup, beforeLookup);
      assert.equal(oldRules.split(beforeLookup).length - 1, 2);
      // Only the first occurrence is the creator check for member creation;
      // the second belongs to existing-member updates and stays unchanged.
      const compatibleRules = oldRules.replace(beforeLookup, afterLookup);
      const applyRules = async source => {
        const result = await fetch(`http://${host}/emulator/v1/projects/${projectId}:securityRules`, { method: "PUT",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: source }] } }) });
        assert.equal(result.ok, true, await result.text());
      };
      const value = client("compatibility-owner", true), stable = { teamId: "compatibility-new-team", teamInviteCode: "Cp12ab" };
      await db.doc("users/compatibility-owner").set({ name: "Synthetic new owner", teamIds: [], emailVerificationRequired: true });
      const service = loadTeamService(value, sdk, { currentUser: { uid: "compatibility-owner", emailVerified: true } });
      try {
        await applyRules(oldRules);
        await denied(service.createTeam("compatibility-owner", "Synthetic team", "Synthetic owner", sport, stable));
        for (const location of ["teams/compatibility-new-team", "teams/compatibility-new-team/members/compatibility-owner", "invites/Cp12ab"]) {
          assert.equal((await db.doc(location).get()).exists, false);
        }
        assert.deepEqual((await db.doc("users/compatibility-owner").get()).data().teamIds, []);
        await applyRules(compatibleRules);
        const result = await service.createTeam("compatibility-owner", "Synthetic team", "Synthetic owner", sport, stable);
        assert.equal(result.teamId, stable.teamId);
        assert.equal((await service.getUserTeams("compatibility-owner"))[0].id, stable.teamId);
      } finally { await applyRules(currentRules); }
    });
    await db.doc("teams/verification-existing").set({ createdBy: "original-owner", name: "Synthetic existing" });
    await db.doc("invites/Ab12Cd").set({ teamId: "verification-existing", active: true, createdBy: "original-owner" });
    const unverified = client("unverified", false), verified = client("verified", true), missing = client("missing-claim");
    await t.test("unverified and missing-claim clients cannot create a team, invitation or direct membership", async () => {
      for (const [uid, value] of [["unverified", unverified], ["missing-claim", missing]]) {
        await sdk.setDoc(sdk.doc(value, "users", uid), { name: "Synthetic", emailVerificationRequired: false });
        await denied(sdk.setDoc(sdk.doc(value, "teams", `verification-denied-${uid}`), { createdBy: uid }));
        await denied(sdk.setDoc(sdk.doc(value, "invites", uid === "unverified" ? "Un12ab" : "Mi12ab"), { createdBy: uid, teamId: "verification-existing" }));
        await denied(sdk.setDoc(sdk.doc(value, "teams", "verification-existing", "members", uid), { role: "member", inviteCode: "Ab12Cd" }));
        assert.equal((await db.doc(`teams/verification-existing/members/${uid}`).get()).exists, false);
        assert.equal((await db.doc(`teams/verification-denied-${uid}`).get()).exists, false);
      }
    });
    await t.test("verified creation commits all four documents and preserves other membership IDs", async () => {
      await db.doc("users/verified").set({ teamIds: [], name: "Synthetic", legalConsent: { termsVersion: "synthetic" } });
      const service = loadTeamService(verified, sdk, { currentUser: { uid: "verified", emailVerified: true } });
      const result = await service.createTeam("verified", "Synthetic team", "Synthetic user", sport, identity);
      assert.equal(result.teamId, identity.teamId);
      assert.equal((await db.doc(`teams/${identity.teamId}/members/verified`).get()).data().role, "admin");
      assert.equal((await db.doc(`invites/${identity.teamInviteCode}`).get()).data().teamId, identity.teamId);
      const user = (await db.doc("users/verified").get()).data(); assert.deepEqual(user.teamIds, [identity.teamId]);
      assert.equal(user.legalConsent.termsVersion, "synthetic");
    });
    await t.test("retrying completed creation does not rewrite timestamps or add another team", async () => {
      const before = await db.doc(`teams/${identity.teamId}`).get();
      const service = loadTeamService(verified, sdk, { currentUser: { uid: "verified", emailVerified: true } });
      await service.createTeam("verified", "Synthetic team", "Synthetic user", sport, identity);
      const after = await db.doc(`teams/${identity.teamId}`).get(); assert.equal(before.updateTime.toMillis(), after.updateTime.toMillis());
      assert.equal((await db.doc("users/verified").get()).data().teamIds.length, 1);
    });
    await t.test("creation keeps legacy active-team-only memberships and incomplete arrays selectable", async () => {
      const value = client("legacy-owner", true);
      await db.doc("teams/verification-legacy").set({ createdBy: "legacy-owner", name: "Synthetic legacy" });
      await db.doc("teams/verification-legacy/members/legacy-owner").set({ role: "admin" });
      await db.doc("teams/verification-existing/members/legacy-owner").set({ role: "member" });
      const service = loadTeamService(value, sdk, { currentUser: { uid: "legacy-owner", emailVerified: true } });
      const cases = [undefined, [], ["verification-existing"]];
      for (let i = 0; i < cases.length; i++) {
        const teamIds = cases[i], teamId = `verification-legacy-created-${i}`;
        await db.doc("users/legacy-owner").set({ activeTeamId: "verification-legacy", ...(teamIds ? { teamIds } : {}) });
        await service.createTeam("legacy-owner", "Synthetic additional", "Synthetic owner", sport, { teamId, teamInviteCode: `Lg12a${i}` });
        assert.deepEqual((await db.doc("users/legacy-owner").get()).data().teamIds, [...(teamIds || []), "verification-legacy", teamId]);
        const teams = await service.getUserTeams("legacy-owner");
        assert.ok(teams.some(team => team.id === "verification-legacy"));
        assert.ok(teams.some(team => team.id === teamId));
      }
    });
    await t.test("a denied invite write aborts the entire creation batch without orphaned teams or membership", async () => {
      const service = loadTeamService(verified, sdk, { currentUser: { uid: "verified", emailVerified: true } });
      const before = (await db.doc("users/verified").get()).data();
      await denied(service.createTeam("verified", "Synthetic collision", "Synthetic user", sport,
        { teamId: "verification-aborted-team", teamInviteCode: "Ab12Cd" }));
      assert.equal((await db.doc("teams/verification-aborted-team").get()).exists, false);
      assert.equal((await db.doc("teams/verification-aborted-team/members/verified").get()).exists, false);
      assert.deepEqual((await db.doc("users/verified").get()).data(), before);
      assert.equal((await db.doc("invites/Ab12Cd").get()).data().teamId, "verification-existing");
    });
    const join = loadJoinHandler(db, admin.FieldValue);
    const request = (uid, emailVerified, code = "Ab12Cd", firebase) => ({ auth: { uid, token: { email_verified: emailVerified, firebase } }, data: { inviteCode: code, userName: "Synthetic participant" } });
    await t.test("every new social membership or team requires a saved profile and consent", async () => {
      const uid = "social-new";
      const firebase = { sign_in_provider: "password", identities: { "google.com": ["synthetic-provider-user"] } };
      const value = client(uid, true, firebase);
      const service = loadTeamService(value, sdk, { currentUser: { uid, emailVerified: true } });
      const newTeam = { teamId: "verification-social-created", teamInviteCode: "So12ab" };
      const priorTeam = "verification-existing";
      const member = sdk.doc(value, "teams", priorTeam, "members", uid);
      const invite = sdk.doc(value, "invites", "Sx12ab");
      const create = () => service.createTeam(uid, "Synthetic social team", "Synthetic user", sport, newTeam);
      const memberData = { role: "member", inviteCode: "Ab12Cd" };
      const joinRequest = request(uid, true, "Ab12Cd", firebase);
      const legalConsent = { minimumAgeConfirmed: true, minorConsentRequirementAcknowledged: true,
        termsVersion: "synthetic-terms", privacyPolicyVersion: "synthetic-privacy" };
      const assertIncomplete = async () => {
        await denied(create());
        await denied(sdk.setDoc(member, memberData));
        await assert.rejects(join(joinRequest), { code: "failed-precondition" });
        assert.equal((await db.doc("teams/" + newTeam.teamId).get()).exists, false);
        assert.equal((await db.doc(`teams/${priorTeam}/members/${uid}`).get()).exists, false);
      };

      await assertIncomplete();
      await denied(sdk.setDoc(invite, { teamId: priorTeam, active: true, createdBy: uid }));
      // Neither a claimed team ID nor a whitespace-only profile establishes eligibility.
      const profile = sdk.doc(value, "users", uid);
      await sdk.setDoc(profile, { name: "　 ", legalConsent, teamIds: [priorTeam], activeTeamId: priorTeam });
      await assertIncomplete();
      await sdk.updateDoc(profile, { name: "Synthetic user", "legalConsent.minimumAgeConfirmed": false });
      await assertIncomplete();
      await sdk.updateDoc(profile, { legalConsent });

      await create();
      assert.equal((await join(joinRequest)).teamId, priorTeam);
      assert.equal((await db.doc(`teams/${priorTeam}/members/${uid}`).get()).exists, true);
    });
    await t.test("a linked legacy member with a real prior membership can still create and join", async () => {
      const uid = "social-legacy";
      const firebase = { sign_in_provider: "apple.com", identities: {} };
      const value = client(uid, true, firebase);
      const service = loadTeamService(value, sdk, { currentUser: { uid, emailVerified: true } });
      await db.doc(`users/${uid}`).set({ teamIds: ["verification-legacy"] });
      await db.doc(`teams/verification-legacy/members/${uid}`).set({ role: "member" });
      assert.equal((await join(request(uid, true, "Ab12Cd", firebase))).teamId, "verification-existing");
      await db.doc(`users/${uid}`).update({ activeTeamId: "" });
      await service.createTeam(uid, "Synthetic legacy", "Synthetic user", sport,
        { teamId: "verification-social-legacy-created", teamInviteCode: "Sl12ab" });
      assert.equal((await db.doc("teams/verification-social-legacy-created").get()).exists, true);
    });
    await t.test("unverified callable requests are rejected before all database operations", async () => {
      let operations = 0; const rejectOnly = loadJoinHandler({ runTransaction() { operations++; assert.fail("No transaction for unverified users"); } }, admin.FieldValue);
      await assert.rejects(rejectOnly(request("unverified", false)), { code: "failed-precondition" }); assert.equal(operations, 0);
      assert.equal((await db.doc("teams/verification-existing/members/unverified").get()).exists, false);
    });
    await t.test("verified participation preserves existing IDs and simultaneous/repeated requests create one membership", async () => {
      const results = await Promise.all([join(request("verified", true)), join(request("verified", true))]);
      assert.equal(results[0].teamId, "verification-existing"); assert.equal(results[1].teamId, "verification-existing");
      const member = await db.doc("teams/verification-existing/members/verified").get();
      await join(request("verified", true)); const after = await member.ref.get();
      assert.equal(member.updateTime.toMillis(), after.updateTime.toMillis());
      assert.deepEqual((await db.doc("users/verified").get()).data().teamIds, [identity.teamId, "verification-existing"]);
    });
    await t.test("invalid/disabled invitations leave no membership or user entry", async () => {
      await db.doc("invites/Of12ab").set({ teamId: "verification-existing", active: false });
      for (const code of ["No12ab", "Of12ab"]) await assert.rejects(join(request("no-member", true, code)), { code: "not-found" });
      assert.equal((await db.doc("users/no-member").get()).exists, false);
      assert.equal((await db.doc("teams/verification-existing/members/no-member").get()).exists, false);
    });
    await t.test("legacy unverified members retain existing reads and edits while new membership remains denied", async () => {
      await db.doc("teams/verification-existing/members/unverified").set({ role: "member", name: "Synthetic legacy" });
      assert.equal((await sdk.getDoc(sdk.doc(unverified, "teams", "verification-existing"))).exists(), true);
      await sdk.updateDoc(sdk.doc(unverified, "teams", "verification-existing", "members", "unverified"), { name: "Synthetic renamed" });
      await denied(sdk.setDoc(sdk.doc(unverified, "teams", identity.teamId, "members", "unverified"), { role: "member", inviteCode: identity.teamInviteCode }));
    });
  } finally {
    for (const value of clients) { await sdk.terminate(value.db); await deleteApp(value.app); }
    await db.terminate(); await adminApp.deleteApp(serverApp);
  }
});
