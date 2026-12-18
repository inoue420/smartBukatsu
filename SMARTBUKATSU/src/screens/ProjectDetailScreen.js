import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Modal,
  Keyboard,
  Alert,
  StatusBar,
  useWindowDimensions,
  InputAccessoryView,
  Button,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import GuideHelpLink from "../components/GuideHelpLink";
import RecordedTagEditor from "../components/RecordedTagEditor";
import { getCompactTagLayout, useVideoTagSize, VideoTagSizeButton } from "../components/VideoTagSize";
import VideoViewingRegistrationModal, { ViewingProjectPicker } from "../components/VideoViewingRegistrationModal";
import { useVideoViewingRegistration } from "../hooks/useVideoViewingRegistration";
import { hasViewingTags, viewingPermissions } from "../utils/videoViewingGuidance";
import { inspectVideoUrl } from "../utils/videoUrl";
import { usePreventRemove, useIsFocused } from "@react-navigation/native";
import { subscribeProjectsByIds } from "../services/historyDataService";
import { Video, ResizeMode } from "expo-av";
import YoutubePlayer from "react-native-youtube-iframe";
import { randomUUID } from "expo-crypto";

import { useAuth } from "../AuthContext";
import { useAds } from "../ads/AdManager";
import { auth } from "../firebase";
import { updateProject } from "../services/firestoreService";
import { mutateProjectRecordedTags, saveProjectRecordedTag } from "../services/recordedTagService";
import { useVideoFullscreenOrientation } from "../hooks/useVideoFullscreenOrientation";
import {
  DEFAULT_CLIP_POST_SECONDS, DEFAULT_CLIP_PRE_SECONDS,
  DEFAULT_TAGS, getRecordedTagOptions, normalizeClipSeconds, splitTagLabel,
} from "../utils/recordedTagEditing";
import {
  isRecordedTagOwner,
  canViewRecordedTag,
  canEditRecordedTag,
} from "../utils/recordedTagPermissions";

// Trial: set false and reload to restore the inline-only viewing guidance.
const POST_PUBLISH_VIEWING_PROMPT_ENABLED = true;

