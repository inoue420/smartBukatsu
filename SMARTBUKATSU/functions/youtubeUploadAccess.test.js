const test = require("node:test");
const assert = require("node:assert/strict");
const { createYoutubeUploadAccess, syncYoutubeUploadMember } = require("./youtubeUploadAccess");

const teamId = "debug-team";
const uid = "test-uploader";
const config = "appConfig/youtubeUpload";
const invite = "invites/AWUH95";
const team = `teams/${teamId}`;
const member = `${team}/members/${uid}`;
const user = `users/${uid}`;
const confirmation = `${config}/adultConfirmations/${uid}`;
const scoped = `${config}/teams/${teamId}/adultConfirmations/${uid}`;
const otherTeamId = "coached-team";
const otherTeam = `teams/${otherTeamId}`;
const otherMember = `${otherTeam}/members/${uid}`;

function fixture() {
  const docs = new Map([
    [config, { teamId }], [invite, { teamId }], [team, {}],
    [member, { role: "guardian" }], [user, { activeTeamId: teamId }],
    [confirmation, { teamId, adultConfirmed: true }],
  ]);
  const reads = [];
  const writes = [];
  function read(path) {
    path = path.path ?? path;
    reads.push(path);
    return { exists: docs.has(path), data: () => docs.get(path) };
  }
  const firestore = {
    doc: (path) => path,
    runTransaction: (callback) => callback({
      get: read, getAll: (...paths) => paths.map(read),
      set: (path, value) => { writes.push(path); docs.set(path, value); },
      delete: (path) => { writes.push(path); docs.delete(path); },
    }),
  };
  class HttpsError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  const access = createYoutubeUploadAccess({ firestore, HttpsError });
  const request = { auth: { uid, token: { email_verified: true } }, data: { teamId, expectedUid: uid } };
  const memberRef = { id: uid, path: member, parent: { parent: { id: teamId, path: team } } };
  const sync = () => syncYoutubeUploadMember(firestore, memberRef);
  return { docs, reads, writes, sync, access, request };
}

test("a current debug team coach or guardian may upload based on their live role", async () => {
  const { docs, access, request } = fixture();
  docs.delete(confirmation);
  for (const role of ["owner", "admin", "guardian", "staff", "captain", "member", "alumni", "unknown"]) {
    docs.set(member, { role });
    assert.deepEqual(await access(request), { allowed: ["owner", "admin", "guardian"].includes(role) }, role);
  }
});

test("existing and newly assigned adult roles are registered once, without an active-team selection", async () => {
  for (const role of ["owner", "admin", "guardian"]) {
    const { docs, writes, sync, access, request } = fixture();
    docs.delete(confirmation);
    docs.set(member, { role });
    docs.set(user, { activeTeamId: "another-team" });
    await sync();
    await sync();
    assert.deepEqual(writes, [scoped, confirmation]);
    assert.deepEqual(docs.get(confirmation), { teamId, adultConfirmed: true, source: "teamMembership" });
    assert.deepEqual(await access(request), { allowed: false });
    docs.set(user, { activeTeamId: teamId });
    assert.deepEqual(await access(request), { allowed: true });
  }
});

test("demotion, graduation, archiving and leaving revoke access immediately and remove the registration", async () => {
  for (const replacement of [{ role: "member" }, { role: "staff" }, { role: "captain" }, { role: "alumni" }, { role: "admin", archived: true }, null]) {
    const { docs, writes, sync, access, request } = fixture();
    docs.set(scoped, { teamId, adultConfirmed: true });
    if (replacement) docs.set(member, replacement);
    else docs.delete(member);
    assert.deepEqual(await access(request), { allowed: false });
    await sync();
    await sync();
    assert.deepEqual(writes, [scoped, confirmation]);
    assert.equal(docs.has(confirmation), false);
  }
});

test("out-of-order membership events reconcile the latest roster and ignore unrelated teams", async () => {
  const { docs, writes, sync } = fixture();
  docs.delete(confirmation);
  docs.set(member, { role: "member" });
  await sync();
  docs.set(member, { role: "guardian" });
  docs.set(invite, { teamId: "other" });
  await sync();
  docs.set(invite, { teamId });
  docs.set(config, { teamId: "other" });
  await sync();
  assert.deepEqual(writes, []);
  docs.set(config, { teamId });
  await sync();
  assert.deepEqual(writes, [scoped, confirmation]);
});

