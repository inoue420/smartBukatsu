const { canViewChannel, audienceForChannel, ACTIVE_MEMBER_ROLES } = require("./workspaceAudience");
const { addMonthsIso } = require("./attachmentExpiryCore");

const root = "workspacePostAttachments";
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const fallback = { id: "ch_1", name: "全体連絡", isReadOnly: true, memberAudience: "all" };
const channels = team => team?.channels?.length ? team.channels : [fallback];

function permitted(team, channel, member, members, posting) {
  if (!team || !channel || !member || team.membershipBatchPending ||
      !ACTIVE_MEMBER_ROLES.includes(member.role || "member") ||
      !canViewChannel(channel, member, members)) return false;
  return !posting || (team.workspaceImagesEnabled !== false && (!channel.isReadOnly ||
    ["owner", "admin", "staff", "captain"].includes(member.role)));
}

function readable(post, uid, now) {
  return post?.status === "sent" && post.moderationStatus !== "hidden" &&
    post.visibleToUids?.includes(uid) && validId(post.imageBatch) &&
    post.attachments?.length > 0 && Date.parse(post.attachments[0].expiresAt) > now;
}

// Accept JPEG frames produced by the mobile encoder. Bound both bytes and dimensions.
function jpeg(value, edge, limit) {
  if (typeof value !== "string" || value.length > Math.ceil(limit / 3) * 4) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 12 || bytes.length > limit || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  let dimensions;
  for (let i = 2; i + 4 < bytes.length;) {
    if (bytes[i] !== 255) return null;
    const marker = bytes[i + 1], size = bytes.readUInt16BE(i + 2);
    if (size < 2 || i + 2 + size >= bytes.length) return null;
    if (marker === 0xda) return dimensions && { bytes, ...dimensions };
    if (marker === 0xc0 || marker === 0xc2) {
      if (size < 11 || dimensions) return null;
      const width = bytes.readUInt16BE(i + 7), height = bytes.readUInt16BE(i + 5);
      if (!width || !height || Math.max(width, height) > edge) return null;
      dimensions = { width, height };
    }
    i += size + 2;
  }
  return null;
}

