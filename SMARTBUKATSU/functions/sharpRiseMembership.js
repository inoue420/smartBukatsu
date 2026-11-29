const SHARP_RISE_INVITE_CODE = "AWUH95";

async function readSharpRiseTeamId(firestore, transaction) {
  const invite = await transaction.get(firestore.doc(`invites/${SHARP_RISE_INVITE_CODE}`));
  const teamId = invite.data()?.teamId;
  return typeof teamId === "string" && teamId.trim() && !teamId.includes("/") ? teamId : null;
}

function readSharpRiseMember(firestore, transaction, teamId, uid) {
  return transaction.get(firestore.doc(`teams/${teamId}/members/${uid}`));
}

module.exports = { SHARP_RISE_INVITE_CODE, readSharpRiseTeamId, readSharpRiseMember };
