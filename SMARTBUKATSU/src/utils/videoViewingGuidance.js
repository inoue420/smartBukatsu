const { canViewRecordedTag, isRecordedTagOwner } = require("./recordedTagPermissions");

function viewingPermissions(role, canUploadVideos = false) {
  return {
    canCreate: ["owner", "admin", "staff", "captain"].includes(role) ||
      (["member", "guardian"].includes(role) && Boolean(canUploadVideos)),
    canAdd: ["owner", "admin", "staff"].includes(role),
  };
}

function canManageViewingProject(viewer) {
  return ["owner", "admin", "staff", "captain"].includes(viewer.userRole) ||
    (["member", "guardian"].includes(viewer.userRole) &&
      Boolean(viewer.canUploadVideos || viewer.canEditTags));
}

function canViewVideo(video, role) {
  return Boolean(video?.id && video.status !== "deleted" &&
    (video.participants !== "coach" || ["owner", "admin", "staff"].includes(role)));
}

function canUseViewingVideo(video, viewer) {
  return canViewVideo(video, viewer.userRole) && Boolean(video.videoUrl);
}

function hasViewingTags(video, viewer) {
  return canUseViewingVideo(video, viewer) &&
    (video.tags || []).some((tag) => canViewRecordedTag(tag, viewer));
}

function ownPrivateTagCount(videos, viewer) {
  return videos.reduce((count, video) => count + (video.tags || []).filter(
    (tag) => tag.status === "private" && isRecordedTagOwner(tag, viewer),
  ).length, 0);
}

module.exports = { viewingPermissions, canManageViewingProject, canViewVideo, canUseViewingVideo, hasViewingTags, ownPrivateTagCount };