const ProjectDetailScreen = ({
  route,
  navigation,
  currentUser,
  currentUserUid = "",
  projects: baseProjects,
  setProjects,
  tagGroups = [],
  userProfiles = {},
}) => {
  const focused = useIsFocused();
  const { showAfterTagPublication, setInterstitialBlocked } = useAds();
  const playbackBlockKey = useRef(Symbol("video-playback"));
  const publicationAdBusy = useRef(false);
  const [referencedProjects, setReferencedProjects] = useState([]);
  const projects = useMemo(() => [...new Map([...referencedProjects, ...(baseProjects || [])].map((item) => [item.id, item])).values()], [baseProjects, referencedProjects]);
  const {
    project: routeProject,
    userRole: routeUserRole = "member",
    canEditTags: routeCanEditTags = false,
    editRecordedTagId,
  } = route.params || {};
  const currentUserProfile = Object.values(userProfiles).find((profile) => profile?.uid === currentUserUid) || {};
  const userRole = global.TEST_ROLE || currentUserProfile.role || routeUserRole;
  const canEditTags = currentUserProfile.canEditTags !== undefined ? Boolean(currentUserProfile.canEditTags) : routeCanEditTags;

  const project =
    projects?.find((p) => p.id === routeProject?.id) || routeProject || {};
  const projectTitle = project.title || "未定の動画";
  const projectVideoUrl = project.videoUrl || "";

  const { activeTeamId } = useAuth();
  useEffect(() => {
    setReferencedProjects([]);
    if (!focused || !activeTeamId || !routeProject?.id) return undefined;
    let active = true;
    const stop = subscribeProjectsByIds(activeTeamId, [routeProject.id], (items) => { if (active) setReferencedProjects(items); }, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, focused, routeProject?.id]);

  const [localTags, setLocalTags] = useState(project.tags || []);

  const activeTagGroups = useMemo(
    () => tagGroups.filter((group) => group.status !== "deleted"),
    [tagGroups],
  );

  const selectedTagGroup = useMemo(() => {
    if (!project.tagGroupId) return null;
    return activeTagGroups.find((group) => group.id === project.tagGroupId) || null;
  }, [activeTagGroups, project.tagGroupId]);

  const currentQuickTags = useMemo(() => getRecordedTagOptions(project, selectedTagGroup),
    [project, selectedTagGroup]);

  const [quickTags, setQuickTags] = useState(currentQuickTags);
  const usesTagGroup = Boolean(project.tagGroupId);
  const activeTagGroupName =
    selectedTagGroup?.name || project.tagGroupName || "基本タグ";

  const [selectedQuickTags, setSelectedQuickTags] = useState([]);
  const [isRecordingTag, setIsRecordingTag] = useState(false);
  const isRecordingTagRef = useRef(false);
  const [isSharingTags, setIsSharingTags] = useState(false);
  const isSharingTagsRef = useRef(false);
  const [viewingDialogOpen, setViewingDialogOpen] = useState(false);
  const [postPublishPromptPending, setPostPublishPromptPending] = useState(null);
  const [viewingDialogStartsWithPrompt, setViewingDialogStartsWithPrompt] = useState(false);
  const [viewingChoices, setViewingChoices] = useState(null);
  const [openingViewing, setOpeningViewing] = useState(false);
  const openingViewingRef = useRef(false);
  const viewingScreenActive = useRef(focused);
  useEffect(() => {
    viewingScreenActive.current = focused;
    if (!focused) { setViewingDialogOpen(false); setViewingChoices(null); setPostPublishPromptPending(null); }
    return () => { viewingScreenActive.current = false; };
  }, [focused]);
  const [editingRecordedTag, setEditingRecordedTag] = useState(null);
  const registeredTagSet = useMemo(() => new Set(quickTags), [quickTags]);

  const getUnregisteredTags = useCallback(
    (tag) => splitTagLabel(tag.label).filter((label) => !registeredTagSet.has(label)),
    [registeredTagSet],
  );

  const initialPreSec = normalizeClipSeconds(
    project.clipPreSeconds,
    DEFAULT_CLIP_PRE_SECONDS,
  );
  const initialPostSec = normalizeClipSeconds(
    project.clipPostSeconds,
    DEFAULT_CLIP_POST_SECONDS,
  );
  const [preSec, setPreSec] = useState(initialPreSec);
  const [postSec, setPostSec] = useState(initialPostSec);
  const [savedClipSettings, setSavedClipSettings] = useState({
    projectId: project.id,
    preSeconds: initialPreSec,
    postSeconds: initialPostSec,
  });
  const isSavingClipSettingsRef = useRef(false);

  const { width, height, fontScale = 1 } = useWindowDimensions();
  const isLandscape = width > height;
  const { size: tagSize } = useVideoTagSize();
  const compactTags = getCompactTagLayout(tagSize, { landscape: isLandscape });

  const [isSideUiVisible, setIsSideUiVisible] = useState(false);
  const [playerSize, setPlayerSize] = useState({ width: 0, height: 0 });
  const fullscreenVideoWidth = Math.min(playerSize.width, playerSize.height * 16 / 9);
  const fullscreenVideoHeight = Math.min(playerSize.height, playerSize.width * 9 / 16);
  // The WebView and its native container must use the same frame as the iframe.
  const fullscreenWebViewFrame = { flex: 0, width: fullscreenVideoWidth, height: fullscreenVideoHeight };
  const [toastMessage, setToastMessage] = useState(null);
  const toastTimeoutRef = useRef(null);

  const canEditVideoTags =
    ["owner", "admin", "staff", "captain"].includes(userRole) ||
    (["guardian", "member"].includes(userRole) && Boolean(canEditTags));

  const roleNameMap = {
    owner: `${currentUser}(監督)`,
    admin: `${currentUser}(管理者)`,
    staff: `${currentUser}(コーチ)`,
    captain: `${currentUser}(キャプテン)`,
    guardian: `${currentUser}(保護者)`,
    member: currentUser,
  };
  const displayUserName = roleNameMap[userRole] || currentUser;
  const tagViewer = { userRole, canEditTags, currentUserUid, displayUserName };
  const viewingViewer = { ...tagViewer, canUploadVideos: Boolean(currentUserProfile.canUploadVideos) };
  const viewingAccess = viewingPermissions(viewingViewer.userRole, viewingViewer.canUploadVideos);
  const viewingVideo = { ...project, tags: localTags };
  const hasTagsForViewing = hasViewingTags(viewingVideo, viewingViewer);
  const viewingRegistration = useVideoViewingRegistration(activeTeamId, hasTagsForViewing ? [project.id] : [], focused);
  useEffect(() => {
    if (!postPublishPromptPending) return;
    if (!POST_PUBLISH_VIEWING_PROMPT_ENABLED || !focused || !hasTagsForViewing || viewingRegistration.status === "error" ||
        postPublishPromptPending.teamId !== activeTeamId || postPublishPromptPending.projectId !== project.id ||
        postPublishPromptPending.uid !== currentUserUid) {
      setPostPublishPromptPending(null);
      return;
    }
    if (isSharingTags || publicationAdBusy.current || viewingRegistration.status !== "ready") return;
    setPostPublishPromptPending(null);
    if (viewingRegistration.byVideo[project.id]?.length || !(viewingAccess.canCreate || viewingAccess.canAdd)) return;
    setViewingDialogStartsWithPrompt(true);
    setViewingDialogOpen(true);
  }, [postPublishPromptPending, focused, activeTeamId, currentUserUid, hasTagsForViewing, isSharingTags, project.id,
    viewingRegistration.status, viewingRegistration.byVideo, viewingAccess.canCreate, viewingAccess.canAdd]);
  const recordedTagStateRef = useRef(null);
  recordedTagStateRef.current = { tags: localTags, viewer: tagViewer, canEditVideoTags };

  const getEditableRecordedTag = (id) => {
    if (!id) return null;
    const { tags, viewer } = recordedTagStateRef.current;
    const tag = tags.find((item) => item.id === id);
    return canEditRecordedTag(tag, viewer) ? tag : null;
  };

  const [videoUri, setVideoUri] = useState(null);
  const [youtubeVideoId, setYoutubeVideoId] = useState(null);
  const [videoDuration, setVideoDuration] = useState(15 * 60);
  const videoRef = useRef(null);
  const youtubeRef = useRef(null);

  const [videoTime, setVideoTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [nativePlaying, setNativePlaying] = useState(false);
  const playerIdentity = JSON.stringify([activeTeamId, currentUserUid, project.id, projectVideoUrl]);
  const playerIdentityRef = useRef(playerIdentity);
  playerIdentityRef.current = playerIdentity;
  const resetPlayback = () => {
    if (playerIdentityRef.current !== playerIdentity) return;
    setIsPlaying(false); setNativePlaying(false);
    setInterstitialBlocked?.(playbackBlockKey.current, false);
  };
  useEffect(() => { resetPlayback(); }, [playerIdentity]);
  useEffect(() => {
    setInterstitialBlocked?.(playbackBlockKey.current, focused && (isPlaying || nativePlaying));
    return () => setInterstitialBlocked?.(playbackBlockKey.current, false);
  }, [focused, isPlaying, nativePlaying, setInterstitialBlocked]);
  const adSafety = useRef(null);

  useEffect(() => { if (!focused) { resetPlayback(); void videoRef.current?.pauseAsync?.().catch(() => {}); } }, [focused]);

  const [isAddQuickTagModalVisible, setIsAddQuickTagModalVisible] =
    useState(false);
  const [newQuickTagName, setNewQuickTagName] = useState("");
  adSafety.current = { focused, teamId: activeTeamId, projectId: project.id, uid: currentUserUid, isPlaying: isPlaying || nativePlaying,
    modal: viewingDialogOpen || Boolean(viewingChoices) || Boolean(editingRecordedTag) || isAddQuickTagModalVisible };

  const showToast = (message) => {
    setToastMessage(message);
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 2000);
  };

  const hasUnsavedClipSettings = canEditVideoTags && (
    savedClipSettings.projectId !== project.id ||
    savedClipSettings.preSeconds !== preSec ||
    savedClipSettings.postSeconds !== postSec);

  const saveGlobalClipSettings = useCallback(async () => {
    if (!canEditVideoTags || !project.id || isSavingClipSettingsRef.current) return false;

    const nextPreSec = normalizeClipSeconds(preSec, DEFAULT_CLIP_PRE_SECONDS);
    const nextPostSec = normalizeClipSeconds(
      postSec,
      DEFAULT_CLIP_POST_SECONDS,
    );

    isSavingClipSettingsRef.current = true;
    try {
      const safeTeamId = activeTeamId || "test_team";
      await updateProject(safeTeamId, project.id, {
        clipPreSeconds: nextPreSec,
        clipPostSeconds: nextPostSec,
      });

      setPreSec(nextPreSec);
      setPostSec(nextPostSec);
      setSavedClipSettings({
        projectId: project.id,
        preSeconds: nextPreSec,
        postSeconds: nextPostSec,
      });
      setProjects?.((prev) =>
        prev.map((item) =>
          item.id === project.id
            ? {
                ...item,
                clipPreSeconds: nextPreSec,
                clipPostSeconds: nextPostSec,
              }
            : item,
        ),
      );
      return true;
    } catch (error) {
      Alert.alert(
        "保存エラー",
        "全体の切り抜き時間を保存できませんでした。通信状態を確認して、もう一度お試しください。",
      );
      return false;
    } finally {
      isSavingClipSettingsRef.current = false;
    }
  }, [activeTeamId, canEditVideoTags, postSec, preSec, project.id, setProjects]);

  const openViewingProject = (target) => {
    if (!viewingScreenActive.current) return;
    setViewingChoices(null);
    setViewingDialogOpen(false);
    setIsPlaying(false);
    navigation.navigate("ProjectList", { viewingProjectId: target.id, viewingTeamId: activeTeamId });
  };

  const handleViewTaggedScenes = async () => {
    if (openingViewingRef.current || isRecordingTagRef.current || isSharingTagsRef.current ||
        viewingRegistration.status !== "ready") return;
    openingViewingRef.current = true; setOpeningViewing(true);
    try {
      if (hasUnsavedClipSettings && !(await saveGlobalClipSettings())) return;
      if (!viewingScreenActive.current) return;
      const matches = viewingRegistration.byVideo[project.id] || [];
      if (matches.length === 1) openViewingProject(matches[0]);
      else if (matches.length > 1) setViewingChoices(matches);
      else if (viewingAccess.canCreate || viewingAccess.canAdd) {
        setViewingDialogStartsWithPrompt(false);
        setViewingDialogOpen(true);
      }
    } finally {
      openingViewingRef.current = false; setOpeningViewing(false);
    }
  };

  usePreventRemove(hasUnsavedClipSettings, ({ data }) => {
    if (isSavingClipSettingsRef.current) return;

    saveGlobalClipSettings().then((saved) => {
      if (!saved) return;
      setTimeout(() => navigation.dispatch(data.action), 0);
    });
  });

  useEffect(() => {
    const updatedProject = projects?.find((p) => p.id === routeProject?.id);
    if (updatedProject) {
      const updatedGroup = updatedProject.tagGroupId
        ? activeTagGroups.find((group) => group.id === updatedProject.tagGroupId)
        : null;
      setLocalTags(updatedProject.tags || []);
      setQuickTags(
        updatedGroup?.tags?.length
          ? updatedGroup.tags
          : updatedProject.quickTags || DEFAULT_TAGS,
      );
    } else {
      setQuickTags(currentQuickTags);
    }
  }, [projects, routeProject?.id, activeTagGroups, currentQuickTags]);

  useEffect(() => {
    if (projectVideoUrl) {
      const url = projectVideoUrl.trim();
      const extractedId = inspectVideoUrl(url)?.youtubeVideoId;
      if (extractedId) {
        setYoutubeVideoId(extractedId);
        setVideoUri(null);
      } else {
        setVideoUri(url);
        setYoutubeVideoId(null);
      }
    } else {
      setVideoUri(null);
      setYoutubeVideoId(null);
    }
  }, [projectVideoUrl]);

  const { openLandscape, closeLandscape: closeLandscapeMode } = useVideoFullscreenOrientation(focused);

  const openLandscapeMode = async () => {
    try {
      await openLandscape();
      setIsSideUiVisible(false);
    } catch (e) {}
  };

  useEffect(() => {
    let interval;
    if (isPlaying && youtubeVideoId) {
      interval = setInterval(async () => {
        if (youtubeRef.current) {
          const currentTime = await youtubeRef.current.getCurrentTime();
          setVideoTime(Math.floor(currentTime));
        }
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isPlaying, youtubeVideoId]);

  useEffect(() => {
    let interval;
    if (isPlaying && videoUri && !youtubeVideoId) {
      interval = setInterval(() => {
        setVideoTime((prev) => prev + 1);
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [isPlaying, videoUri, youtubeVideoId]);

  const formatTime = (seconds) => {
    const m = Math.floor(seconds / 60)
      .toString()
      .padStart(2, "0");
    const s = (Math.floor(seconds) % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  const handlePlaybackStatusUpdate = (status) => {
    if (playerIdentityRef.current !== playerIdentity) return;
    if (!status.isLoaded) { resetPlayback(); return; }
    if (status.isLoaded) {
      // Observe native controls without replacing the requested playback state
      // while the player is buffering.
      setNativePlaying(status.isPlaying === true);
      const currentTime = Math.floor(status.positionMillis / 1000);
      setVideoTime(currentTime);
      if (status.durationMillis) {
        setVideoDuration(Math.floor(status.durationMillis / 1000));
      }
      if (status.didJustFinish) {
        setIsPlaying(false);
      }
    }
  };

  const onYoutubeStateChange = useCallback((state) => {
    if (playerIdentityRef.current !== playerIdentity) return;
    if (state === "playing") setIsPlaying(true);
    else if (state === "paused" || state === "ended") setIsPlaying(false);
  }, [playerIdentity]);

  const jumpToTime = async (seconds) => {
    if (youtubeVideoId && youtubeRef.current) {
      youtubeRef.current.seekTo(seconds, true);
      setIsPlaying(true);
    } else if (videoUri && videoRef.current) {
      await videoRef.current.setPositionAsync(seconds * 1000);
      await videoRef.current.playAsync();
      setIsPlaying(true);
    } else {
      setVideoTime(seconds);
    }
  };

  const skipBackward = async () => {
    const newTime = Math.max(videoTime - 5, 0);
    if (youtubeVideoId && youtubeRef.current)
      youtubeRef.current.seekTo(newTime, true);
    else if (videoUri && videoRef.current)
      await videoRef.current.setPositionAsync(newTime * 1000);
    setVideoTime(newTime);
  };

  const skipForward = async () => {
    let newTime = videoTime + 5;
    if (youtubeVideoId && youtubeRef.current) {
      const dur = await youtubeRef.current.getDuration();
      newTime = Math.min(newTime, dur);
      youtubeRef.current.seekTo(newTime, true);
    } else if (videoUri && videoRef.current) {
      newTime = Math.min(newTime, videoDuration);
      await videoRef.current.setPositionAsync(newTime * 1000);
    }
    setVideoTime(newTime);
  };

  const toggleQuickTag = (tag) => {
    if (!canEditVideoTags) return;
    if (selectedQuickTags.includes(tag)) {
      setSelectedQuickTags(selectedQuickTags.filter((t) => t !== tag));
    } else {
      setSelectedQuickTags([...selectedQuickTags, tag]);
    }
  };

  const recordedTagScope = { teamId: activeTeamId, projectId: project.id, uid: currentUserUid };
  const isCurrentRecordedTagScope = () => adSafety.current?.teamId === recordedTagScope.teamId &&
    adSafety.current?.projectId === recordedTagScope.projectId && adSafety.current?.uid === recordedTagScope.uid;

  const applySavedTags = (tags) => {
    const update = (items) => items.map((item) => item.id === project.id ? { ...item, tags } : item);
    setLocalTags(tags);
    setProjects?.(update);
    setReferencedProjects(update);
  };

  const executeAddTag = async () => {
    if (!canEditVideoTags) return;
    if (selectedQuickTags.length === 0) return;
    if (isRecordingTagRef.current || isSharingTagsRef.current) return;
    const label = selectedQuickTags.join(" + ");

    const newTag = {
      id: `tag_${randomUUID()}`,
      videoTime,
      label,
      user: displayUserName,
      uid: currentUserUid,
      status: "private",
      useCustomClipDuration: false,
    };

    isRecordingTagRef.current = true;
    setIsRecordingTag(true);
    try {
      const safeTeamId = activeTeamId || "test_team";
      const result = await mutateProjectRecordedTags(safeTeamId, project.id, (tags) => {
        if (!isCurrentRecordedTagScope() || !recordedTagStateRef.current.canEditVideoTags) return { status: "unavailable" };
        return { status: "saved", tags: [...tags, newTag].sort((a, b) => a.videoTime - b.videoTime) };
      });
      if (!isCurrentRecordedTagScope()) return;
      if (result.status !== "saved") throw new Error("記録先を更新できません");
      applySavedTags(result.tags);
      setSelectedQuickTags([]);

      showToast(`✅ タグを記録しました（未公開）`);
    } catch (error) {
      if (isCurrentRecordedTagScope()) Alert.alert(
        "記録エラー",
        "タグを記録できませんでした。通信状態を確認して、もう一度お試しください。",
      );
    } finally {
      isRecordingTagRef.current = false;
      setIsRecordingTag(false);
    }
  };

  const handleBulkShareTags = async () => {
    if (publicationAdBusy.current) return;
    if (!canEditVideoTags || isRecordingTagRef.current || isSharingTagsRef.current) return;
    const privateTagIds = new Set(localTags.filter(
      (tag) => tag.status === "private" && isRecordedTagOwner(tag, tagViewer),
    ).map((tag) => tag.id));
    if (!privateTagIds.size) return;

    Alert.alert(
      "一括公開",
      `記録済みの未公開タグ ${privateTagIds.size}件 をすべてチームに公開しますか？`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "公開する",
          onPress: async () => {
            if (isSharingTagsRef.current || isRecordingTagRef.current || !isCurrentRecordedTagScope()) return;
            isSharingTagsRef.current = true;
            setIsSharingTags(true);
            try {
              const safeTeamId = activeTeamId || "test_team";
              const result = await mutateProjectRecordedTags(safeTeamId, project.id, (tags) => {
                const context = recordedTagStateRef.current;
                if (!isCurrentRecordedTagScope() || !context.canEditVideoTags) return { status: "unavailable" };
                const shouldPublish = (tag) => privateTagIds.has(tag.id) && tag.status === "private" &&
                  isRecordedTagOwner(tag, context.viewer);
                if (!tags.some(shouldPublish)) return { status: "unchanged", tags };
                return { status: "saved", tags: tags.map((tag) => shouldPublish(tag) ? { ...tag, status: "shared" } : tag) };
              });
              if (!isCurrentRecordedTagScope()) return;
              if (result.status === "unavailable") throw new Error("公開対象を更新できません");
              applySavedTags(result.tags);
              if (result.status === "unchanged") {
                showToast("公開対象の未公開タグはありません");
                return;
              }
              showToast("📢 チーム全体に一括公開しました！");
              const isCurrent = () => viewingScreenActive.current && adSafety.current?.focused &&
                isCurrentRecordedTagScope() &&
                !adSafety.current.isPlaying && !adSafety.current.modal;
              // Do not interrupt playback or the existing viewing-registration prompt.
              // A skipped ad never retains a pending opportunity.
              publicationAdBusy.current = true;
              void Promise.resolve(showAfterTagPublication?.(isCurrent)).catch(() => false).finally(() => {
                publicationAdBusy.current = false;
                if (POST_PUBLISH_VIEWING_PROMPT_ENABLED && viewingScreenActive.current &&
                    isCurrentRecordedTagScope() &&
                    (viewingAccess.canCreate || viewingAccess.canAdd)) {
                  setPostPublishPromptPending(recordedTagScope); viewingRegistration.retry();
                }
              });
            } catch (error) {
              if (isCurrentRecordedTagScope()) Alert.alert("公開エラー", "タグを公開できませんでした。通信状態を確認して、もう一度お試しください。");
            } finally {
              isSharingTagsRef.current = false;
              setIsSharingTags(false);
            }
          },
        },
      ],
    );
  };

  const handleOpenRecordedTagEditor = (tag) => {
    if (!getEditableRecordedTag(tag.id)) return;
    setEditingRecordedTag({ ...tag });
  };

  const openedRecordedTagRequestRef = useRef(null);
  useEffect(() => {
    if (!editRecordedTagId) {
      openedRecordedTagRequestRef.current = null;
      return;
    }
    const requestKey = `${project.id}:${editRecordedTagId}`;
    if (openedRecordedTagRequestRef.current === requestKey) return;
    openedRecordedTagRequestRef.current = requestKey;
    navigation.setParams({ editRecordedTagId: undefined });
    const sourceProject = projects?.find((item) => item.id === project.id);
    const tag = sourceProject?.tags?.find((item) => item.id === editRecordedTagId);
    if (!sourceProject || sourceProject.status === "deleted" ||
        !canEditRecordedTag(tag, tagViewer)) {
      Alert.alert("編集できません", "対象のタグが削除されたか、編集権限がありません。");
      return;
    }
    handleOpenRecordedTagEditor(tag);
  }, [editRecordedTagId, project.id, projects, userRole, canEditTags,
    currentUserUid, displayUserName, navigation]);

  const commitRecordedTagEdit = async (edit) => {
    if (!getEditableRecordedTag(editingRecordedTag?.id)) return "unavailable";
    const sessionTag = editingRecordedTag;
    const getViewer = () => isCurrentRecordedTagScope() ? recordedTagStateRef.current.viewer : null;
    const { status, tags } = await saveProjectRecordedTag(activeTeamId || "test_team", project.id, sessionTag, edit, getViewer);
    if (status !== "saved" || !isCurrentRecordedTagScope()) return status;
    applySavedTags(tags);
    setEditingRecordedTag((current) => current === sessionTag ? null : current);
    showToast(edit ? "タグを更新しました" : "切り抜きを削除しました");
    return status;
  };

  const handleCreateQuickTag = async () => {
    if (!canEditVideoTags) return;
    if (usesTagGroup) {
      return Alert.alert(
        "タグリストを使用中",
        "この動画はタグリストを使用しています。タグ内容は動画一覧の「タグ編集」から変更してください。",
      );
    }
    const trimmed = newQuickTagName.trim();
    if (trimmed === "") return;
    if (!quickTags.includes(trimmed)) {
      const newQuickTags = [...quickTags, trimmed];
      setQuickTags(newQuickTags);

      if (setProjects) {
        setProjects((prev) =>
          prev.map((p) =>
            p.id === project.id ? { ...p, quickTags: newQuickTags } : p,
          ),
        );
      }

      setNewQuickTagName("");
      setIsAddQuickTagModalVisible(false);
      Keyboard.dismiss();

      try {
        const safeTeamId = activeTeamId || "test_team";
        await updateProject(safeTeamId, project.id, {
          quickTags: newQuickTags,
        });
      } catch (error) {}
    } else {
      setNewQuickTagName("");
      setIsAddQuickTagModalVisible(false);
    }
  };

  const handleDeleteQuickTag = (tagToDelete) => {
    if (!canEditVideoTags) return;
    if (usesTagGroup) return;
    Alert.alert(
      "タグボタンの削除",
      `「${tagToDelete}」ボタンを削除しますか？\n（※過去に付けたタグ履歴は消えません）`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除する",
          style: "destructive",
          onPress: async () => {
            const newQuickTags = quickTags.filter((t) => t !== tagToDelete);
            setQuickTags(newQuickTags);

            if (setProjects) {
              setProjects((prev) =>
                prev.map((p) =>
                  p.id === project.id ? { ...p, quickTags: newQuickTags } : p,
                ),
              );
            }

            try {
              const safeTeamId = activeTeamId || "test_team";
              await updateProject(safeTeamId, project.id, {
                quickTags: newQuickTags,
              });
            } catch (error) {}
          },
        },
      ],
    );
  };

  const renderVideoPlayer = () => (
    <View
      testID="video-player-area"
      style={[styles.videoPlayerArea, isLandscape && styles.fsVideoPlayerArea]}
      onLayout={({ nativeEvent: { layout } }) => {
        const { width: playerWidth, height: playerHeight } = layout;
        if (playerWidth > 0 && playerHeight > 0) {
          setPlayerSize((previous) => previous.width === playerWidth && previous.height === playerHeight
            ? previous : { width: playerWidth, height: playerHeight });
        }
      }}
    >
      {youtubeVideoId ? (
        <View
          style={[
            isLandscape ? styles.fsYoutubeContainer : styles.youtubeContainer,
            { pointerEvents: "auto" },
          ]}
        >
          <YoutubePlayer
            key={playerIdentity}
            ref={youtubeRef}
            height={isLandscape ? fullscreenVideoHeight : 220}
            width={isLandscape ? fullscreenVideoWidth : undefined}
            viewContainerStyle={isLandscape ? [styles.fsYoutubePlayer, {
              left: (playerSize.width - fullscreenVideoWidth) / 2,
              top: (playerSize.height - fullscreenVideoHeight) / 2,
            }] : undefined}
            webViewStyle={isLandscape ? fullscreenWebViewFrame : undefined}
            webViewProps={isLandscape ? {
              containerStyle: fullscreenWebViewFrame,
              automaticallyAdjustContentInsets: false,
              contentInsetAdjustmentBehavior: "never",
              scrollEnabled: false,
            } : undefined}
            play={isPlaying}
            videoId={youtubeVideoId}
            onChangeState={onYoutubeStateChange}
            onError={resetPlayback}
            initialPlayerParams={{ controls: 1, rel: 0 }}
          />
        </View>
      ) : videoUri ? (
        <Video
          key={playerIdentity}
          ref={videoRef}
          source={{ uri: videoUri }}
          style={styles.videoComponent}
          resizeMode={ResizeMode.CONTAIN}
          onPlaybackStatusUpdate={handlePlaybackStatusUpdate}
          useNativeControls={true}
          shouldPlay={isPlaying}
          onError={() => {
            resetPlayback();
            Alert.alert(
              "エラー",
              "このURLは再生できません。\nYouTubeリンクか、直接の動画ファイル(.mp4)を指定してください。",
            );
          }}
        />
      ) : (
        <View style={styles.videoSetupContainer}>
          <Text style={styles.videoPlaceholderText}>
            ※ 動画URLが設定されていません
          </Text>
          <Text style={styles.videoPlaceholderSub}>
            一覧画面で動画を作成し直すか、管理者に確認してください
          </Text>
        </View>
      )}

      {isLandscape && (
        <TouchableOpacity
          style={styles.toggleSideUiBtn}
          onPress={() => setIsSideUiVisible(!isSideUiVisible)}
        >
          <Text style={styles.toggleSideUiBtnText}>
            {isSideUiVisible ? "▶ 隠す" : "◀ タグリスト"}
          </Text>
        </TouchableOpacity>
      )}

      {(youtubeVideoId || videoUri) && (
        <View style={[styles.videoControls, { zIndex: 100 }]}>
          <TouchableOpacity style={styles.skipBtn} onPress={skipBackward}>
            <Text style={styles.skipBtnText}>⏪ 5s</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.skipBtn} onPress={skipForward}>
            <Text style={styles.skipBtnText}>5s ⏩</Text>
          </TouchableOpacity>
          <Text style={styles.videoTimeDisplay}>
            {formatTime(videoTime)}{" "}
            {videoDuration > 0 && !youtubeVideoId
              ? `/ ${formatTime(videoDuration)}`
              : ""}
          </Text>
          <TouchableOpacity
            style={styles.fullscreenBtn}
            onPress={isLandscape ? closeLandscapeMode : openLandscapeMode}
          >
            <Text style={styles.fullscreenBtnText}>
              {isLandscape ? "><" : "[  ]"}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  const renderTaggingContent = () => {
    const visibleTags = localTags.filter(
      (t) => canViewRecordedTag(t, tagViewer),
    );
    const privateTagsCount = localTags.filter(
      (t) => t.status === "private" && isRecordedTagOwner(t, tagViewer),
    ).length;
    const TaggingContainer = ScrollView;
    const RecordedTagsContainer = View;

    return (
      <TaggingContainer
        style={isLandscape ? styles.fsTagScroll : styles.taggingRoot}
        contentContainerStyle={
          isLandscape ? styles.fsTagScrollContent : styles.taggingScrollContent
        }
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {userRole !== "alumni" && <View style={isLandscape ? styles.fsTagArea : styles.quickTagArea}>
          <View style={styles.tagToolbar}>
            <Text style={[isLandscape ? styles.fsTagTitle : styles.quickTagTitle, styles.tagToolbarText]}>
              タグリスト: {activeTagGroupName} / 複数選択してから「記録」をタップ
              {!usesTagGroup ? " (長押しで削除)" : ""}
            </Text>
            <VideoTagSizeButton dark={isLandscape} />
          </View>

          <View
            style={[
              isLandscape ? styles.fsTagsWrapper : styles.quickTagsWrapper,
              isLandscape && compactTags && { justifyContent: "flex-start", columnGap: compactTags.gap },
            ]}
          >
            {quickTags.map((tag) => {
              const isSelected = selectedQuickTags.includes(tag);
              return (
                <TouchableOpacity
                  key={tag}
                  style={[
                    isLandscape ? styles.fsTagBtn : styles.quickTagBtn,
                    compactTags && [compactTags.button, {
                      marginRight: isLandscape ? 0 : compactTags.gap,
                      marginBottom: compactTags.gap,
                      maxWidth: "98%",
                    }],
                    isLandscape && compactTags && fontScale <= 1.15 && styles.fsContentWidthTag,
                    isSelected && styles.quickTagBtnSelected,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected, disabled: !canEditVideoTags }}
                  onPress={() => toggleQuickTag(tag)}
                  onLongPress={canEditVideoTags && !usesTagGroup ? () => handleDeleteQuickTag(tag) : undefined}
                  disabled={!canEditVideoTags}
                >
                  <Text
                    style={[
                      isLandscape
                        ? styles.fsTagBtnText
                        : styles.quickTagBtnText,
                      compactTags?.text,
                      isSelected && styles.quickTagBtnTextSelected,
                    ]}
                  >
                    {tag}
                  </Text>
                </TouchableOpacity>
              );
            })}
            {canEditVideoTags && !usesTagGroup && (
              <TouchableOpacity
                style={isLandscape ? styles.fsAddTagBtn : styles.addQuickTagBtn}
                onPress={() => {
                  setNewQuickTagName("");
                  setIsAddQuickTagModalVisible(true);
                }}
              >
                <Text
                  style={
                    isLandscape
                      ? styles.fsAddTagBtnText
                      : styles.addQuickTagBtnText
                  }
                >
                  ＋ ボタン追加
                    </Text>
              </TouchableOpacity>
            )}
          </View>

          {canEditVideoTags && (
            <>
              <View style={styles.clipSettingsRow}>
                <Text style={styles.clipSettingsLabel}>✂️ 全体切り抜き:</Text>
                <View style={styles.clipSettingsInputsRow}>
                  <View style={styles.clipSettingField}>
                    <Text style={styles.clipSettingsText}>前</Text>
                    <TextInput
                      style={styles.clipSettingsInput}
                      keyboardType="number-pad"
                      value={String(preSec)}
                      onChangeText={(value) =>
                        setPreSec(normalizeClipSeconds(value))
                      }
                      selectTextOnFocus
                      inputAccessoryViewID="doneAccessory"
                    />
                    <Text style={styles.clipSettingsText}>秒</Text>
                  </View>
                  <View style={styles.clipSettingField}>
                    <Text style={styles.clipSettingsText}>後</Text>
                    <TextInput
                      style={styles.clipSettingsInput}
                      keyboardType="number-pad"
                      value={String(postSec)}
                      onChangeText={(value) =>
                        setPostSec(normalizeClipSeconds(value))
                      }
                      selectTextOnFocus
                      inputAccessoryViewID="doneAccessory"
                    />
                    <Text style={styles.clipSettingsText}>秒</Text>
                  </View>
                </View>
              </View>
              <Text style={styles.clipSettingsHint}>
                この動画の全タグに適用され、画面を戻ると保存されます。
              </Text>

              <TouchableOpacity
                style={[
                  styles.recordTagBtn,
                  (selectedQuickTags.length === 0 || isRecordingTag || isSharingTags) &&
                    styles.recordTagBtnDisabled,
                ]}
                onPress={executeAddTag}
                disabled={selectedQuickTags.length === 0 || isRecordingTag || isSharingTags}
              >
                <Text style={styles.recordTagBtnText}>
                  {isRecordingTag
                    ? "記録中..."
                    : selectedQuickTags.length > 0
                      ? `「${selectedQuickTags.join(" + ")}」で記録する`
                      : "タグを選択してください"}
                </Text>
              </TouchableOpacity>
            </>
          )}
        </View>}

        {canEditVideoTags && privateTagsCount > 0 && (
          <TouchableOpacity
            style={styles.bulkShareBtn}
            onPress={handleBulkShareTags}
            disabled={isSharingTags || isRecordingTag}
          >
            <Text style={styles.bulkShareBtnText}>
              {isSharingTags ? "公開中…" : `📢 自分のみのタグ(${privateTagsCount}件)を一括公開`}
            </Text>
          </TouchableOpacity>
        )}

        {hasTagsForViewing && <View style={styles.viewingGuide}>
          {privateTagsCount > 0 && <Text style={styles.viewingGuideText}>自分のみのタグが{privateTagsCount}件あります。{canEditVideoTags ? "チームにも見せる場合は、上の「一括公開」から公開してください。" : "チームへの公開にはタグ編集の権限が必要です。"}閲覧への追加だけでは自動公開されません。</Text>}
          {viewingRegistration.status === "error" ? <>
            <Text style={styles.viewingGuideText}>閲覧への追加状況を確認できません。</Text>
            <TouchableOpacity accessibilityRole="button" onPress={viewingRegistration.retry}><Text style={styles.viewingLink}>追加状況を再確認</Text></TouchableOpacity>
          </> : viewingRegistration.status === "loading" ? <Text style={styles.viewingGuideText}>閲覧への追加状況を確認中…</Text> : (
            viewingRegistration.byVideo[project.id]?.length || viewingAccess.canCreate || viewingAccess.canAdd ? (
              <TouchableOpacity accessibilityRole="button" onPress={handleViewTaggedScenes} disabled={openingViewing || isRecordingTag || isSharingTags}>
                <Text style={styles.viewingLink}>{openingViewing ? "準備中…" : "タグ付けした場面を見返す"}</Text>
              </TouchableOpacity>
            ) : <Text style={styles.viewingGuideText}>見返すには、動画追加の権限を持つメンバーに閲覧用プロジェクトへの追加を依頼してください。</Text>
          )}
        </View>}

        <RecordedTagsContainer
          style={isLandscape ? styles.fsRecordedTags : styles.listScroll}
        >
          {visibleTags.length === 0 ? (
            <Text style={styles.emptyText}>タグがありません。</Text>
          ) : (
            visibleTags.map((tag) => {
              const labelParts = splitTagLabel(tag.label);
              const unregisteredTags = getUnregisteredTags(tag);
              const canEditTag = canEditRecordedTag(tag, tagViewer);

              return (
                <View key={tag.id} style={styles.listItemCard}>
                  <TouchableOpacity
                    style={styles.timeJumpBtn}
                    onPress={() => jumpToTime(tag.videoTime)}
                  >
                    <Text style={styles.timeJumpText}>
                      ▶ {formatTime(tag.videoTime)}
                    </Text>
                  </TouchableOpacity>

                  <View style={styles.listInfo}>
                    <View style={styles.listLabelWrap}>
                      {labelParts.map((label) => {
                        const isUnregistered = unregisteredTags.includes(label);
                        return (
                          <Text
                            key={`${tag.id}_${label}`}
                            style={[
                              styles.listLabelChip,
                              isUnregistered && styles.warningLabelChip,
                            ]}
                          >
                            {isUnregistered ? `⚠ ${label}` : label}
                          </Text>
                        );
                      })}
                    </View>
                    <View style={styles.tagMetaRow}>
                      <Text style={styles.listUserText}>by {tag.user}</Text>
                      {tag.status === "private" && (
                        <Text style={styles.privateBadge}>🔒 自分のみ</Text>
                      )}
                      {unregisteredTags.length > 0 && (
                        <Text style={styles.warningBadge}>未登録タグあり</Text>
                      )}
                      {tag.useCustomClipDuration === true && (
                        <Text style={styles.customClipBadge}>
                          個別 前
                          {normalizeClipSeconds(tag.preSeconds, preSec)}秒 / 後
                          {normalizeClipSeconds(tag.postSeconds, postSec)}秒
                        </Text>
                      )}
                    </View>
                  </View>

                  {canEditTag && (
                    <TouchableOpacity
                      style={styles.editRecordedTagAction}
                      onPress={() => handleOpenRecordedTagEditor(tag)}
                    >
                      <Text style={styles.editRecordedTagActionText}>編集</Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })
          )}
        </RecordedTagsContainer>
      </TaggingContainer>
    );
  };

  return (
    <SafeAreaView
      style={[
        styles.container,
        isLandscape && { backgroundColor: "#000", padding: 0 },
      ]}
    >
      <StatusBar hidden={isLandscape} />

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        {!isLandscape && (
          <View style={styles.header}>
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => navigation.goBack()}
            >
              <Text style={styles.backButtonText}>◁ 戻る</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {projectTitle}
            </Text>
            <GuideHelpLink topic="video-clip" light />
          </View>
        )}

        <View
          style={
            isLandscape ? styles.fsRoot : { flex: 1, flexDirection: "column" }
          }
        >
          <View
            style={[
              isLandscape ? styles.fsVideoCol : { zIndex: 10 },
              isLandscape && !isSideUiVisible && { flex: 1 },
            ]}
          >
            {renderVideoPlayer()}
          </View>

          <View
            style={[
              isLandscape ? styles.fsUiCol : { flex: 1 },
              isLandscape && !isSideUiVisible && { display: "none" },
            ]}
          >
            {renderTaggingContent()}
          </View>
        </View>
      </KeyboardAvoidingView>

      {toastMessage && (
        <View style={styles.toastContainer}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </View>
      )}

      {focused && viewingDialogOpen && (viewingAccess.canCreate || viewingAccess.canAdd) && <VideoViewingRegistrationModal teamId={activeTeamId} videos={[viewingVideo]} viewer={viewingViewer}
        initialPrompt={viewingDialogStartsWithPrompt}
        onBeforeRegister={async () => {
          if (hasUnsavedClipSettings && !(await saveGlobalClipSettings())) return false;
          return viewingScreenActive.current;
        }}
        onCompleted={openViewingProject} onClose={() => setViewingDialogOpen(false)} />}
      {focused && viewingChoices && <ViewingProjectPicker projects={viewingChoices} onSelect={openViewingProject} onClose={() => setViewingChoices(null)} />}

      {/* ★ 修正：ツールバー（InputAccessoryView）を画面の一番外側に配置 */}
      {Platform.OS === "ios" && (
        <InputAccessoryView nativeID="doneAccessory">
          <View style={styles.accessoryBar}>
            <Button onPress={() => Keyboard.dismiss()} title="完了" />
          </View>
        </InputAccessoryView>
      )}

      {editingRecordedTag && canEditVideoTags && (
        <RecordedTagEditor key={editingRecordedTag.id} tag={editingRecordedTag}
          options={quickTags} preSec={preSec} postSec={postSec}
          onClose={() => setEditingRecordedTag(null)} onCommit={commitRecordedTagEdit}
          onDetachedError={(message) => { if (viewingScreenActive.current && isCurrentRecordedTagScope()) showToast(message); }} />
      )}
      <Modal
        visible={isAddQuickTagModalVisible && canEditVideoTags}
        transparent={true}
        animationType="fade"
        supportedOrientations={[
          "portrait",
          "landscape",
          "landscape-left",
          "landscape-right",
        ]}
      >
        <View style={styles.modalOverlay}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={styles.modalContent}
          >
            <Text style={styles.modalTitle}>新しいタグボタンを作成</Text>
            <TextInput
              style={styles.modalInputField}
              placeholder="例: 🔥 ハイプレス"
              value={newQuickTagName}
              onChangeText={setNewQuickTagName}
              autoFocus
                />
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                marginTop: 20,
              }}
            >
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => {
                  setIsAddQuickTagModalVisible(false);
                  setNewQuickTagName("");
                }}
              >
                <Text style={styles.cancelBtnText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.addBtn}
                onPress={handleCreateQuickTag}
              >
                <Text style={styles.addBtnText}>追加</Text>
              </TouchableOpacity>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  viewingGuide: { backgroundColor: "#eaf5ff", borderRadius: 10, padding: 12, marginVertical: 10 },
  viewingGuideText: { color: "#334e68", fontSize: 13, lineHeight: 20 },
  viewingLink: { color: "#0077cc", fontSize: 14, fontWeight: "bold", paddingVertical: 12 },
  container: { flex: 1, backgroundColor: "#f0f2f5" },
  header: {
    height: 60,
    backgroundColor: "#2c3e50",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 15,
  },
  backButton: { width: 60 },
  backButtonText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  headerTitle: {
    flex: 1,
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
    textAlign: "center",
  },

  videoPlayerArea: {
    height: 220,
    backgroundColor: "#000",
    justifyContent: "center",
    alignItems: "center",
    position: "relative",
  },
  youtubeContainer: { width: "100%", height: 220 },
  videoComponent: {
    position: "absolute",
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
  },

  toggleSideUiBtn: {
    position: "absolute",
    right: 0,
    top: 20,
    backgroundColor: "rgba(0,119,204,0.85)",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderTopLeftRadius: 8,
    borderBottomLeftRadius: 8,
    zIndex: 150,
  },
  toggleSideUiBtnText: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 12,
  },

  toastContainer: {
    position: "absolute",
    top: "20%",
    alignSelf: "center",
    backgroundColor: "rgba(0, 119, 204, 0.9)",
    paddingHorizontal: 25,
    paddingVertical: 15,
    borderRadius: 25,
    zIndex: 9999,
    elevation: 10,
  },
  toastText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "bold",
    textAlign: "center",
  },

  fsRoot: { flex: 1, flexDirection: "row", backgroundColor: "#000" },
  fsVideoCol: {
    flex: 0.6,
    backgroundColor: "#000",
    justifyContent: "center",
    position: "relative",
  },
  fsUiCol: {
    flex: 0.4,
    backgroundColor: "#1e293b",
    paddingHorizontal: 10,
    paddingTop: 10,
  },
  taggingRoot: { flex: 1 },
  taggingScrollContent: { paddingBottom: 20 },
  fsTagScroll: { flex: 1 },
  fsTagScrollContent: { paddingBottom: 20 },
  fsRecordedTags: { padding: 15 },
  fsVideoPlayerArea: { flex: 1, minHeight: 0, width: "100%", height: undefined },
  fsYoutubeContainer: { ...StyleSheet.absoluteFillObject, overflow: "hidden" },
  fsYoutubePlayer: { position: "absolute", flexShrink: 0 },

  fsTagArea: {
    marginBottom: 10,
  },
  fsTagTitle: {
    color: "#cbd5e1",
    fontSize: 13,
    fontWeight: "bold",
    marginBottom: 10,
    textAlign: "center",
    marginTop: 5,
  },
  tagToolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
  },
  tagToolbarText: { flexGrow: 1, flexShrink: 1, flexBasis: 130, textAlign: "left", marginBottom: 0, marginTop: 0 },
  fsTagsWrapper: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
  },
  fsTagBtn: {
    backgroundColor: "#334155",
    paddingVertical: 10,
    paddingHorizontal: 5,
    borderRadius: 8,
    width: "48%",
    alignItems: "center",
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#475569",
  },
  fsTagBtnText: {
    color: "#e2e8f0",
    fontSize: 13,
    fontWeight: "bold",
    textAlign: "center",
  },
  fsContentWidthTag: { width: "auto" },
  fsAddTagBtn: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: "#0077cc",
    borderStyle: "dashed",
    paddingVertical: 10,
    paddingHorizontal: 5,
    borderRadius: 8,
    width: "100%",
    alignItems: "center",
    marginBottom: 10,
  },
  fsAddTagBtnText: {
    color: "#0077cc",
    fontSize: 13,
    fontWeight: "bold",
    textAlign: "center",
  },

  videoSetupContainer: {
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10,
  },
  videoPlaceholderText: {
    color: "#888",
    fontSize: 14,
    fontWeight: "bold",
    marginBottom: 5,
  },
  videoPlaceholderSub: { color: "#aaa", fontSize: 12 },

  videoControls: {
    position: "absolute",
    bottom: 10,
    left: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.6)",
    padding: 10,
    borderRadius: 8,
  },
  skipBtn: { marginHorizontal: 10, padding: 5 },
  skipBtnText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  videoTimeDisplay: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "bold",
    fontFamily: "monospace",
    marginLeft: "auto",
  },
  fullscreenBtn: {
    marginLeft: 15,
    paddingHorizontal: 5,
    justifyContent: "center",
  },
  fullscreenBtnText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
    letterSpacing: 1,
  },

  bulkShareBtn: {
    backgroundColor: "#2ecc71",
    paddingVertical: 12,
    marginHorizontal: 15,
    marginTop: 5,
    marginBottom: 5,
    borderRadius: 8,
    alignItems: "center",
    elevation: 2,
  },
  bulkShareBtnText: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 14,
  },

  listScroll: { padding: 15 },
  listItemCard: {
    flexDirection: "row",
    backgroundColor: "#fff",
    padding: 12,
    borderRadius: 8,
    marginBottom: 10,
    elevation: 1,
    borderWidth: 1,
    borderColor: "#eee",
    alignItems: "center",
  },
  timeJumpBtn: {
    backgroundColor: "#e6f2ff",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 15,
    marginRight: 10,
  },
  timeJumpText: { color: "#0077cc", fontWeight: "bold", fontSize: 13 },
  listInfo: { flex: 1 },
  listLabelText: {
    fontSize: 15,
    fontWeight: "bold",
    color: "#333",
    marginBottom: 4,
  },
  listLabelWrap: { flexDirection: "row", flexWrap: "wrap", marginBottom: 4 },
  listLabelChip: {
    backgroundColor: "#eef6ff",
    color: "#1f5f99",
    fontSize: 13,
    fontWeight: "bold",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    marginRight: 6,
    marginBottom: 4,
  },
  warningLabelChip: { backgroundColor: "#fff4d6", color: "#9a6700" },
  tagMetaRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap" },
  listUserText: { fontSize: 11, color: "#888" },

  privateBadge: {
    fontSize: 10,
    backgroundColor: "#f39c12",
    color: "#fff",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginLeft: 8,
    fontWeight: "bold",
  },
  warningBadge: {
    fontSize: 10,
    backgroundColor: "#fff4d6",
    color: "#9a6700",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginLeft: 8,
    fontWeight: "bold",
  },
  customClipBadge: {
    fontSize: 10,
    backgroundColor: "#e6f2ff",
    color: "#0077cc",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginLeft: 8,
    fontWeight: "bold",
  },

  editRecordedTagAction: { paddingHorizontal: 8, paddingVertical: 10 },
  editRecordedTagActionText: {
    color: "#0077cc",
    fontSize: 12,
    fontWeight: "bold",
  },

  quickTagArea: {
    backgroundColor: "#fff",
    padding: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
  },
  quickTagTitle: {
    fontSize: 12,
    fontWeight: "bold",
    color: "#888",
    marginBottom: 10,
    marginLeft: 5,
  },
  quickTagsWrapper: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 5,
  },
  quickTagBtn: {
    backgroundColor: "#f0f0f0",
    paddingHorizontal: 15,
    paddingVertical: 10,
    borderRadius: 20,
    marginRight: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#ddd",
  },
  quickTagBtnText: { fontSize: 13, color: "#333", fontWeight: "bold" },

  quickTagBtnSelected: {
    backgroundColor: "#0077cc",
    borderColor: "#0077cc",
  },
  quickTagBtnTextSelected: {
    color: "#fff",
  },

  accessoryBar: {
    backgroundColor: "#e5e5ea",
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    paddingHorizontal: 10,
    height: 44,
    borderTopWidth: 1,
    borderColor: "#ccc",
  },

  clipSettingsRow: {
    alignItems: "center",
    marginVertical: 10,
    paddingHorizontal: 5,
  },
  clipSettingsLabel: {
    fontSize: 13,
    fontWeight: "bold",
    color: "#555",
    marginBottom: 8,
  },
  clipSettingsInputsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
  },
  clipSettingField: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 6,
    marginBottom: 4,
  },
  clipSettingsText: {
    fontSize: 13,
    color: "#555",
    marginHorizontal: 4,
  },
  clipSettingsInput: {
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 6,
    width: 40,
    textAlign: "center",
    paddingVertical: 6,
    fontSize: 14,
    color: "#0077cc",
    fontWeight: "bold",
  },
  clipSettingsHint: {
    color: "#777",
    fontSize: 11,
    textAlign: "center",
    marginTop: -4,
    marginBottom: 8,
  },

  recordTagBtn: {
    backgroundColor: "#e74c3c",
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 5,
    marginHorizontal: 5,
  },
  recordTagBtnDisabled: {
    backgroundColor: "#ccc",
  },
  recordTagBtnText: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 14,
  },

  addQuickTagBtn: {
    backgroundColor: "#e6f2ff",
    paddingHorizontal: 15,
    paddingVertical: 10,
    borderRadius: 20,
    marginRight: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#0077cc",
    borderStyle: "dashed",
  },
  addQuickTagBtnText: { fontSize: 13, color: "#0077cc", fontWeight: "bold" },

  emptyText: { textAlign: "center", color: "#888", marginTop: 30 },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContent: {
    width: "85%",
    backgroundColor: "#fff",
    padding: 20,
    borderRadius: 12,
    maxHeight: "80%",
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 15,
    color: "#333",
    textAlign: "center",
  },
  modalInputField: {
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    padding: 12,
    fontSize: 16,
  },

  cancelBtn: { paddingVertical: 10, paddingHorizontal: 15, marginRight: 10 },
  cancelBtnText: { color: "#888", fontWeight: "bold", fontSize: 14 },
  addBtn: {
    backgroundColor: "#0077cc",
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 8,
  },
  addBtnText: { color: "#fff", fontWeight: "bold", fontSize: 14 },
});

export default ProjectDetailScreen;