test("old registration data is independent of the new automatic role-based check", async () => {
  const { docs, access, request } = fixture();
  assert.deepEqual(await access(request), { allowed: true });
  docs.set(scoped, { teamId, adultConfirmed: false });
  assert.deepEqual(await access(request), { allowed: true });
  docs.set(member, { role: "member" });
  docs.set(scoped, { teamId, adultConfirmed: true });
  assert.deepEqual(await access(request), { allowed: false });
});

test("another team's registration for the same UID cannot grant access and survives pilot revocation", async () => {
  const { docs, sync, access, request } = fixture();
  const other = `${config}/teams/other/adultConfirmations/${uid}`;
  docs.set(other, { teamId: "other", adultConfirmed: true });
  docs.delete(confirmation);
  docs.set(member, { role: "staff" });
  assert.deepEqual(await access(request), { allowed: false });
  docs.set(member, { role: "guardian" });
  await sync();
  assert.deepEqual(await access(request), { allowed: true });
  docs.set(member, { role: "staff" });
  await sync();
  assert.deepEqual(await access(request), { allowed: false });
  assert.deepEqual(docs.get(other), { teamId: "other", adultConfirmed: true });
});

test("checks pilot settings, membership and current selection again after access was granted", async () => {
  for (const [path, replacement] of [
    [invite, { teamId: "another-team" }], [invite, { teamId: "malformed/id" }], [invite, null], [config, null],
    [user, { activeTeamId: "another-team" }], [user, null],
    [team, null], [team, { membershipBatchPending: true }],
    [member, null], [member, { role: "admin", archived: true }], [member, { role: "member" }],
  ]) {
    const { docs, access, request } = fixture();
    assert.deepEqual(await access(request), { allowed: true });
    if (replacement === null) docs.delete(path);
    else docs.set(path, replacement);
    assert.deepEqual(await access(request), { allowed: false }, path);
  }
});

test("a debug team member may upload in a different team as soon as they are its coach", async () => {
  const { docs, access, request, writes, reads } = fixture();
  request.data.teamId = otherTeamId;
  docs.delete(confirmation);
  docs.set(member, { role: "member" });
  docs.set(otherTeam, {});
  docs.set(user, { activeTeamId: otherTeamId });
  for (const role of ["member", "owner", "admin", "guardian", "staff", "captain", "member"]) {
    reads.length = 0;
    docs.set(otherMember, { role });
    assert.deepEqual(await access(request), { allowed: ["owner", "admin"].includes(role) }, role);
    assert.deepEqual(reads, [config, invite, member, otherTeam, user, otherMember, team]);
  }
  assert.deepEqual(writes, []);
});

test("cross-team access requires live membership in both teams and the current team selection", async () => {
  for (const [path, replacement] of [
    [member, null], [member, { role: "member", archived: true }], [member, { role: "alumni" }],
    [team, null], [team, { membershipBatchPending: true }],
    [otherMember, null], [otherMember, { role: "owner", archived: true }],
    [otherTeam, null], [otherTeam, { membershipBatchPending: true }],
    [user, { activeTeamId: teamId }],
  ]) {
    const { docs, access, request } = fixture();
    request.data.teamId = otherTeamId;
    docs.set(otherTeam, {});
    docs.set(otherMember, { role: "owner" });
    docs.set(user, { activeTeamId: otherTeamId, teamIds: [teamId, otherTeamId] });
    assert.deepEqual(await access(request), { allowed: true });
    if (replacement === null) docs.delete(path);
    else docs.set(path, replacement);
    assert.deepEqual(await access(request), { allowed: false }, path);
  }
});

test("client claims, a writable user profile, and the advertising age flag cannot confer permission", async () => {
  const { docs, access, request } = fixture();
  docs.delete(confirmation);
  docs.set(member, { role: "member" });
  docs.set(user, { activeTeamId: teamId, adultConfirmed: true, role: "owner" });
  docs.set(`${user}/adAge/profile`, { adultConfirmed: true });
  Object.assign(request.data, { adultConfirmed: true, role: "owner", allowed: true });
  assert.deepEqual(await access(request), { allowed: false });
});

test("rejects missing authentication, account switches and malformed IDs before reading Firestore", async () => {
  const { access, request, reads } = fixture();
  for (const auth of [null, { uid, token: { email_verified: false } }]) {
    await assert.rejects(access({ ...request, auth }), { code: "unauthenticated" });
  }
  await assert.rejects(access({ ...request, data: { teamId, expectedUid: "old-user" } }), { code: "failed-precondition" });
  for (const invalidTeam of [null, "", "  ", {}, "other/team"]) {
    await assert.rejects(access({ ...request, data: { ...request.data, teamId: invalidTeam } }), { code: "invalid-argument" });
  }
  assert.deepEqual(reads, []);
});