function createWorkspaceImages({ firestore, getStorage, FieldValue, HttpsError, inspectUserContent }) {
  const queue = firestore.collection("workspaceImageBatches");
  const file = (batch, id, small) => getStorage().bucket().file(
    `${root}/${batch.teamId}/${batch.postId}/${id}${small ? "_thumb" : ""}.jpg`);
  function check(ok, code = "permission-denied") {
    if (!ok) throw new HttpsError(code, "画像・投稿内容と掲示板の権限を確認してください。");
  }
  function context(request) {
    const uid = request.auth?.uid;
    check(uid, "unauthenticated");
    const { teamId, postId } = request.data || {};
    check(validId(teamId) && /^img_[a-zA-Z0-9]{20}$/.test(postId), "invalid-argument");
    const team = firestore.collection("teams").doc(teamId);
    return { uid, teamId, postId, team, post: team.collection("workspacePosts").doc(postId) };
  }

  async function access(tx, ctx, channelId, posting, needAudience = false) {
    const { team, uid } = ctx;
    const data = (await tx.get(team)).data();
    const channel = channels(data).find(item => item.id === channelId);
    const collection = team.collection("members");
    const legacyGroup = channel?.shareScope === "group" && !channel.allowedRoleGroups?.length;
    const docs = needAudience || legacyGroup ? (await tx.get(collection)).docs : [await tx.get(collection.doc(uid))];
    const members = docs.filter(doc => doc.exists).map(doc => ({ ...doc.data(), uid: doc.id }));
    const member = members.find(item => item.uid === uid);
    check(permitted(data, channel, member, members, posting));
    return { channel, member, members };
  }

  async function submit(request) {
    const ctx = context(request);
    const { uid, teamId, postId, post } = ctx;
    const { images, content, channelId, mentionedUids, replyTo } = request.data;
    check(uid === request.data.uid);
    check(typeof content === "string" && content.trim() && !inspectUserContent(content).blockedReasons.length &&
      Array.isArray(images) && images.length >= 1 && images.length <= 3, "invalid-argument");
    const existing = snapshot => {
      if (!snapshot.exists) return false;
      const saved = snapshot.data();
      check(saved.authorUid === uid && saved.imageBatch && saved.channelId === channelId &&
        saved.content === content && saved.status === "sent", "already-exists");
      return true;
    };
    if (existing(await post.get())) return { postId };
    await firestore.runTransaction(async tx => {
      await access(tx, ctx, channelId, true);
    }, { readOnly: true });
    const batchRef = queue.doc();
    const expiresAt = addMonthsIso(Date.now(), 3);
    const files = images.map((image, index) => {
      const full = jpeg(image?.full, 1600, 3 * 1024 * 1024);
      const thumb = jpeg(image?.thumb, 400, 512 * 1024);
      check(full && thumb, "invalid-argument");
      return { id: batchRef.id + "_" + index, full, thumb };
    });
    // Each attempt has its own immutable objects. Failed or racing attempts expire separately.
    const batch = { teamId, postId, channelId, ids: files.map(item => item.id) };
    await batchRef.create({ ...batch, due: Date.now() + 3600000 });
    await Promise.all(files.flatMap(({ id, full, thumb }) => [full, thumb].map((image, i) =>
      file(batch, id, i).save(image.bytes, { resumable: false, contentType: "image/jpeg",
        metadata: { cacheControl: "private,no-store" } }))));
    await firestore.runTransaction(async tx => {
      if (existing(await tx.get(post))) return;
      const { channel, member, members } = await access(tx, ctx, channelId, true, true);
      const audience = audienceForChannel(channel, members, uid);
      const roleLabel = { owner: "監督", admin: "管理者", staff: "コーチ", captain: "キャプテン", guardian: "保護者" }[member.role];
      const reader = member.name || "ゲスト";
      const user = roleLabel ? reader + "(" + roleLabel + ")" : reader;
      const eligible = audience.readTargetUids.includes(uid);
      const timestamp = FieldValue.serverTimestamp();
      tx.create(post, {
        id: postId, authorUid: uid, user, content, channelId, channel: channel.name, ...audience,
        mentionedUids: audience.visibleToUids.filter(id => Array.isArray(mentionedUids) && mentionedUids.includes(id)),
        replyTo: typeof replyTo?.content === "string" && typeof replyTo.user === "string"
          ? { content: replyTo.content, user: replyTo.user } : null,
        readBy: eligible ? [reader] : [], readByUids: eligible ? [uid] : [],
        replies: [], reactions: {}, reactionPrivacyVersion: 1, status: "sent", isPinned: false,
        createdAt: timestamp, updatedAt: timestamp, imageBatch: batchRef.id,
        attachments: files.map(({ id, full }) => ({ id, type: "image", width: full.width,
          height: full.height, size: full.bytes.length, expiresAt })),
      });
      tx.update(batchRef, { published: true, due: Date.parse(expiresAt) });
    });
    return { postId };
  }

  async function read(request) {
    const ctx = context(request);
    const { imageId, imageIds, small } = request.data;
    const grouped = imageIds !== undefined;
    const ids = grouped ? imageIds : [imageId];
    check((!grouped || small === true) && Array.isArray(ids) &&
      ids.length >= 1 && ids.length <= 3 && ids.every(validId) &&
      new Set(ids).size === ids.length, "invalid-argument");
    const batch = await firestore.runTransaction(async tx => {
      const post = (await tx.get(ctx.post)).data();
      check(readable(post, ctx.uid, Date.now()) &&
        ids.every(id => post.attachments.some(item => item.id === id)));
      await access(tx, ctx, post.channelId, false);
      return { teamId: ctx.teamId, postId: ctx.postId };
    }, { readOnly: true });
    const images = await Promise.all(ids.map(async id => {
      const [bytes] = await file(batch, id, small === true).download();
      return { id, base64: bytes.toString("base64") };
    }));
    return grouped ? { images } : { base64: images[0].base64 };
  }

  async function remove(snapshot) {
    if (!snapshot.exists) return;
    const batch = snapshot.data();
    await Promise.all(batch.ids.flatMap(id => [true, false].map(small =>
      file(batch, id, small).delete({ ignoreNotFound: true }))));
    await snapshot.ref.delete();
  }
  async function postChanged(event) {
    const before = event.data.before.data(), after = event.data.after.data();
    if (!before?.imageBatch || (after && after.status !== "deleted")) return;
    await remove(await queue.doc(before.imageBatch).get());
  }
  async function teamChanged(event) {
    const before = event.data.before.data(), after = event.data.after.data();
    const removed = channels(before).filter(old => !after || !channels(after).some(c => c.id === old.id));
    if (!removed.length && after) return;
    const batches = await queue.where("teamId", "==", event.params.teamId).get();
    for (const doc of batches.docs) {
      if (doc.data().published && (!after || removed.some(c => c.id === doc.data().channelId))) await remove(doc);
    }
  }
  async function cleanup() {
    const due = await queue.where("due", "<=", Date.now()).limit(200).get();
    let failed = 0;
    for (const doc of due.docs) {
      try {
        await remove(doc);
      } catch {
        failed++;
        // Leave the record for retry, behind other already overdue batches.
        await doc.ref.update({ due: Date.now() + 15 * 60 * 1000 }).catch(() => {});
      }
    }
    const counts = { attempted: due.docs.length, failed };
    if (failed) console.warn("Workspace image cleanup failures", counts);
    return counts;
  }
  return { submit, read, postChanged, teamChanged, cleanup };
}

module.exports = { createWorkspaceImages, permitted, readable, jpeg };
