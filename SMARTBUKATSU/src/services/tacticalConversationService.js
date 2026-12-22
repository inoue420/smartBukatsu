import { collection, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { cloudFunctions, db } from "../firebase";
import { measuredOnSnapshot } from "./firestoreSubscription";

const PAGE_SIZE = 30;
const thread = (teamId, conversationId) => doc(db, "teams", teamId, "tacticalConversations", conversationId);
const replies = (teamId, conversationId) => collection(thread(teamId, conversationId), "tacticalConversationReplies");
const fromDocument = (snapshot) => snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null;
const call = async (name, teamId, args) => (await httpsCallable(cloudFunctions, name)({ ...args, teamId })).data;

export const listTacticalConversations = (teamId, args) => call("listTacticalConversations", teamId, args);
export const createTacticalConversation = (teamId, args) => call("createTacticalConversation", teamId, args);
export const replyTacticalConversation = (teamId, args) => call("replyTacticalConversation", teamId, args);
export const markTacticalConversationRead = (teamId, conversationId, throughSequence) =>
  call("markTacticalConversationRead", teamId, { conversationId, throughSequence });
export const completeTacticalConversation = (teamId, conversationId, expectedSequence) =>
  call("completeTacticalConversation", teamId, { conversationId, expectedSequence });
export const setTacticalPlayerConversations = (teamId, enabled) => call("setTacticalPlayerConversations", teamId, { enabled });

export function subscribeTacticalConversation(teamId, conversationId, next, error) {
  return measuredOnSnapshot("tacticalConversation", thread(teamId, conversationId), (snapshot) => {
    if (!snapshot.metadata.fromCache) next(fromDocument(snapshot));
  }, error, { includeMetadataChanges: true });
}

export async function readTacticalConversationReply(teamId, conversationId, replyId) {
  return fromDocument(await getDocFromServer(doc(replies(teamId, conversationId), replyId)));
}

export async function readTacticalConversationReplies(teamId, conversationId, { sequence, older = false }) {
  const snapshot = await getDocsFromServer(query(replies(teamId, conversationId),
    where("sequence", older ? "<" : ">", sequence), orderBy("sequence", older ? "desc" : "asc"), limit(PAGE_SIZE)));
  const page = snapshot.docs.map(fromDocument);
  return older ? page.reverse() : page;
}

export async function readInitialConversationHistory(teamId, thread, uid, target) {
  const author = thread.authorUid === uid;
  const through = author ? thread.authorReadThrough : thread.recipientReadThrough;
  const incoming = author ? thread.latestIncomingForAuthor : thread.latestIncomingForRecipient;
  const page = (sequence, older) => readTacticalConversationReplies(teamId, thread.id, { sequence, older });
  const targetReply = target?.replyId ? await readTacticalConversationReply(teamId, thread.id, target.replyId) : null;
  const targetMissing = Boolean(target?.replyId && !targetReply);
  if (targetReply) {
    return { items: await page(Math.max(1, targetReply.sequence - 6)), anchor: targetReply.sequence, through };
  }
  if (target?.question || targetMissing || !through || thread.latestSequence === 1) {
    return { items: await page(1), anchor: 1, through, targetMissing };
  }
  if (incoming > through) {
    let cursor = through;
    while (cursor < incoming) {
      const items = await page(cursor);
      const unread = items.find((reply) => reply.senderUid !== uid);
      if (unread) return { items, anchor: unread.sequence, through };
      if (items.length === 0) break;
      cursor = items.at(-1).sequence;
    }
  }
  const items = await page(thread.latestSequence + 1, true);
  return { items, anchor: items.at(-1)?.sequence ?? 1, through };
}

export function subscribeConversationSources(teamId, ids, next, error) {
  const batches = [];
  for (let index = 0; index < ids.length; index += 30) batches.push(ids.slice(index, index + 30));
  if (!batches.length) { next([]); return () => {}; }
  const received = new Map();
  const videos = collection(db, "teams", teamId, "projects");
  const stops = batches.map((batch, index) => measuredOnSnapshot("projectReferences",
    query(videos, where(documentId(), "in", batch)), (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      received.set(index, snapshot.docs.map(fromDocument));
      if (received.size === batches.length) next([...received.values()].flat());
    }, error, { includeMetadataChanges: true }));
  return () => stops.forEach((stop) => stop());
}
