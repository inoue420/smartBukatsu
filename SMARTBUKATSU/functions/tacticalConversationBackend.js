const { createHash } = require("node:crypto");

const PLAYER_ROLES = new Set(["member", "captain"]);
const TEACHER_ROLES = new Set(["admin", "owner"]);
const READER_ROLES = new Set([...PLAYER_ROLES, ...TEACHER_ROLES, "staff"]);
const PAGE_SIZE = 25;
const MAX_CLIPS = 100;

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clipSeconds = (value, fallback) => Number.isFinite(Number(value))
  ? Math.max(0, Math.floor(Number(value))) : fallback;
const preview = (text) => text.replace(/\s+/g, " ").trim().slice(0, 160);

function createTacticalConversationBackend({ firestore, FieldPath, FieldValue, Timestamp, HttpsError }) {
  const invalid = (message = "入力内容を確認してください。") => new HttpsError("invalid-argument", message);
  const denied = () => new HttpsError("permission-denied", "この操作を行う権限がありません。");
  const unavailableClip = () => new HttpsError("failed-precondition", "利用できない場面があります。動画閲覧から選び直してください。");
  const memberRef = (teamRef, uid) => teamRef.collection("members").doc(uid);
  const userRef = (uid) => firestore.collection("users").doc(uid);
  const conversations = (teamRef) => teamRef.collection("tacticalConversations");

  function documentId(value) {
    if (typeof value !== "string" || !value.trim() || value.includes("/") || value.length > 200 ||
        value === "." || value === ".." || /^__.*__$/.test(value)) throw invalid();
    return value;
  }

  function text(value, maximum) {
    if (typeof value !== "string" || value.length > maximum) throw invalid();
    return value.trim();
  }

  function context(request) {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "ログインが必要です。");
    const data = request.data || {};
    const teamRef = firestore.collection("teams").doc(documentId(data.teamId));
    return { uid, data, teamRef };
  }

  function operationId(uid, requestId) {
    if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) throw invalid();
    return digest([uid, requestId]);
  }

  function requireTeamAndReaders(team, ...members) {
    if (!team.exists || members.some((member) => !READER_ROLES.has(member.data()?.role))) throw denied();
  }

  function requireStableTeam(team) {
    if (team.data().membershipBatchPending === true) {
      throw new HttpsError("failed-precondition", "チームの所属情報を更新中です。しばらくしてからお試しください。");
    }
  }

  function requireSendAccess(team, author, recipient, kind, authorUser, recipientUser) {
    requireStableTeam(team);
    if (!PLAYER_ROLES.has(author.data().role)) throw denied();
    const recipientRole = recipient.data().role;
    if (kind === "teacher" && !TEACHER_ROLES.has(recipientRole)) throw denied();
    if (kind === "player") {
      if (!PLAYER_ROLES.has(recipientRole)) throw denied();
      if (team.data().tacticalPlayerConversationsEnabled !== true) {
        throw new HttpsError("failed-precondition", "チーム設定により、選手同士の会話は閲覧のみです。");
      }
    }
    const hasBlocked = (user, uid) => {
      const blocked = user.data()?.blockedUserUids;
      return Array.isArray(blocked) && blocked.includes(uid);
    };
    if (hasBlocked(authorUser, recipient.id) || hasBlocked(recipientUser, author.id)) {
      throw new HttpsError("permission-denied", "この相手には送信できません。");
    }
  }

  function normalizeClips(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_CLIPS) {
      throw invalid("動画の場面を1件以上、100件以内で選択してください。");
    }
    const seen = new Set();
    return value.map((clip) => {
      const projectId = documentId(clip?.projectId);
      const tagId = text(clip.tagId, 200);
      const viewingProjectId = documentId(clip.viewingProjectId);
      const sourceUrl = text(clip.sourceUrl, 8192);
      const comment = text(clip.comment ?? "", 2000);
      const { start, end } = clip;
      const key = JSON.stringify([projectId, tagId]);
      if (!tagId || !sourceUrl || !Number.isFinite(start) || !Number.isFinite(end) ||
          start < 0 || end <= start || seen.has(key)) throw invalid("添付する場面を確認してください。");
      seen.add(key);
      return { projectId, tagId, viewingProjectId, sourceUrl, start, end, comment };
    });
  }

  async function readClips(transaction, teamRef, selections) {
    const projectIds = [...new Set(selections.map((clip) => clip.projectId))];
    const viewingIds = [...new Set(selections.map((clip) => clip.viewingProjectId))];
    const projectRefs = projectIds.map((id) => teamRef.collection("projects").doc(id));
    const viewingRefs = viewingIds.map((id) => teamRef.collection("highlightProjects").doc(id));
    const snapshots = await transaction.getAll(...projectRefs, ...viewingRefs);
    const byPath = new Map(snapshots.map((snapshot) => [snapshot.ref.path, snapshot.data()]));
    const projects = new Map(projectRefs.map((ref) => [ref.id, byPath.get(ref.path)]));
    const viewingProjects = new Map(viewingRefs.map((ref) => [ref.id, byPath.get(ref.path)]));
    const clips = selections.map((clip) => {
      const project = projects.get(clip.projectId);
      const viewing = viewingProjects.get(clip.viewingProjectId);
      const tag = Array.isArray(project?.tags) && project.tags.find((item) => item && String(item.id) === clip.tagId);
      if (!project || project.status === "deleted" || project.participants === "coach" ||
          project.videoUrl !== clip.sourceUrl || !viewing || viewing.status === "deleted" ||
          !Array.isArray(viewing.videoIds) || !viewing.videoIds.includes(clip.projectId) ||
          !tag || tag.status === "private") throw unavailableClip();
      const time = Number(tag.videoTime);
      const defaultPre = clipSeconds(project.clipPreSeconds, 5);
      const defaultPost = clipSeconds(project.clipPostSeconds, 3);
      const pre = tag.useCustomClipDuration === true ? clipSeconds(tag.preSeconds, defaultPre) : defaultPre;
      const post = tag.useCustomClipDuration === true ? clipSeconds(tag.postSeconds, defaultPost) : defaultPost;
      if (!Number.isFinite(time) || time < 0 || clip.start !== Math.max(0, time - pre) || clip.end !== time + post) {
        throw unavailableClip();
      }
      return { ...clip, projectTitle: (String(project.title || "動画")).slice(0, 200),
        label: String(tag.label || "").slice(0, 200) };
    });
    if (Buffer.byteLength(JSON.stringify(clips), "utf8") > 700 * 1024) {
      throw invalid("添付場面のデータ容量が上限を超えています。場面数かコメントを減らしてください。");
    }
    return clips;
  }

  async function create(request) {
    const { uid, data, teamRef } = context(request);
    const recipientUid = documentId(data.recipientUid);
    const { kind } = data;
    if (recipientUid === uid || !["teacher", "player"].includes(kind)) throw invalid("宛先を確認してください。");
    const description = text(data.description ?? "", 5000);
    const selections = normalizeClips(data.clips);
    const heading = preview(description || selections.find((clip) => clip.comment)?.comment || "");
    if (!heading) throw invalid("場面コメントまたは全体コメントに質問を入力してください。");
    const ref = conversations(teamRef).doc(operationId(uid, data.requestId));
    const fingerprint = digest([kind, recipientUid, description, selections]);
    return firestore.runTransaction(async (transaction) => {
      const [team, author, recipient, existing] = await transaction.getAll(
        teamRef, memberRef(teamRef, uid), memberRef(teamRef, recipientUid), ref,
      );
      requireTeamAndReaders(team, author, recipient);
      if (existing.exists) {
        if (existing.data().accountRemoved) throw denied();
        if (existing.data().fingerprint !== fingerprint) throw new HttpsError("already-exists", "送信済みの質問です。");
        return { conversationId: ref.id, sequence: 1 };
      }
      const [authorUser, recipientUser] = await transaction.getAll(userRef(uid), userRef(recipientUid));
      requireSendAccess(team, author, recipient, kind, authorUser, recipientUser);
      const clips = await readClips(transaction, teamRef, selections);
      const now = FieldValue.serverTimestamp();
      transaction.create(ref, {
        kind, authorUid: uid, recipientUid, participantUids: [uid, recipientUid],
        description, heading, clips, fingerprint, createdAt: now, updatedAt: now,
        latestSequence: 1, latestReplyPreview: "", awaitingTeacherUid: kind === "teacher" ? recipientUid : null,
        authorReadThrough: 1, recipientReadThrough: 0,
        latestIncomingForAuthor: 0, latestIncomingForRecipient: 1,
      });
      return { conversationId: ref.id, sequence: 1 };
    });
  }

  async function readConversation(transaction, teamRef, ref, uid) {
    const snapshot = await transaction.get(ref);
    const conversation = snapshot.data();
    if (!conversation || conversation.accountRemoved || ![conversation.authorUid, conversation.recipientUid].includes(uid)) throw denied();
    const [team, author, recipient] = await transaction.getAll(
      teamRef, memberRef(teamRef, conversation.authorUid), memberRef(teamRef, conversation.recipientUid),
    );
    requireTeamAndReaders(team, author, recipient);
    return { conversation, team, author, recipient, isAuthor: uid === conversation.authorUid };
  }

  async function reply(request) {
    const { uid, data, teamRef } = context(request);
    const ref = conversations(teamRef).doc(documentId(data.conversationId));
    const message = text(data.text, 5000);
    if (!message) throw invalid("返信を入力してください。");
    const clipIndex = data.clipIndex ?? null;
    if (clipIndex !== null && (!Number.isInteger(clipIndex) || clipIndex < 0)) throw invalid();
    const replyRef = ref.collection("tacticalConversationReplies").doc(operationId(uid, data.requestId));
    return firestore.runTransaction(async (transaction) => {
      const { conversation, team, author, recipient, isAuthor } = await readConversation(transaction, teamRef, ref, uid);
      const existing = (await transaction.get(replyRef)).data();
      if (existing) {
        if (existing.text !== message || existing.clipIndex !== clipIndex) {
          throw new HttpsError("already-exists", "送信済みの返信です。");
        }
        return { replyId: replyRef.id, sequence: existing.sequence };
      }
      const [authorUser, recipientUser] = await transaction.getAll(userRef(author.id), userRef(recipient.id));
      requireSendAccess(team, author, recipient, conversation.kind, authorUser, recipientUser);
      if (clipIndex !== null && clipIndex >= conversation.clips.length) throw invalid("返信する場面を確認してください。");
      const sequence = conversation.latestSequence + 1;
      const now = FieldValue.serverTimestamp();
      const reopensQuestion = conversation.kind === "teacher" && isAuthor;
      transaction.create(replyRef, { sequence, senderUid: uid, text: message, clipIndex, createdAt: now });
      transaction.update(ref, {
        latestSequence: sequence, latestReplyPreview: preview(message), updatedAt: now,
        awaitingTeacherUid: reopensQuestion ? recipient.id : null,
        ...(reopensQuestion && conversation.teacherCompletedAt ? { teacherCompletedAt: FieldValue.delete() } : {}),
        [isAuthor ? "latestIncomingForRecipient" : "latestIncomingForAuthor"]: sequence,
      });
      return { replyId: replyRef.id, sequence };
    });
  }

  async function markRead(request) {
    const { uid, data, teamRef } = context(request);
    const ref = conversations(teamRef).doc(documentId(data.conversationId));
    const { throughSequence } = data;
    if (!Number.isSafeInteger(throughSequence) || throughSequence < 1) throw invalid();
    return firestore.runTransaction(async (transaction) => {
      const { conversation, isAuthor } = await readConversation(transaction, teamRef, ref, uid);
      if (throughSequence > conversation.latestSequence) throw invalid();
      const field = isAuthor ? "authorReadThrough" : "recipientReadThrough";
      const readThrough = Math.max(throughSequence, conversation[field]);
      if (readThrough > conversation[field]) transaction.update(ref, { [field]: readThrough });
      return { readThrough };
    });
  }

  async function complete(request) {
    const { uid, data, teamRef } = context(request);
    const ref = conversations(teamRef).doc(documentId(data.conversationId));
    const { expectedSequence } = data;
    if (!Number.isSafeInteger(expectedSequence) || expectedSequence < 1) throw invalid();
    return firestore.runTransaction(async (transaction) => {
      const { conversation, team, recipient, isAuthor } = await readConversation(transaction, teamRef, ref, uid);
      if (conversation.kind !== "teacher" || isAuthor || !TEACHER_ROLES.has(recipient.data().role)) throw denied();
      requireStableTeam(team);
      if (conversation.latestSequence !== expectedSequence) {
        throw new HttpsError("failed-precondition", "新しい発言が届いています。内容を確認してから対応完了にしてください。");
      }
      if (!conversation.teacherCompletedAt) {
        transaction.update(ref, { teacherCompletedAt: FieldValue.serverTimestamp(), awaitingTeacherUid: null });
      }
      return { completed: true, sequence: expectedSequence };
    });
  }

  async function list(request) {
    const { uid, data, teamRef } = context(request);
    const completedOnly = data.completedOnly === true;
    const unansweredOnly = data.unansweredOnly === true;
    if (completedOnly && unansweredOnly) throw invalid();
    const orderField = completedOnly ? "teacherCompletedAt" : "updatedAt";
    const threads = conversations(teamRef);
    // Only completed questions have a completion timestamp and appear in that sort order.
    let query = completedOnly ? threads.where("recipientUid", "==", uid) : threads.where("participantUids", "array-contains", uid);
    if (unansweredOnly) query = query.where("awaitingTeacherUid", "==", uid);
    query = query.select("kind", "authorUid", "recipientUid", "heading", "latestReplyPreview", "updatedAt",
      "awaitingTeacherUid", "authorReadThrough", "recipientReadThrough", "latestIncomingForAuthor", "latestIncomingForRecipient",
      "accountRemoved", "teacherCompletedAt")
      .orderBy(orderField, "desc").orderBy(FieldPath.documentId(), "desc");
    if (data.cursor != null) {
      const { seconds, nanoseconds, id } = data.cursor;
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 253402300799 ||
          !Number.isInteger(nanoseconds) || nanoseconds < 0 || nanoseconds >= 1e9) throw invalid();
      query = query.startAfter(new Timestamp(seconds, nanoseconds), documentId(id));
    }
    return firestore.runTransaction(async (transaction) => {
      const [team, viewer] = await transaction.getAll(teamRef, memberRef(teamRef, uid));
      requireTeamAndReaders(team, viewer);
      if ((unansweredOnly || completedOnly) && !TEACHER_ROLES.has(viewer.data().role)) throw denied();
      const matches = await transaction.get(query.limit(PAGE_SIZE + 1));
      const page = matches.docs.slice(0, PAGE_SIZE);
      const peerOf = (item) => item.authorUid === uid ? item.recipientUid : item.authorUid;
      const available = page.filter((snapshot) => !snapshot.data().accountRemoved);
      const peerUids = [...new Set(available.map((snapshot) => peerOf(snapshot.data())))];
      const members = peerUids.length ? await transaction.getAll(...peerUids.map((peerUid) => memberRef(teamRef, peerUid))) : [];
      const active = new Set(members.filter((member) => READER_ROLES.has(member.data()?.role)).map((member) => member.id));
      const items = available.flatMap((snapshot) => {
        const item = snapshot.data();
        const peerUid = peerOf(item);
        if (!active.has(peerUid)) return [];
        const isAuthor = item.authorUid === uid;
        return [{ id: snapshot.id, kind: item.kind, peerUid, heading: item.heading,
          latestReplyPreview: item.latestReplyPreview, updatedAtMillis: item.updatedAt.toMillis(),
          unread: isAuthor ? item.latestIncomingForAuthor > item.authorReadThrough
            : item.latestIncomingForRecipient > item.recipientReadThrough,
          awaitingTeacherReply: Boolean(item.awaitingTeacherUid), completed: Boolean(item.teacherCompletedAt) }];
      });
      const last = page.at(-1);
      const nextCursor = matches.size > PAGE_SIZE ? {
        id: last.id, seconds: last.get(orderField).seconds, nanoseconds: last.get(orderField).nanoseconds,
      } : null;
      return { items, nextCursor };
    }, { readOnly: true });
  }

  async function setPlayerConversations(request) {
    const { uid, data, teamRef } = context(request);
    if (typeof data.enabled !== "boolean") throw invalid();
    return firestore.runTransaction(async (transaction) => {
      const [team, member] = await transaction.getAll(teamRef, memberRef(teamRef, uid));
      requireTeamAndReaders(team, member);
      if (!TEACHER_ROLES.has(member.data().role)) throw denied();
      requireStableTeam(team);
      if ((team.data().tacticalPlayerConversationsEnabled === true) !== data.enabled) {
        transaction.update(teamRef, { tacticalPlayerConversationsEnabled: data.enabled });
      }
      return { enabled: data.enabled };
    });
  }

  const involvingAccount = (uid) => firestore.collectionGroup("tacticalConversations").where("participantUids", "array-contains", uid);

  async function relatedTeamIds(uid) {
    const teams = new Set();
    const base = involvingAccount(uid).select().orderBy(FieldPath.documentId()).limit(100);
    let page = await base.get();
    while (page.size) {
      for (const item of page.docs) teams.add(item.ref.parent.parent.id);
      if (page.size < 100) break;
      page = await base.startAfter(page.docs.at(-1)).get();
    }
    return [...teams];
  }

  async function anonymizeTeam(teamRef, uid) {
    const pending = conversations(teamRef).where("participantUids", "array-contains", uid).select().limit(20);
    let count = 0;
    for (let page = await pending.get(); page.size; page = await pending.get()) {
      for (const item of page.docs) {
        const ref = item.ref;
        const closed = await firestore.runTransaction(async (transaction) => {
          const thread = (await transaction.get(ref)).data();
          if (!thread?.participantUids.includes(uid)) return false;
          if (!thread.accountRemoved) transaction.update(ref, { accountRemoved: true });
          return true;
        });
        if (!closed) continue;
        const replies = ref.collection("tacticalConversationReplies").where("senderUid", "==", uid).select().limit(100);
        for (let messages = await replies.get(); messages.size; messages = await replies.get()) {
          const batch = firestore.batch();
          messages.docs.forEach((message) => batch.update(message.ref, { senderUid: null }));
          await batch.commit();
          count += messages.size;
        }
        // Keep the UID in the account lookup until the replies have been scrubbed.
        count += await firestore.runTransaction(async (transaction) => {
          const thread = (await transaction.get(ref)).data();
          if (!thread?.participantUids.includes(uid)) return 0;
          transaction.update(ref, { participantUids: FieldValue.arrayRemove(uid), awaitingTeacherUid: null,
            [thread.authorUid === uid ? "authorUid" : "recipientUid"]: null, fingerprint: FieldValue.delete(),
            teacherCompletedAt: FieldValue.delete() });
          return 1;
        });
      }
    }
    return count;
  }

  return { create, reply, markRead, complete, list, setPlayerConversations, relatedTeamIds, anonymizeTeam };
}

module.exports = { createTacticalConversationBackend };
