import { doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";
import { applyRecordedTagEdit } from "../utils/recordedTagEditing";
import { canEditRecordedTag } from "../utils/recordedTagPermissions";

const pendingEdits = new Set();
const checkedFields = ["label", "videoTime", "uid", "user", "status", "useCustomClipDuration", "preSeconds", "postSeconds"];

export function mutateProjectRecordedTags(teamId, projectId, change) {
  if (!teamId || !projectId) throw new Error("IDが不足しています");
  const projectRef = doc(db, "teams", teamId, "projects", projectId);
  return runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(projectRef);
    const project = snapshot.data();
    if (!project || project.status === "deleted") return { status: "unavailable" };

    const tags = project.tags ?? [];
    const result = change(tags);
    if (result.status === "saved" && result.tags !== tags) {
      transaction.update(projectRef, { tags: result.tags, updatedAt: serverTimestamp() });
    }
    return result;
  });
}

export async function saveProjectRecordedTag(teamId, projectId, originalTag, edit, getViewer) {
  const key = JSON.stringify([teamId, projectId, originalTag.id]);
  if (pendingEdits.has(key)) return { status: "pending" };
  pendingEdits.add(key);
  try {
    return await mutateProjectRecordedTags(teamId, projectId, (tags) => {
      const latest = tags.find((tag) => tag.id === originalTag.id);
      const viewer = getViewer();
      if (!viewer || !canEditRecordedTag(latest, viewer)) return { status: "unavailable" };
      if (checkedFields.some((field) => latest[field] !== originalTag[field])) return { status: "conflict" };
      return { status: "saved", tags: applyRecordedTagEdit(tags, originalTag.id, edit) };
    });
  } finally {
    pendingEdits.delete(key);
  }
}
