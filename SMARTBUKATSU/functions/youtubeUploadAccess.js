const { readSharpRiseTeamId, readSharpRiseMember } = require("./sharpRiseMembership");

const COACH_ROLES = new Set(["owner", "admin"]);
const CONFIG_PATH = "appConfig/youtubeUpload";

function isUploadMember(member) {
  return (COACH_ROLES.has(member?.role) || member?.role === "guardian") && member.archived !== true;
}

function confirmationRef(firestore, teamId, uid) {
  return firestore.doc(`${CONFIG_PATH}/teams/${teamId}/adultConfirmations/${uid}`);
}

function confirmed(snapshot, teamId) {
  const data = snapshot.data();
  return data?.teamId === teamId && data.adultConfirmed === true;
}

// Read the current roster inside the transaction so a retried or out-of-order
// membership event cannot restore a registration after a demotion or deletion.
async function syncYoutubeUploadMember(firestore, memberRef) {
  const teamRef = memberRef.parent.parent;
  return firestore.runTransaction(async (tx) => {
    const [config, debugTeamId] = await Promise.all([
      tx.get(firestore.doc(CONFIG_PATH)),
      readSharpRiseTeamId(firestore, tx),
    ]);
    if (teamRef.id !== debugTeamId || teamRef.id !== config.data()?.teamId) return;
    // Keep both pilot registrations current for rollback to either previous access check.
    const refs = [
      confirmationRef(firestore, teamRef.id, memberRef.id),
      firestore.doc(`${CONFIG_PATH}/adultConfirmations/${memberRef.id}`),
    ];
    const [team, member, ...registrations] = await tx.getAll(teamRef, memberRef, ...refs);
    const eligible = team.exists && isUploadMember(member.data());
    for (const [index, existing] of registrations.entries()) {
      if (eligible && !confirmed(existing, teamRef.id)) {
        tx.set(refs[index], { teamId: teamRef.id, adultConfirmed: true, source: "teamMembership" });
      } else if (!eligible && existing.data()?.teamId === teamRef.id) {
        tx.delete(refs[index]);
      }
    }
  });
}

function createYoutubeUploadAccess({ firestore, HttpsError }) {
  return async function getYoutubeUploadAccess(request) {
    const uid = request.auth?.uid;
    if (!uid || request.auth.token?.email_verified !== true) {
      throw new HttpsError("unauthenticated", "メール確認済みのログインが必要です。");
    }
    if (request.data?.expectedUid !== uid) {
      throw new HttpsError("failed-precondition", "ログイン状態が変わりました。");
    }
    const teamId = request.data.teamId;
    if (typeof teamId !== "string" || !teamId.trim() || teamId.includes("/") || uid.includes("/")) {
      throw new HttpsError("invalid-argument", "利用者またはチームの指定が不正です。");
    }

    const allowed = await firestore.runTransaction(async (tx) => {
      const [config, debugTeamId] = await Promise.all([
        tx.get(firestore.doc(CONFIG_PATH)),
        readSharpRiseTeamId(firestore, tx),
      ]);
      if (!debugTeamId || debugTeamId !== config.data()?.teamId) return false;

      const inDebugTeam = teamId === debugTeamId;
      const [debugMember, [team, user, targetMember, debugTeam]] = await Promise.all([
        readSharpRiseMember(firestore, tx, debugTeamId, uid),
        tx.getAll(
          firestore.doc(`teams/${teamId}`),
          firestore.doc(`users/${uid}`),
          ...(inDebugTeam ? [] : [
            firestore.doc(`teams/${teamId}/members/${uid}`),
            firestore.doc(`teams/${debugTeamId}`),
          ]),
        ),
      ]);
      const debugMembership = debugMember.data();
      if (!debugMember.exists || debugMembership?.archived === true || debugMembership?.role === "alumni") return false;
      if (!team.exists || team.data().membershipBatchPending === true
          || user.data()?.activeTeamId !== teamId) return false;

      // The live role grants both team upload access and the adult classification.
      if (inDebugTeam) return isUploadMember(debugMembership);
      // Firestore subcollections can outlive the parent team document.
      if (!debugTeam.exists || debugTeam.data().membershipBatchPending === true) return false;
      const membership = targetMember.data();
      return COACH_ROLES.has(membership?.role) && membership.archived !== true;
    });
    return { allowed };
  };
}

module.exports = { createYoutubeUploadAccess, isUploadMember, syncYoutubeUploadMember };
