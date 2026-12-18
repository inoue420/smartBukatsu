export const DEFAULT_CLIP_PRE_SECONDS = 5;
export const DEFAULT_CLIP_POST_SECONDS = 3;
export const DEFAULT_TAGS = ["得点", "罰則", "2min", "ナイス"];

export const normalizeClipSeconds = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : fallback;
};

export const splitTagLabel = (label) => [
  ...new Set(String(label || "").split("+").map((tag) => tag.trim()).filter(Boolean)),
];

export function getRecordedTagOptions(project, group) {
  if (group?.tags?.length) return group.tags;
  return project.quickTags?.length ? project.quickTags : DEFAULT_TAGS;
}

export function applyRecordedTagEdit(tags, tagId, edit) {
  if (!edit) return tags.filter((tag) => tag.id !== tagId);

  return tags.map((tag) => {
    if (tag.id !== tagId) return tag;

    const { preSeconds, postSeconds, ...rest } = tag;
    return { ...rest, ...edit };
  });
}
