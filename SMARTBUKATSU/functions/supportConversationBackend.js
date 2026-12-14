const { createHash } = require("node:crypto");
const { readSharpRiseMember } = require("./sharpRiseMembership");

const SUPPORT_MESSAGE_COLLECTION = "conversationMessages";
const ACCOUNT_DELETION_MARKER_LIFETIME_MS = 2 * 60 * 60 * 1000;
const SUPPORT_ROLES = ["owner", "admin", "staff"];
const OPEN_STATUSES = ["received", "reviewing"];
const CATEGORY_LABELS = {
  bug_report: "バグ報告",
  feature_request: "改善要望",
  safety_consultation: "ハラスメント・規約違反相談",
};
const validId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const validRequestId = (value) => validId(value) && value.length >= 16 && value.length <= 100;
const hash = (...values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const millis = (value) => value?.toMillis?.() || 0;

function createSupportConversationBackend({
  firestore, FieldValue, Timestamp, FieldPath, HttpsError, deliver, logger, caseCollection, getOperatorTeamId,
}) {
  const cases = firestore.collection(caseCollection);
  const deletionMarker = (uid) => firestore.collection("supportAccountDeletions").doc(hash(uid));
  const fail = (code, message) => { throw new HttpsError(code, message); };

  async function beginAccountDeletion(uid) {
    const ref = deletionMarker(uid);
    await firestore.runTransaction(async (transaction) => {
      if (!(await transaction.get(ref)).exists) {
        transaction.create(ref, { startedAt: FieldValue.serverTimestamp() });
      }
    });
  }

  async function completeAccountDeletion(uid) {
    // Keep blocking already-issued Firebase ID tokens after Authentication deletes the account.
    await deletionMarker(uid).update({
      expiresAt: Timestamp.fromMillis(Date.now() + ACCOUNT_DELETION_MARKER_LIFETIME_MS),
    });
  }

  function account(request) {
    const uid = request.auth?.uid;
    if (!uid) fail("unauthenticated", "ログインが必要です。");
    if (request.data?.expectedUid !== undefined && request.data.expectedUid !== uid) {
      fail("failed-precondition", "ログイン状態が変わりました。");
    }
    return uid;
  }

  function operatorTeamReady(team, retryDuringBatch) {
    if (!team.exists) return false;
    if (team.data().membershipBatchPending !== true) return true;
    if (retryDuringBatch) throw new Error("Support operator team membership update is in progress.");
    return false;
  }

  async function canOperate(uid, transaction, retryDuringBatch = false) {
    const teamId = getOperatorTeamId();
    if (!validId(teamId)) return false;
    const [team, member] = await Promise.all([
      transaction.get(firestore.collection("teams").doc(teamId)),
      readSharpRiseMember(firestore, transaction, teamId, uid),
    ]);
    return operatorTeamReady(team, retryDuringBatch) &&
      member.data()?.archived !== true && SUPPORT_ROLES.includes(member.data()?.role);
  }

  function asOperator(data) {
    if (data.asOperator !== undefined && typeof data.asOperator !== "boolean") {
      fail("invalid-argument", "表示する相談一覧を選び直してください。");
    }
    return data.asOperator === true;
  }

  async function authorizeCase(uid, data, transaction) {
    if (!validId(data.caseId)) fail("invalid-argument", "相談を選び直してください。");
    const operator = asOperator(data);
    if (operator && !(await canOperate(uid, transaction))) {
      fail("permission-denied", "相談対応の権限を確認できません。");
    }
    const ref = cases.doc(data.caseId);
    const item = (await transaction.get(ref)).data();
    if (item?.caseType !== "support_request" || (!operator && (item.reporterUid !== uid || item.reporterAccountDeleted))) {
      fail("permission-denied", "この相談を確認できません。");
    }
    return { ref, item, operator };
  }

  async function canReply(item, uid, transaction) {
    if (!OPEN_STATUSES.includes(item.status) || item.reporterAccountDeleted || !validId(item.reporterUid)) return false;
    const [reporter, ...deletions] = await transaction.getAll(
      firestore.collection("users").doc(item.reporterUid),
      deletionMarker(item.reporterUid),
      ...(uid === item.reporterUid ? [] : [deletionMarker(uid)]),
    );
    return reporter.exists && deletions.every((marker) => !marker.exists);
  }

  function summary(id, item) {
    return {
      id, title: CATEGORY_LABELS[item.category] || "運営への相談",
      body: item.details || "",
      status: item.status || "received",
      createdAt: millis(item.createdAt),
      lastMessageAt: millis(item.lastSupportMessageAt),
      lastMessageRole: item.lastSupportMessageRole || "",
      messageCount: item.supportMessageCount || 0,
    };
  }

  function readPage(query, cursor, limit, transaction) {
    const time = cursor?.createdAt;
    if (cursor != null && (!validId(cursor.id) || !Number.isInteger(time?.seconds) ||
      time.seconds < -62135596800 || time.seconds > 253402300799 ||
      !Number.isInteger(time.nanoseconds) || time.nanoseconds < 0 || time.nanoseconds >= 1e9)) {
      fail("invalid-argument", "読み込み位置が正しくありません。");
    }
    let ordered = query.orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc");
    if (cursor) ordered = ordered.startAfter(new Timestamp(time.seconds, time.nanoseconds), cursor.id);
    return transaction.get(ordered.limit(limit + 1));
  }

  function nextCursor(page, limit) {
    if (page.size <= limit) return null;
    const last = page.docs[limit - 1];
    const { seconds, nanoseconds } = last.data().createdAt;
    return { id: last.id, createdAt: { seconds, nanoseconds } };
  }

  async function list(request) {
    const uid = account(request);
    const data = request.data || {};
    const operator = asOperator(data);
    return firestore.runTransaction(async (transaction) => {
      const allowed = await canOperate(uid, transaction);
      if (operator && !allowed) fail("permission-denied", "相談対応の権限を確認できません。");
      if (data.accessOnly === true) return { canOperate: allowed };
      const query = cases.where("caseType", "==", "support_request");
      const scoped = operator ? query.where("status", "in", OPEN_STATUSES) : query.where("reporterUid", "==", uid);
      const page = await readPage(scoped, data.cursor, 20, transaction);
      const items = page.docs.slice(0, 20)
        .filter((doc) => operator || !doc.data().reporterAccountDeleted)
        .map((doc) => summary(doc.id, doc.data()));
      return { items, cursor: nextCursor(page, 20), canOperate: allowed };
    });
  }

  async function conversation(request) {
    const uid = account(request);
    const data = request.data || {};
    return firestore.runTransaction(async (transaction) => {
      const { ref, item } = await authorizeCase(uid, data, transaction);
      const page = await readPage(ref.collection(SUPPORT_MESSAGE_COLLECTION), data.cursor, 30, transaction);
      return {
        thread: { ...summary(ref.id, item), canReply: await canReply(item, uid, transaction) },
        items: page.docs.slice(0, 30).reverse().map((doc) => {
          const { body, senderRole, createdAt } = doc.data();
          return { id: doc.id, body, senderRole, createdAt: millis(createdAt) };
        }),
        cursor: nextCursor(page, 30),
      };
    });
  }

  async function reply(request) {
    const uid = account(request);
    const data = request.data || {};
    const body = typeof data.text === "string" ? data.text.trim() : "";
    if (!validRequestId(data.requestId) || !body || body.length > 2000) {
      fail("invalid-argument", "返信は1〜2000文字で入力してください。");
    }

    return firestore.runTransaction(async (transaction) => {
      const { ref, item, operator } = await authorizeCase(uid, data, transaction);
      const senderRole = operator ? "operator" : "recipient";
      const messageRef = ref.collection(SUPPORT_MESSAGE_COLLECTION).doc(hash(uid, data.requestId));
      const previous = (await transaction.get(messageRef)).data();
      if (previous) {
        if (previous.body !== body || previous.senderRole !== senderRole) {
          fail("invalid-argument", "確認中の返信内容は変更できません。");
        }
        return { saved: true, messageId: messageRef.id };
      }
      if (!(await canReply(item, uid, transaction))) {
        fail("failed-precondition", "この相談には返信できません。");
      }
      const createdAt = FieldValue.serverTimestamp();
      transaction.create(messageRef, { body, senderRole, createdAt });
      transaction.update(ref, {
        lastSupportMessageAt: createdAt,
        lastSupportMessageRole: senderRole,
        supportMessageCount: (item.supportMessageCount || 0) + 1,
      });
      return { saved: true, messageId: messageRef.id };
    });
  }

  async function createCase(caseData, requestId) {
    if (requestId != null && !validRequestId(requestId)) fail("invalid-argument", "相談を送り直してください。");
    const ref = requestId == null ? cases.doc() : cases.doc(hash("support_request", caseData.reporterUid, requestId));
    return firestore.runTransaction(async (transaction) => {
      const [existingCase, deletion] = await transaction.getAll(ref, deletionMarker(caseData.reporterUid));
      const existing = existingCase.data();
      if (!existing) {
        if (deletion.exists) fail("failed-precondition", "アカウント削除処理中のため、相談を送信できません。");
        transaction.create(ref, caseData);
      } else if (existing.reporterUid !== caseData.reporterUid || existing.category !== caseData.category ||
        existing.teamId !== caseData.teamId || existing.details !== caseData.details) {
        fail("invalid-argument", "確認中の相談内容は変更できません。");
      }
      return ref.id;
    });
  }

  async function notify(caseId, messageId = null) {
    const caseRef = cases.doc(caseId);
    const messageRef = messageId ? caseRef.collection(SUPPORT_MESSAGE_COLLECTION).doc(messageId) : null;
    const item = (await caseRef.get()).data();
    if (item?.caseType !== "support_request" || item.reporterAccountDeleted) return;
    const message = messageRef ? (await messageRef.get()).data() : null;
    if (messageRef && !message) return;

    const toOperator = message?.senderRole !== "operator";
    let recipients;
    if (toOperator) {
      const teamId = getOperatorTeamId();
      if (!validId(teamId)) return;
      const teamRef = firestore.collection("teams").doc(teamId);
      recipients = await firestore.runTransaction(async (transaction) => {
        if (!operatorTeamReady(await transaction.get(teamRef), true)) return [];
        const query = teamRef.collection("members").where("role", "in", SUPPORT_ROLES).select();
        const members = await transaction.get(query);
        return members.docs.map((member) => member.id);
      });
    } else {
      if (!validId(item.reporterUid)) return;
      recipients = [item.reporterUid];
    }

    const payload = {
      id: `support_${hash(caseId, messageId)}`,
      category: "operatorGuidance",
      title: toOperator ? (messageId ? "相談への返信が届きました" : "新しい相談が届きました") : "運営からの連絡",
      body: "「運営とのやり取り」で内容をご確認ください。",
      target: { screen: "OperatorGuidanceConversation", params: { supportCaseId: caseId, asOperator: toOperator } },
    };
    let failed = false;
    for (let index = 0; index < recipients.length; index += 10) {
      const results = await Promise.allSettled(recipients.slice(index, index + 10).map((uid) =>
        deliver(uid, payload, async (transaction) => {
          const current = (await transaction.get(caseRef)).data();
          if (current?.caseType !== "support_request" || current.reporterAccountDeleted || !validId(current.reporterUid) ||
            (messageRef && !(await transaction.get(messageRef)).exists)) return false;
          const deletions = await transaction.getAll(deletionMarker(current.reporterUid),
            ...(uid === current.reporterUid ? [] : [deletionMarker(uid)]));
          if (deletions.some((marker) => marker.exists)) return false;
          if (toOperator) return canOperate(uid, transaction, true);
          return current.reporterUid === uid && (await transaction.get(firestore.collection("users").doc(uid))).exists;
        })));
      for (const result of results) {
        if (result.status === "rejected") failed = true;
        else if (result.value.status === "failed") logger.warn("Support push delivery failed.", { reason: result.value.reason });
      }
    }
    if (failed) throw new Error("Support notification could not be stored.");
  }

  return { list, conversation, reply, createCase, notify, beginAccountDeletion, completeAccountDeletion };
}

module.exports = { createSupportConversationBackend, SUPPORT_MESSAGE_COLLECTION };
