import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Modal,
  Switch,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  Alert,
  ActivityIndicator,
  Image,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import WorkspacePostAttachments from "../components/WorkspacePostAttachments";
import WorkspaceImageViewer from "../components/WorkspaceImageViewer";
import { pruneWorkspaceImages } from "../services/workspaceImageCache";
import { newImagePostId, submitWorkspaceImages } from "../services/workspacePostAttachmentService";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "../AuthContext";
import { useNotifications } from "../NotificationContext";
import {
  appendWorkspacePostReply,
  createNotice,
  createWorkspacePost,
  ensureGeneralChannelMemberAudience,
  getWorkspacePostsForAudienceSync,
  manageOwnWorkspaceContent,
  markWorkspacePostRead,
  markWorkspaceNotificationState,
  moderateWorkspaceContent,
  setUserBlocked,
  submitSafetyReport,
  updateWorkspacePost,
  updateWorkspacePostAudiences,
  updateWorkspacePostReply,
  validateUserContent,
} from "../services/firestoreService";
import { getFatigueScore, getPainScore } from "../utils/medicalScale";
import { medicalDangerCount } from "../utils/historyLoading";
import HistoryLoadingControls from "../components/HistoryLoadingControls";
import GuideHelpLink from "../components/GuideHelpLink";
import { useWorkspaceReactions } from "../hooks/useWorkspaceReactions";
import { WORKSPACE_REACTION_EMOJIS, canViewWorkspaceReactionSenders, workspaceReactionSenders } from "../utils/workspaceReactions";
import { memberGrades, channelRoleGroups, channelMemberAudience, needsGeneralAudienceUpgrade, canViewChannel, audienceForChannel, channelDisplayName, channelAudienceSettings } from "../../functions/workspaceAudience";
import { saveWorkspaceChannel } from "../services/workspaceChannelService";
import { channelFormKey } from "../utils/workspaceChannel";
import {
  getBlockedContentMessage,
  getContentWarningMessage,
  inspectUserContent,
  shouldUseLocalModerationFallback,
} from "../utils/contentModeration";

// ★ 追加：Firestoreの直接操作用
import { db } from "../firebase";
import { doc, updateDoc } from "firebase/firestore";
import { measuredOnSnapshot } from "../services/firestoreSubscription";

const COLORS = {
  primary: "#0077cc",
  secondary: "#f39c12",
  danger: "#e74c3c",
  success: "#2ecc71",
  background: "#f4f7f6",
  card: "#ffffff",
  textMain: "#333333",
  textSub: "#666666",
  border: "#e2e8f0",
};

const REACTION_EMOJIS = WORKSPACE_REACTION_EMOJIS;
const REPORT_REASONS = [
  { value: "harassment_bullying", label: "いじめ・嫌がらせ・誹謗中傷" },
  { value: "threat_violence", label: "脅迫・暴力的な内容" },
  { value: "hate_discrimination", label: "差別的な内容" },
  { value: "sexual_inappropriate", label: "性的・不適切な内容" },
  { value: "impersonation_privacy", label: "なりすまし・個人情報侵害" },
  { value: "spam_fraud", label: "スパム・詐欺" },
  { value: "other", label: "その他" },
];
const DEFAULT_ALLOWED_ROLE_GROUPS = ["staff", "captain", "member"];
const ROLE_GROUP_OPTIONS = [
  {
    id: "staff",
    label: "スタッフ",
    description: "監督・管理者・コーチ",
  },
  {
    id: "students",
    label: "部員",
    description: "一般部員・キャプテン",
  },
  {
    id: "guardian",
    label: "保護者",
    description: "初期設定では非公開",
  },
];

const formatRelativeTime = (createdAt, fallbackTime, now) => {
  const timestamp = Number(createdAt);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return fallbackTime || "";

  const elapsedMilliseconds = Math.max(0, now - timestamp);
  const elapsedMinutes = Math.floor(elapsedMilliseconds / (60 * 1000));
  if (elapsedMinutes < 1) return "たった今";
  if (elapsedMinutes < 60) return `${elapsedMinutes}分前`;

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}時間前`;

  return `${Math.floor(elapsedHours / 24)}日前`;
};

const hasSameUids = (first, second) => {
  if (!Array.isArray(first) || !Array.isArray(second)) return false;
  if (first.length !== second.length) return false;
  const secondUids = new Set(second);
  return first.every((uid) => secondUids.has(uid));
};

// ★ 初期タブの定義
const defaultChannels = [
  {
    id: "ch_1",
    name: "全体連絡",
    isReadOnly: true,
    shareScope: "roles",
    memberAudience: "all",
    allowedRoleGroups: DEFAULT_ALLOWED_ROLE_GROUPS,
  },
];

function PhotoIcon() {
  const ink = COLORS.textMain;
  return (
    <View pointerEvents="none" style={{ width: 25, height: 22, borderRadius: 5,
      borderWidth: 2, borderColor: ink, overflow: "hidden" }}>
      <View style={{ position: "absolute", top: 3, left: 4, width: 4, height: 4,
        borderRadius: 2, backgroundColor: ink }} />
      {[{ left: -3, top: 12 }, { left: 7, top: 8 }].map(position => (
        <View key={position.left} style={{ position: "absolute", ...position, width: 16, height: 16,
          transform: [{ rotate: "45deg" }], borderTopLeftRadius: 3, borderTopWidth: 2,
          borderLeftWidth: 2, borderColor: ink, backgroundColor: COLORS.card }} />
      ))}
    </View>
  );
}

// Track the visible cards per ScrollView so offscreen images can be released.
function imageViewport() {
  const cards = new Map();
  let top = 0, height = 0;
  const check = card => {
    const visible = height > 0 && card.y < top + height && card.y + card.height > top;
    if (card.show && visible !== card.visible) {
      card.visible = visible;
      card.show(visible);
    }
  };
  function register(id, fields) {
    const card = { ...cards.get(id), ...fields };
    cards.set(id, card);
    check(card);
  }
  return {
    watch(id, show) {
      register(id, { show });
      return () => cards.delete(id);
    },
    layout(id, layout) { register(id, layout); },
    props: {
      scrollEventThrottle: 120,
      onLayout(event) { height = event.nativeEvent.layout.height; cards.forEach(check); },
      onScroll(event) { top = event.nativeEvent.contentOffset.y; cards.forEach(check); },
    },
  };
}

const WorkspaceHomeScreen = ({
  history = null,
  loadingSummary = null,
  optimize = false,
  separateReads = false,
  onChannelChange,
  navigation,
  route,
  isAdmin,
  currentUser,
  currentUserUid = "",
  teamName,
  notices,
  setNotices,
  posts,
  setPosts,
  isOffline,
  dailyReports = [],
  alertThresholds,
  userProfiles = {},
  grades = [],
  membersReady = Boolean(currentUserUid && Object.values(userProfiles).some((profile) => profile?.uid === currentUserUid)),
  postsLoading = false,
  membershipBatchPending = false,
}) => {
  const { activeTeamId, blockedUserUids = [] } = useAuth();
  const { unreadTotal } = useNotifications();
  const currentUserProfile =
    Object.values(userProfiles).find(
      (profile) => profile?.uid === currentUserUid,
    ) || {};

  const userRole =
    global.TEST_ROLE ||
    (isAdmin ? "owner" : currentUserProfile.role || "member");

  const roleNameMap = {
    owner: `${currentUser}(監督)`,
    admin: `${currentUser}(管理者)`,
    staff: `${currentUser}(コーチ)`,
    captain: `${currentUser}(キャプテン)`,
    guardian: `${currentUser}(保護者)`,
    member: currentUser,
  };
  const displayUserName = roleNameMap[userRole] || currentUser;

  const isStaffOrAbove = ["owner", "staff", "admin"].includes(userRole);
  const isGuardian = ["guardian", "alumni"].includes(userRole);
  const canOpenTeamSelect = !isOffline;
  const canCreateChannel = isStaffOrAbove;
  const canPostToReadOnly = ["owner", "staff", "admin", "captain"].includes(
    userRole,
  );
  const isReadEligible = !["guardian", "alumni"].includes(userRole);
  const blockedUserUidSet = useMemo(
    () => new Set(blockedUserUids),
    [blockedUserUids],
  );
  const isBlockedUser = (uid) => Boolean(uid) && blockedUserUidSet.has(uid);
  const canBlockUser = (uid) =>
    Boolean(uid) && uid !== currentUserUid && !isBlockedUser(uid);
  const normalizeLegacyDisplayName = (value) =>
    String(value || "")
      .trim()
      .replace(
        /(?:\(監督\)|\(管理者\)|\(コーチ\)|\(スタッフ\)|\(キャプテン\)|\(保護者\)|\(あなた\))$/u,
        "",
      )
      .trim();
  const resolveContentAuthorUid = (authorUid, displayName) => {
    if (authorUid) return authorUid;
    const normalizedDisplayName = normalizeLegacyDisplayName(displayName);
    if (!normalizedDisplayName) return "";
    const matchingProfiles = Object.values(userProfiles).filter(
      (profile) =>
        profile?.uid &&
        normalizeLegacyDisplayName(profile.name) === normalizedDisplayName,
    );
    return matchingProfiles.length === 1 ? matchingProfiles[0].uid : "";
  };
  const memberEntries = useMemo(
    () =>
      Object.entries(userProfiles).filter(([, profile]) => profile?.uid),
    [userProfiles],
  );
  const audienceMembers = memberEntries.map(([profileKey, profile]) => ({ ...profile, profileKey }));
  const notificationRecipientProfiles = memberEntries.map(([, profile]) => profile)
    .filter((profile) => ["owner", "admin", "staff"].includes(profile.role));
  const getMentionedUids = (text) => {
    const content = String(text || "");
    return [
      ...new Set(
        memberEntries
          .filter(([profileKey, profile]) => {
            const aliases = new Set([
              profileKey,
              profile.name,
              profile.role === "owner" ? "管理者(監督)" : "",
              profile.role === "admin" ? "管理者" : "",
              profile.role === "staff" ? "コーチ(スタッフ)" : "",
              profile.role === "captain"
                ? `${profile.name || profileKey}(キャプテン)`
                : "",
            ]);
            return [...aliases]
              .filter(Boolean)
              .some((alias) => content.includes(`@${alias}`));
          })
          .map(([, profile]) => profile.uid),
      ),
    ];
  };
  const readEligibleProfiles = useMemo(
    () =>
      memberEntries
        .map(([, profile]) => profile)
        .filter((profile) => !["guardian", "alumni"].includes(profile.role)),
    [memberEntries],
  );
  const getChannelAllowedRoleGroups = (channel) => {
    return channelRoleGroups(channel, audienceMembers);
  };

  const getPostAudience = (channel, authorUid = "") => {
    return audienceForChannel(channel, audienceMembers, authorUid);
  };

  const isPostReadByProfile = (post, profile) =>
    (post.readByUids || []).includes(profile.uid) ||
    (post.readBy || []).includes(profile.name);

  const isPostReadByCurrentUser = (post) =>
    !isReadEligible ||
    (currentUserUid && (post.readByUids || []).includes(currentUserUid)) ||
    (post.readBy || []).includes(currentUser);

  const getPostReadTargetProfiles = (post) => {
    const targetUids = Array.isArray(post.readTargetUids)
      ? post.readTargetUids
      : getPostAudience(
          channels.find(
            (channel) =>
              channel.id === post.channelId || channel.name === post.channel,
          ),
          post.authorUid,
        ).readTargetUids;
    return readEligibleProfiles.filter((profile) =>
      targetUids.includes(profile.uid),
    );
  };

  const getUnreadPostProfiles = (post) =>
    getPostReadTargetProfiles(post).filter(
      (profile) => !isPostReadByProfile(post, profile),
    );

  const unreadNoticeCount = loadingSummary ? (loadingSummary.unreadNoticeCount || 0) : notices.filter(
    (n) => n.status !== "deleted" && !(n.readBy || []).includes(currentUser),
  ).length;

  const getAlertLevel = (record, allRecords) => {
    let level = "normal";
    if (
      record.condition === "不良" ||
      record.isParticipating === "不可" ||
      getFatigueScore(record) >= alertThresholds.fatigueDanger ||
      (record.hasPain &&
        getPainScore(record) >= alertThresholds.painDanger)
    )
      return "danger";
    if (
      getFatigueScore(record) >= alertThresholds.fatigueWarning ||
      record.isParticipating === "制限" ||
      record.hasPain
    )
      return "warning";
    return level;
  };

  // ★修正：「担当の生徒のみ」の権限をバッジのカウントにも反映させる
  const staffScope = currentUserProfile.staffScope || "all";

  const unreadMedicalDangerCount = loadingSummary ? medicalDangerCount(loadingSummary.medicalHistogram, alertThresholds) : dailyReports
    ? dailyReports.filter((r) => {
        if (r.status === "deleted") return false;
        if (r.isReviewed) return false;

        // コーチ権限で「担当のみ」になっている場合は、他の生徒の通知を除外する
        if (userRole === "staff" && staffScope === "assigned") {
          const authorProfile = r.authorUid ? Object.values(userProfiles).find((profile) => profile.uid === r.authorUid) : userProfiles[r.author];
          const myKey = Object.keys(userProfiles).find((key) => userProfiles[key].uid === currentUserUid) || currentUser;
          if (authorProfile?.assignedStaff !== myKey) return false;
        }

        return getAlertLevel(r, dailyReports) === "danger";
      }).length
    : 0;

  const [searchQuery, setSearchQuery] = useState("");

  const [channels, setChannels] = useState(defaultChannels);
  const [imagesEnabled, setImagesEnabled] = useState(false);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [channelError, setChannelError] = useState("");
  const [selectedChannelId, setActiveChannelId] = useState(null);
  const audienceSyncKeyRef = useRef(null);

  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  useEffect(() => {
    const intervalId = setInterval(() => {
      setCurrentTime(Date.now());
      pruneWorkspaceImages();
    }, 60 * 1000);
    return () => clearInterval(intervalId);
  }, []);

  useEffect(() => {
    setChannels(defaultChannels);
    setImagesEnabled(false);
    setChannelsLoaded(false);
    setChannelError("");
    setActiveChannelId(null);
    audienceSyncKeyRef.current = null;
  }, [activeTeamId]);

  useEffect(() => {
    if (!activeTeamId || isOffline) return;

    let active = true;
    setChannelError("");
    const teamRef = doc(db, "teams", activeTeamId);
    const unsubscribe = measuredOnSnapshot("workspaceTeam", teamRef, (docSnap) => {
      if (!active) return;
      // An empty local cache has not resolved the team's configured order yet.
      if (!docSnap.exists() && docSnap.metadata?.fromCache) return;
      if (docSnap.exists()) {
        const data = docSnap.data();
        setImagesEnabled(data.workspaceImagesEnabled !== false);
        if (
          data.channels &&
          Array.isArray(data.channels) &&
          data.channels.length > 0
        ) {
          setChannels(data.channels);
        } else {
          setChannels(defaultChannels);
        }
      }
      setChannelsLoaded(true);
    }, (error) => {
      if (!active) return;
      if (error?.code === "permission-denied") setChannelsLoaded(false);
      setChannelError(error?.code === "permission-denied"
        ? "掲示板の閲覧権限を確認してください。"
        : "掲示板を読み込めませんでした。通信状態を確認してください。");
      if (error?.code !== "permission-denied") {
        console.log("Workspace team subscription error:", error);
      }
    }, { includeMetadataChanges: true });

    return () => { active = false; unsubscribe(); };
  }, [activeTeamId, isOffline]);

  const needsGeneralUpgrade = channels.some(needsGeneralAudienceUpgrade);
  useEffect(() => {
    if (!activeTeamId || isOffline || !isStaffOrAbove || !channelsLoaded || !needsGeneralUpgrade) return;
    // The transaction rechecks the current document, so an explicit manager
    // choice made meanwhile is never replaced by the one-time default.
    ensureGeneralChannelMemberAudience(activeTeamId).catch((error) => {
      console.log("全体連絡の部員公開設定更新エラー:", error?.code || "unknown");
    });
  }, [activeTeamId, isOffline, isStaffOrAbove, channelsLoaded, needsGeneralUpgrade]);

  const channelsReady = channelsLoaded && membersReady;
  const visibleChannels = channelsReady ? channels.filter((ch) => {
    if (isStaffOrAbove) return true;
    return canViewChannel(ch, { ...currentUserProfile, role: userRole }, audienceMembers);
  }) : [];

  const notificationPost = route?.params?.postId && posts.find((post) => post.id === route.params.postId);
  const notificationChannel = notificationPost && visibleChannels.find((channel) =>
    channel.id === notificationPost.channelId || channel.name === notificationPost.channel);
  const activeChannelObj =
    visibleChannels.find((c) => c.id === selectedChannelId) || notificationChannel || visibleChannels[0];
  const activeChannelId = activeChannelObj?.id || "";
  useEffect(() => {
    if (activeChannelObj && selectedChannelId !== activeChannelObj.id) setActiveChannelId(activeChannelObj.id);
  }, [activeChannelObj?.id, selectedChannelId]);
  useEffect(() => { onChannelChange?.(activeChannelObj?.name || ""); }, [activeChannelObj?.name, onChannelChange]);

  const audienceSyncKey = useMemo(
    () =>
      JSON.stringify({
        activeTeamId,
        channels: channelAudienceSettings(channels),
        members: memberEntries.map(([profileKey, profile]) => ({
          profileKey,
          uid: profile.uid,
          name: profile.name,
          role: profile.role,
          grades: memberGrades(profile).sort(),
        })),
      }),
    [activeTeamId, channels, memberEntries],
  );

  useEffect(() => {
    if (
      !isStaffOrAbove ||
      membershipBatchPending ||
      optimize ||
      !activeTeamId ||
      !channelsLoaded ||
      memberEntries.length === 0 ||
      audienceSyncKeyRef.current === audienceSyncKey
    ) {
      return;
    }

    audienceSyncKeyRef.current = audienceSyncKey;
    getWorkspacePostsForAudienceSync(activeTeamId)
      .then((workspacePosts) => {
        const updates = workspacePosts.flatMap((post) => {
          const channel =
            channels.find(
              (item) =>
                item.id === post.channelId || item.name === post.channel,
            ) || defaultChannels[0];
          const audience = getPostAudience(channel, post.authorUid);
          if (
            post.shareScope === audience.shareScope &&
            hasSameUids(post.visibleToUids, audience.visibleToUids) &&
            hasSameUids(post.readTargetUids, audience.readTargetUids)
          ) {
            return [];
          }
          return [
            {
              postId: post.id,
              audience: {
                shareScope: audience.shareScope,
                visibleToUids: audience.visibleToUids,
                readTargetUids: audience.readTargetUids,
              },
            },
          ];
        });
        return updateWorkspacePostAudiences(activeTeamId, updates);
      })
      .catch((error) => {
        audienceSyncKeyRef.current = null;
        console.log("掲示板の閲覧対象同期エラー:", error);
      });
  }, [
    activeTeamId,
    audienceSyncKey,
    membershipBatchPending,
    channels,
    channelsLoaded,
    isStaffOrAbove,
    memberEntries,
    optimize,
  ]);

  const [isAddChannelModalVisible, setIsAddChannelModalVisible] =
    useState(false);
  const [editingChannel, setEditingChannel] = useState(null);
  const [newChannelName, setNewChannelName] = useState("");
  const [newChannelIsReadOnly, setNewChannelIsReadOnly] = useState(false);
  const [selectedRoleGroups, setSelectedRoleGroups] = useState(
    ["staff"],
  );
  const [selectedGrades, setSelectedGrades] = useState([]);
  const [selectedMemberAudience, setSelectedMemberAudience] = useState("all");
  const [selectedNotificationRecipientUids, setSelectedNotificationRecipientUids] = useState([]);
  const [isSavingChannel, setIsSavingChannel] = useState(false);
  const channelInitialForm = useRef(null), channelSaveRef = useRef(null), channelScopeRef = useRef(null);
  const channelScopeKey = JSON.stringify([activeTeamId, currentUserUid]);
  if (channelScopeRef.current?.key !== channelScopeKey) channelScopeRef.current = { key: channelScopeKey };
  useEffect(() => {
    const visit = channelScopeRef.current;
    setIsAddChannelModalVisible(false);setEditingChannel(null);setIsSavingChannel(false);
    channelInitialForm.current = null;channelSaveRef.current = null;
    return () => { if (channelScopeRef.current === visit) channelScopeRef.current = null; };
  }, [channelScopeKey]);

  const [newPostText, setNewPostText] = useState("");
  const [photos, setPhotos] = useState([]);
  const feedImages = useMemo(imageViewport, []);
  const pinnedImages = useMemo(imageViewport, []);
  const [preview, setPreview] = useState(null);
  const [imageBusy, setImageBusy] = useState(false);
  const imageLock = useRef(false);
  const imagePostId = useRef(null);
  const imageScope = useRef(null);
  const destination = JSON.stringify([activeTeamId, currentUserUid, activeChannelId]);
  useEffect(() => {
    imageScope.current = destination;
    setPhotos([]);
    setPreview(null);
    setReplyingTo(null);
    imagePostId.current = null;
    return () => { imageScope.current = null; };
  }, [destination]);
  const [expandedPostId, setExpandedPostId] = useState(null);
  const [replyDraftsByPostId, setReplyDraftsByPostId] = useState({});
  const isSendingReplyRef = useRef(false);

  const [activeReactionPostId, setActiveReactionPostId] = useState(null);
  const reactionPickerRequestRef = useRef(0);
  const [activeLongPressPostId, setActiveLongPressPostId] = useState(null);
  const [activeLongPressReply, setActiveLongPressReply] = useState(null);
  const [editingOwnContent, setEditingOwnContent] = useState(null);
  const [editingOwnContentText, setEditingOwnContentText] = useState("");
  const [isSavingOwnContent, setIsSavingOwnContent] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null);
  const [isReplyFocused, setIsReplyFocused] = useState(false);

  const [isNotifModalVisible, setIsNotifModalVisible] = useState(false);
  const [isReportModalVisible, setIsReportModalVisible] = useState(false);
  const [reportingTarget, setReportingTarget] = useState(null);
  const [reportSubject, setReportSubject] = useState("content");
  const [reportReason, setReportReason] = useState("");
  const [reportDetails, setReportDetails] = useState("");
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const [selectedUnreadPost, setSelectedUnreadPost] = useState(null);
  const reactionState = useWorkspaceReactions({ teamId: activeTeamId, uid: currentUserUid,
    role: userRole, channelId: activeChannelId, posts, isOffline });

  useEffect(() => { reactionPickerRequestRef.current++; setActiveReactionPostId(null); }, [activeTeamId, currentUserUid, activeChannelId]);

  const mainInputRef = useRef(null);
  const replyInputRef = useRef(null);

  const confirmContentForSubmission = async (content, contentType) => {
    const localInspection = inspectUserContent(content);
    if (localInspection.blocked) {
      Alert.alert(
        "送信できません",
        getBlockedContentMessage(localInspection),
      );
      return false;
    }

    let warnings = localInspection.warnings;
    if (!isOffline && activeTeamId) {
      try {
        const serverResult = await validateUserContent(
          activeTeamId,
          contentType,
          content,
        );
        warnings = [
          ...new Set([...(warnings || []), ...(serverResult?.warnings || [])]),
        ];
      } catch (error) {
        const blockedReasons = error?.details?.blockedReasons || [];
        if (
          error?.details?.reason === "content-blocked" ||
          blockedReasons.length > 0
        ) {
          Alert.alert(
            "送信できません",
            getBlockedContentMessage({ blockedReasons }),
          );
          return false;
        }
        if (shouldUseLocalModerationFallback(error)) {
          console.warn(
            "Remote content validation unavailable; local validation used:",
            error?.code || "unknown",
          );
        } else {
          Alert.alert(
            "内容を確認できませんでした",
            error?.code === "functions/unauthenticated"
              ? "ログイン状態を確認できませんでした。再度ログインしてお試しください。"
              : "安全確認に失敗しました。通信状態を確認し、時間をおいて再度お試しください。",
          );
          console.warn(
            "Remote content validation failed:",
            error?.code || "unknown",
          );
          return false;
        }
      }
    }

    if (warnings.length === 0) return true;
    return new Promise((resolve) => {
      Alert.alert("送信前の確認", getContentWarningMessage({ warnings }), [
        { text: "内容を見直す", style: "cancel", onPress: () => resolve(false) },
        { text: "確認して送信", onPress: () => resolve(true) },
      ]);
    });
  };

  const handleBlockUser = (targetUid, targetName = "このユーザー") => {
    if (!canBlockUser(targetUid) || !activeTeamId || isOffline) {
      if (isOffline) {
        Alert.alert("オフラインです", "ユーザーのブロックには通信が必要です。");
      }
      return;
    }

    Alert.alert(
      "ユーザーをブロック",
      `${targetName}をブロックしますか？\n\nこのユーザーの投稿、返信、メンション通知、日報コメントが表示されなくなります。設定から解除できます。`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "ブロックする",
          style: "destructive",
          onPress: async () => {
            setIsLoading(true);
            try {
              await setUserBlocked(activeTeamId, targetUid, true);
              setActiveLongPressPostId(null);
              setActiveLongPressReply(null);
              setIsReportModalVisible(false);
              Alert.alert("ブロックしました", "設定画面からいつでも解除できます。");
            } catch (error) {
              Alert.alert(
                "ブロックできませんでした",
                error?.message || "通信状態を確認してください。",
              );
            } finally {
              setIsLoading(false);
            }
          },
        },
      ],
    );
  };

  const handleModerateContent = (postId, replyId = null) => {
    if (!isStaffOrAbove || !activeTeamId || isOffline) {
      if (isOffline) {
        Alert.alert("オフラインです", "コンテンツ管理には通信が必要です。");
      }
      return;
    }
    Alert.alert(
      replyId ? "返信を非表示" : "投稿を非表示",
      "問題のあるコンテンツとしてチームメンバーから非表示にします。内容は通報・監査対応のため削除せず保持され、設定画面から復元できます。",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "非表示にする",
          style: "destructive",
          onPress: async () => {
            setIsLoading(true);
            try {
              await moderateWorkspaceContent({
                teamId: activeTeamId,
                postId,
                replyId,
                action: "hide",
                reason: "チーム管理者による安全対応",
              });
              setPosts((currentPosts) =>
                currentPosts.map((post) => {
                  if (post.id !== postId) return post;
                  if (!replyId) {
                    return { ...post, moderationStatus: "hidden" };
                  }
                  return {
                    ...post,
                    replies: (post.replies || []).map((reply) =>
                      reply.id === replyId
                        ? { ...reply, moderationStatus: "hidden" }
                        : reply,
                    ),
                  };
                }),
              );
              setActiveLongPressPostId(null);
              setActiveLongPressReply(null);
            } catch (error) {
              Alert.alert(
                "非表示にできませんでした",
                error?.message || "権限と通信状態を確認してください。",
              );
            } finally {
              setIsLoading(false);
            }
          },
        },
      ],
    );
  };

  const openOwnContentEditor = ({ postId, replyId = null, content }) => {
    if (isOffline) {
      Alert.alert("オフラインです", "投稿・返信の編集には通信が必要です。");
      return;
    }
    setEditingOwnContent({ postId, replyId });
    setEditingOwnContentText(String(content || ""));
    setActiveLongPressPostId(null);
    setActiveLongPressReply(null);
  };

  const closeOwnContentEditor = () => {
    if (isSavingOwnContent) return;
    setEditingOwnContent(null);
    setEditingOwnContentText("");
  };

  const handleSaveOwnContent = async () => {
    const target = editingOwnContent;
    const nextContent = editingOwnContentText.trim();
    if (!target || !nextContent || !activeTeamId || isSavingOwnContent) return;

    const canSubmit = await confirmContentForSubmission(
      nextContent,
      target.replyId ? "workspace_reply" : "workspace_post",
    );
    if (!canSubmit) return;

    setIsSavingOwnContent(true);
    try {
      await manageOwnWorkspaceContent({
        teamId: activeTeamId,
        postId: target.postId,
        replyId: target.replyId,
        action: "edit",
        content: nextContent,
      });
      const editedAt = new Date().toISOString();
      setPosts((currentPosts) =>
        currentPosts.map((post) => {
          if (post.id !== target.postId) return post;
          if (!target.replyId) {
            return {
              ...post,
              content: nextContent,
              editedAt,
              editedByUid: currentUserUid,
            };
          }
          return {
            ...post,
            replies: (post.replies || []).map((reply) =>
              reply.id === target.replyId
                ? {
                    ...reply,
                    content: nextContent,
                    editedAt,
                    editedByUid: currentUserUid,
                  }
                : reply,
            ),
          };
        }),
      );
      setEditingOwnContent(null);
      setEditingOwnContentText("");
    } catch (error) {
      const blockedReasons = error?.details?.blockedReasons || [];
      Alert.alert(
        "編集できませんでした",
        error?.details?.reason === "content-blocked" || blockedReasons.length > 0
          ? getBlockedContentMessage({ blockedReasons })
          : error?.message || "権限と通信状態を確認してください。",
      );
    } finally {
      setIsSavingOwnContent(false);
    }
  };

  const handleDeleteOwnContent = ({ postId, replyId = null }) => {
    if (isOffline) {
      Alert.alert("オフラインです", "投稿・返信の削除には通信が必要です。");
      return;
    }
    Alert.alert(
      replyId ? "返信を削除" : "投稿を削除",
      "削除すると元に戻せません。よろしいですか？",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除する",
          style: "destructive",
          onPress: async () => {
            setIsLoading(true);
            try {
              await manageOwnWorkspaceContent({
                teamId: activeTeamId,
                postId,
                replyId,
                action: "delete",
              });
              setPosts((currentPosts) =>
                currentPosts.map((post) => {
                  if (post.id !== postId) return post;
                  if (!replyId) {
                    return {
                      ...post,
                      status: "deleted",
                      deletedAt: new Date().toISOString(),
                      deletedByUid: currentUserUid,
                    };
                  }
                  return {
                    ...post,
                    replies: (post.replies || []).map((reply) =>
                      reply.id === replyId
                        ? {
                            ...reply,
                            status: "deleted",
                            deletedAt: new Date().toISOString(),
                            deletedByUid: currentUserUid,
                          }
                        : reply,
                    ),
                  };
                }),
              );
              setActiveLongPressPostId(null);
              setActiveLongPressReply(null);
            } catch (error) {
              Alert.alert(
                "削除できませんでした",
                error?.message || "権限と通信状態を確認してください。",
              );
            } finally {
              setIsLoading(false);
            }
          },
        },
      ],
    );
  };

  const persistPostUpdate = (postId, updateData) => {
    if (!activeTeamId) return;
    updateWorkspacePost(activeTeamId, postId, updateData).catch((error) => {
      console.log("掲示板更新エラー:", error);
    });
  };

  const persistReplyUpdate = (postId, replyId, updater) => {
    if (!activeTeamId) return;
    updateWorkspacePostReply(activeTeamId, postId, replyId, updater).catch(
      (error) => {
        console.log("掲示板返信更新エラー:", error);
      },
    );
  };

  const notifications = useMemo(() => {
    const notifs = [];
    posts.forEach((post) => {
      if (
        post.status === "deleted" ||
        post.moderationStatus === "hidden" ||
        isBlockedUser(resolveContentAuthorUid(post.authorUid, post.user))
      )
        return;

      if (
        post.content.includes(`@${currentUser}`) &&
        post.user !== displayUserName &&
        !(post.dismissedNotifs || []).includes(currentUser)
      ) {
        notifs.push({
          id: `notif_mention_${post.id}`,
          type: "mention",
          title: `🗣️ ${post.user}さんがあなたをメンションしました`,
          content: post.content,
          time: post.time,
          postId: post.id,
          isRead: (post.readNotifs || []).includes(currentUser),
        });
      }

      post.replies?.forEach((reply) => {
        if (
          reply.status === "deleted" ||
          reply.moderationStatus === "hidden" ||
          isBlockedUser(resolveContentAuthorUid(reply.authorUid, reply.user)) ||
          (reply.dismissedNotifs || []).includes(currentUser)
        )
          return;

        if (post.user === displayUserName && reply.user !== displayUserName) {
          notifs.push({
            id: `notif_reply_${reply.id}`,
            type: "reply",
            title: `💬 ${reply.user}さんがあなたの投稿に返信しました`,
            content: reply.content,
            time: reply.time,
            postId: post.id,
            replyId: reply.id,
            isRead: (reply.readNotifs || []).includes(currentUser),
          });
        } else if (
          reply.content.includes(`@${currentUser}`) &&
          reply.user !== displayUserName
        ) {
          notifs.push({
            id: `notif_reply_mention_${reply.id}`,
            type: "mention",
            title: `🗣️ ${reply.user}さんが返信であなたをメンションしました`,
            content: reply.content,
            time: reply.time,
            postId: post.id,
            replyId: reply.id,
            isRead: (reply.readNotifs || []).includes(currentUser),
          });
        }
      });
    });
    return notifs.reverse();
  }, [
    posts,
    currentUser,
    currentUserUid,
    displayUserName,
    blockedUserUids,
    userProfiles,
  ]);

  const unreadNotifCount = loadingSummary ? (loadingSummary.workspaceNotificationUnreadCount || 0) : notifications.filter((n) => !n.isRead).length;
  useEffect(() => {
    if (isNotifModalVisible && history && !history.all) history.searchAll();
  }, [isNotifModalVisible]);

  const moveToChannel = (id, afterMove) => {
    const move = () => {
      if (imageLock.current || imageScope.current !== destination) return;
      if (id !== activeChannelId) {
        setReplyingTo(null);
        setActiveLongPressPostId(null);
        setActiveChannelId(id);
      }
      afterMove?.();
    };
    if (imageLock.current) return;
    if (photos.length && id !== activeChannelId) {
      Alert.alert("添付画像を取り消して移動しますか？", "本文は入力欄に残ります。引用は解除されます。", [
        { text: "キャンセル", style: "cancel" },
        { text: "移動する", onPress: move },
      ]);
    } else move();
  };

  useEffect(() => {
    const targetPostId = route?.params?.postId;
    if (!targetPostId || !channelsReady || imageLock.current) return;
    const targetPost = posts.find((post) => post.id === targetPostId);
    if (!targetPost) return;
    const targetChannel = visibleChannels.find(
      (channel) =>
        channel.id === targetPost.channelId || channel.name === targetPost.channel,
    );
    if (targetChannel) {
      moveToChannel(targetChannel.id, () => setExpandedPostId(targetPostId));
    }
    navigation.setParams({ postId: undefined, replyId: undefined });
  }, [channels, channelsReady, userProfiles, navigation, posts, route?.params?.postId, imageBusy]);

  useEffect(() => {
    if (!isOffline) {
      const pendingPosts = posts.filter((p) => p.status === "pending");
      if (pendingPosts.length > 0) {
        setIsLoading(true);
        setTimeout(() => {
          setPosts((prevPosts) =>
            prevPosts.map((p) =>
              p.status === "pending" ? { ...p, status: "sent" } : p,
            ),
          );
          pendingPosts.forEach((post) => {
            persistPostUpdate(post.id, { status: "sent" });
          });
          setIsLoading(false);
          Alert.alert(
            "📶 通信復旧",
            `ネットワークに再接続しました。\n待機していた ${pendingPosts.length} 件の投稿を自動送信しました！`,
          );
        }, 1200);
      }
    }
  }, [isOffline]);

  const resetChannelForm = () => {
    channelInitialForm.current = null;
    setIsAddChannelModalVisible(false);
    setEditingChannel(null);
    setNewChannelName("");
    setNewChannelIsReadOnly(false);
    setSelectedRoleGroups(["staff"]);
    setSelectedGrades([]);
    setSelectedMemberAudience("all");
    setSelectedNotificationRecipientUids([]);
  };

  const openAddChannelModal = () => {
    if (imageLock.current) return;
    if (!isStaffOrAbove || isOffline || membershipBatchPending || isSavingChannel) return;
    channelInitialForm.current = null;
    setEditingChannel(null);
    setNewChannelName("");
    setNewChannelIsReadOnly(false);
    setSelectedRoleGroups(["staff"]);
    setSelectedGrades([...grades]);
    setSelectedMemberAudience("all");
    setSelectedNotificationRecipientUids([]);
    setIsAddChannelModalVisible(true);
  };

  const openEditChannelModal = (channel) => {
    if (imageLock.current) return;
    if (!isStaffOrAbove || isOffline || membershipBatchPending || isSavingChannel) return;
    setEditingChannel(channel);
    setNewChannelName(channelDisplayName(channel));
    setNewChannelIsReadOnly(Boolean(channel.isReadOnly));
    const groups = getChannelAllowedRoleGroups(channel);
    setSelectedMemberAudience(channelMemberAudience(channel, audienceMembers));
    setSelectedRoleGroups(groups.filter((group) => ["staff", "guardian"].includes(group)));
    setSelectedGrades(channel.shareScope === "grades"
      ? [...(channel.allowedGrades || [])]
      : groups.some((group) => ["captain", "member"].includes(group)) ? [...grades] : []);
    setSelectedNotificationRecipientUids(channel.notificationRecipientUids || []);
    channelInitialForm.current = channelFormKey({
      isReadOnly: Boolean(channel.isReadOnly), memberAudience: channelMemberAudience(channel, audienceMembers),
      roleGroups: groups.filter(group => ['staff','guardian'].includes(group)),
      grades: channel.shareScope === 'grades' ? [...(channel.allowedGrades || [])] : groups.some(group => ['captain','member'].includes(group)) ? [...grades] : [],
      notificationRecipientUids: channel.notificationRecipientUids || [],
    });
    setIsAddChannelModalVisible(true);
  };

  const handleSaveChannel = async () => {
    if (!isStaffOrAbove || isOffline || !activeTeamId || membershipBatchPending || channelSaveRef.current || channelScopeRef.current?.key !== channelScopeKey) return;
    const trimmedName = newChannelName.trim();
    if (trimmedName === "") return;
    const onlyRename = editingChannel && trimmedName !== channelDisplayName(editingChannel) && channelInitialForm.current === channelFormKey({
      isReadOnly: newChannelIsReadOnly, memberAudience: selectedMemberAudience, roleGroups: selectedRoleGroups,
      grades: selectedGrades, notificationRecipientUids: selectedNotificationRecipientUids,
    });
    const includesMembers = selectedMemberAudience === "all" ||
      (selectedMemberAudience === "grades" && selectedGrades.length > 0);
    if (!onlyRename && selectedRoleGroups.length === 0 && !includesMembers) {
      Alert.alert("共有範囲", "公開するスタッフ・部員・保護者を1つ以上選択してください。");
      return;
    }

    const visit = channelScopeRef.current;
    channelSaveRef.current = visit;setIsSavingChannel(true);
    const previousActiveChannelId = activeChannelId;
    const nextChannel = onlyRename ? { ...editingChannel, displayName: trimmedName } : {
      ...(editingChannel || {}),
      id: editingChannel?.id || "ch_" + Date.now().toString(),
      name: editingChannel?.name || trimmedName,
      ...(editingChannel ? { displayName: trimmedName } : {}),
      isReadOnly: newChannelIsReadOnly,
      shareScope: selectedMemberAudience === "grades" ? "grades" : "roles",
      memberAudience: selectedMemberAudience,
      allowedRoleGroups: [...selectedRoleGroups, ...(selectedMemberAudience === "all" ? ["captain", "member"] : [])],
      allowedGrades: selectedMemberAudience === "grades" ? selectedGrades : [],
      allowedMembers: [],
      allowedMemberUids: [],
      notificationRecipientUids: selectedNotificationRecipientUids,
    };
    try {
      const updatedChannels = await saveWorkspaceChannel(activeTeamId, nextChannel, editingChannel, defaultChannels);
      if (channelScopeRef.current !== visit || channelSaveRef.current !== visit) return;
      setChannels(updatedChannels);
      moveToChannel(nextChannel.id);
      resetChannelForm();
    } catch (error) {
      if (channelScopeRef.current !== visit || channelSaveRef.current !== visit) return;
      setActiveChannelId(previousActiveChannelId);
      console.error("チャンネル保存エラー:", error);
      Alert.alert("保存できませんでした", error.message || "チャンネルの保存に失敗しました。");
    } finally {
      if (channelScopeRef.current === visit && channelSaveRef.current === visit) { channelSaveRef.current = null;setIsSavingChannel(false); }
    }
  };

  const handleDeleteChannel = (channel) => {
    if (imageLock.current) return;
    if (photos.length && channel.id === activeChannelId) {
      Alert.alert("添付画像があります", "画像を投稿するか、添付を取り消してから削除してください。");
      return;
    }
    if (channel.id === "ch_1" || channel.id === "ch_diary") {
      Alert.alert(
        "エラー",
        "この掲示板はシステムに必要なため削除できません。",
      );
      return;
    }
    Alert.alert(
      "チャンネルの削除",
      `タブ「${channelDisplayName(channel)}」を削除しますか？\n（※このタブに投稿された内容は表示されなくなります）`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除する",
          style: "destructive",
          onPress: async () => {
            const newChannels = channels.filter((c) => c.id !== channel.id);
            setChannels(newChannels);
            if (activeChannelId === channel.id) setActiveChannelId("ch_1");

            if (!isOffline && activeTeamId) {
              try {
                const teamRef = doc(db, "teams", activeTeamId);
                await updateDoc(teamRef, { channels: newChannels });
              } catch (error) {
                console.error("チャンネル削除エラー:", error);
              }
            }
          },
        },
      ],
    );
  };

  const toggleRoleGroupSelection = (roleGroup) => {
    setSelectedRoleGroups((current) =>
      current.includes(roleGroup)
        ? current.filter((item) => item !== roleGroup)
        : [...current, roleGroup],
    );
  };

  const toggleGradeSelection = (grade) => {
    setSelectedGrades((current) =>
      current.includes(grade)
        ? current.filter((item) => item !== grade)
        : [...current, grade],
    );
  };

  const toggleNotificationRecipient = (uid) => {
    setSelectedNotificationRecipientUids((current) => current.includes(uid)
      ? current.filter((item) => item !== uid) : [...current, uid]);
  };

  const pickPhotos = async () => {
    if (imageLock.current || photos.length >= 3 || isOffline) return;
    imageLock.current = true;
    setImageBusy(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 3 - photos.length, quality: 1,
      });
      if (!result.canceled && imageScope.current === destination) {
        setPhotos([...photos, ...result.assets].slice(0, 3));
        imagePostId.current = null;
      }
    } catch {
      Alert.alert("画像を選択できませんでした", "写真へのアクセス許可を確認してください。");
    } finally {
      imageLock.current = false;
      setImageBusy(false);
    }
  };

  const sendPhotos = async () => {
    if (isOffline || !imagesEnabled || !activeTeamId || !currentUserUid) {
      Alert.alert("画像を送信できません", "通信状態と掲示板の設定を確認してください。");
      return;
    }
    imageLock.current = true;
    setImageBusy(true);
    const content = newPostText.trim();
    const stillCurrent = () => imageScope.current === destination;
    try {
      if (!await confirmContentForSubmission(content, "workspace_post") || !stillCurrent()) return;
      if (!imagePostId.current) imagePostId.current = newImagePostId();
      await submitWorkspaceImages({
        teamId: activeTeamId, channelId: activeChannelId, uid: currentUserUid,
        postId: imagePostId.current, content,
        mentionedUids: getMentionedUids(content), replyTo: replyingTo,
      }, photos, stillCurrent);
      if (!stillCurrent()) return;
      imagePostId.current = null;
      setPhotos([]);
      setNewPostText("");
      setReplyingTo(null);
      Keyboard.dismiss();
    } catch (error) {
      if (stillCurrent()) Alert.alert("画像付き投稿を確認できませんでした", error.message === "image-size"
        ? "圧縮後に3MBを超える画像があります。画像を選び直してください。"
        : "入力内容を保持しています。投稿一覧と通信状態、投稿権限を確認してから再度お試しください。");
    } finally {
      imageLock.current = false;
      setImageBusy(false);
    }
  };

  const handleCreatePost = async () => {
    if (imageLock.current) return;
    if (newPostText.trim() === "") return;
    if (memberEntries.length === 0) {
      Alert.alert(
        "準備中",
        "メンバー情報を読み込んでいます。少し待ってから再度お試しください。",
      );
      return;
    }

    if (photos.length) return sendPhotos();
    const contentToPost = newPostText.trim();
    const canSubmit = await confirmContentForSubmission(
      contentToPost,
      "workspace_post",
    );
    if (!canSubmit) return;
    const currentReplyTo = replyingTo;
    const { shareScope, visibleToUids, readTargetUids } = getPostAudience(
      activeChannelObj,
      currentUserUid,
    );

    setNewPostText("");
    if (mainInputRef.current) {
      mainInputRef.current.clear();
    }
    setReplyingTo(null);
    Keyboard.dismiss();
    setIsLoading(true);

    const newPost = {
      id: Date.now().toString(),
      channelId: activeChannelObj.id,
      channel: activeChannelObj.name,
      shareScope,
      visibleToUids,
      readTargetUids,
      user: displayUserName,
      authorUid: currentUserUid,
      mentionedUids: getMentionedUids(contentToPost),
      content: contentToPost,
      time: "たった今",
      replyTo: currentReplyTo,
      reactions: {},
      attachments: [],
      replies: [],
      readBy: isReadEligible ? [currentUser] : [],
      readByUids: isReadEligible && currentUserUid ? [currentUserUid] : [],
      isPinned: false,
      status: isOffline ? "pending" : "sent",
      createdAt: Date.now(),
    };
    setPosts((prevPosts) => [newPost, ...prevPosts]);

    if (activeTeamId) {
      createWorkspacePost(activeTeamId, newPost).catch((error) => {
        console.log("掲示板投稿エラー:", error);
        Alert.alert(
          "投稿エラー",
          "投稿を共有できませんでした。通信状態を確認してください。",
        );
      });
    }
    setIsLoading(false);
  };

  const handleSendReply = async (postId) => {
    if (!postId || isSendingReplyRef.current) return;
    const replyText = replyDraftsByPostId[postId] || "";
    if (replyText.trim() === "") return;
    if (!posts.some((post) => post.id === postId)) {
      Alert.alert("送信できません", "対象の投稿が見つかりません。入力内容は保持しています。");
      return;
    }
    if (isOffline || !activeTeamId) {
      Alert.alert("送信できません", "オンライン状態とチーム選択を確認してください。入力内容は保持しています。");
      return;
    }

    isSendingReplyRef.current = true;
    try {
      const currentReplyText = replyText.trim();
      const canSubmit = await confirmContentForSubmission(
        currentReplyText,
        "workspace_reply",
      );
      if (!canSubmit) return;
      setIsLoading(true);

      const newReply = {
        id: Date.now().toString(),
        user: displayUserName,
        authorUid: currentUserUid,
        mentionedUids: getMentionedUids(currentReplyText),
        content: currentReplyText,
        time: "たった今",
        createdAt: Date.now(),
        status: "sent",
      };
      await appendWorkspacePostReply(activeTeamId, postId, newReply);

      setPosts((prevPosts) =>
        prevPosts.map((post) =>
          post.id === postId
            ? {
                ...post,
                replies: (post.replies || []).some((reply) => reply.id === newReply.id)
                  ? post.replies
                  : [...(post.replies || []), newReply],
              }
            : post,
        ),
      );
      setReplyDraftsByPostId((drafts) => {
        // 他スレッドや、送信開始後に編集した下書きは変更しない。
        if (drafts[postId] !== replyText) return drafts;
        const { [postId]: _sentDraft, ...remainingDrafts } = drafts;
        return remainingDrafts;
      });
    } catch (error) {
      console.log("掲示板返信エラー:", error);
      Alert.alert(
        "送信エラー",
        "返信を送信できませんでした。入力内容は保持しています。通信状態を確認して再度お試しください。",
      );
    } finally {
      isSendingReplyRef.current = false;
      setIsLoading(false);
    }
  };

  const closeReportModal = () => {
    if (isSubmittingReport) return;
    setIsReportModalVisible(false);
    setReportingTarget(null);
    setReportSubject("content");
    setReportReason("");
    setReportDetails("");
  };

  const openReportModal = (
    type,
    postId,
    replyId = null,
    targetUserUid = "",
  ) => {
    setReportingTarget({ type, postId, replyId, targetUserUid });
    setReportSubject("content");
    setReportReason("");
    setReportDetails("");
    setIsReportModalVisible(true);
    setActiveLongPressPostId(null);
    setActiveLongPressReply(null);
  };

  const submitReport = async () => {
    if (isOffline) {
      Alert.alert("エラー", "オフライン時は使用できません。");
      return;
    }
    if (!reportingTarget || !reportReason) {
      Alert.alert("入力確認", "通報理由を選択してください。");
      return;
    }

    setIsSubmittingReport(true);
    try {
      await submitSafetyReport({
        teamId: activeTeamId,
        targetType:
          reportingTarget.type === "reply"
            ? "workspace_reply"
            : "workspace_post",
        reportSubject,
        reason: reportReason,
        details: reportDetails,
        postId: reportingTarget.postId,
        replyId: reportingTarget.replyId || null,
      });
      setIsReportModalVisible(false);
      setReportingTarget(null);
      setReportSubject("content");
      setReportReason("");
      setReportDetails("");
      Alert.alert(
        "通報を受け付けました",
        "運営が内容を確認します。緊急の危険がある場合は、保護者・所属団体責任者・警察等の適切な窓口にも連絡してください。",
      );
    } catch (error) {
      console.log("通報送信エラー:", error);
      Alert.alert(
        "通報できませんでした",
        error?.message || "通信状態を確認し、時間をおいて再度お試しください。",
      );
    } finally {
      setIsSubmittingReport(false);
    }
  };

  const handleReaction = async (postId, emoji) => {
    try {
      if (await reactionState.submitReaction(postId, emoji)) {
        setActiveReactionPostId((current) => current === postId ? null : current);
      }
    } catch {
      Alert.alert("スタンプを送れませんでした", "通信状態を確認して再度お試しください。解消しない場合はチーム管理者にお問い合わせください。");
    }
  };

  const handleOpenReactionPicker = async (postId) => {
    const request = ++reactionPickerRequestRef.current;
    if (activeReactionPostId === postId) { setActiveReactionPostId(null); return; }
    try {
      if (await reactionState.prepareReaction(postId) && request === reactionPickerRequestRef.current) setActiveReactionPostId(postId);
    } catch {
      Alert.alert("スタンプを確認できませんでした", "通信状態を確認して再度お試しください。");
    }
  };

  const togglePin = (postId) => {
    const targetPost = posts.find((post) => post.id === postId);
    if (!targetPost) return;
    const isPinned = !targetPost.isPinned;
    setPosts((prevPosts) =>
      prevPosts.map((post) =>
        post.id === postId ? { ...post, isPinned } : post,
      ),
    );
    persistPostUpdate(postId, { isPinned });
    setActiveLongPressPostId(null);
  };

  const handleDeletePost = (postId) => {
    Alert.alert("削除の確認", "本当に削除しますか？", [
      { text: "キャンセル" },
      {
        text: "削除",
        style: "destructive",
        onPress: () => {
          const patch = {
            status: "deleted",
            deletedBy: displayUserName,
            deletedAt: new Date().toISOString(),
          };
          setPosts((prevPosts) =>
            prevPosts.map((post) =>
              post.id === postId ? { ...post, ...patch } : post,
            ),
          );
          persistPostUpdate(postId, patch);
          setActiveLongPressPostId(null);
        },
      },
    ]);
  };

  const handleShareToNotice = (post) => {
    const label = channelDisplayName(channels.find(channel => channel.id === post.channelId || channel.name === post.channel)) || post.channel;
    Alert.alert(
      "掲示板へ共有",
      `「${label}」の投稿を掲示板に共有しますか？`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "共有する",
          onPress: async () => {
            setIsLoading(true);
            const noticeId = "notice_" + Date.now().toString();
            const newNotice = {
              id: noticeId,
              title: `【${label}より】${post.user} の投稿`,
              content: post.content,
              date: new Date().toLocaleDateString("ja-JP"),
              author: displayUserName,
              authorUid: currentUserUid,
              readBy: [currentUser],
              isImportant: false,
              isSharedPost: true,
              createdAt: Date.now(),
              status: "active",
            };

            if (typeof setNotices === "function")
              setNotices((prev) => [newNotice, ...prev]);
            else if (notices && Array.isArray(notices))
              notices.unshift(newNotice);

            try {
              if (activeTeamId) await createNotice(activeTeamId, newNotice);
            } catch (error) {
              console.log("Firestore共有エラー:", error);
            }

            setIsLoading(false);
            Alert.alert(
              "共有完了",
              "掲示板に共有しました！\n「掲示板」タブをご確認ください。",
            );
            setActiveLongPressPostId(null);
          },
        },
      ],
    );
  };

  const handleManageNotification = (notif, action) => {
    const targetPost = posts.find((post) => post.id === notif.postId);
    if (!targetPost) return;

    if (separateReads && activeTeamId) {
      markWorkspaceNotificationState(activeTeamId, targetPost.id, currentUserUid,
        notif.replyId ? `reply:${notif.replyId}` : "post", action).catch(() => Alert.alert("通知を更新できませんでした", "通信状態を確認して再試行してください。"));
      return;
    }

    if (notif.replyId) {
      const replies = (targetPost.replies || []).map((reply) => {
        if (reply.id !== notif.replyId) return reply;
        if (action === "read") {
          return {
            ...reply,
            readNotifs: [
              ...new Set([...(reply.readNotifs || []), currentUser]),
            ],
          };
        }
        return {
          ...reply,
          dismissedNotifs: [
            ...new Set([...(reply.dismissedNotifs || []), currentUser]),
          ],
        };
      });

      setPosts((prevPosts) =>
        prevPosts.map((post) =>
          post.id === targetPost.id ? { ...post, replies } : post,
        ),
      );
      persistReplyUpdate(targetPost.id, notif.replyId, (reply) =>
        action === "read"
          ? {
              ...reply,
              readNotifs: [
                ...new Set([...(reply.readNotifs || []), currentUser]),
              ],
            }
          : {
              ...reply,
              dismissedNotifs: [
                ...new Set([...(reply.dismissedNotifs || []), currentUser]),
              ],
            },
      );
      return;
    }

    const patch =
      action === "read"
        ? {
            readNotifs: [
              ...new Set([...(targetPost.readNotifs || []), currentUser]),
            ],
          }
        : {
            dismissedNotifs: [
              ...new Set([
                ...(targetPost.dismissedNotifs || []),
                currentUser,
              ]),
            ],
          };
    setPosts((prevPosts) =>
      prevPosts.map((post) =>
        post.id === targetPost.id ? { ...post, ...patch } : post,
      ),
    );
    persistPostUpdate(targetPost.id, patch);
  };

  const renderContentWithMentions = (text) => {
    const parts = text.split(/(@\S+)/g);
    return parts.map((part, index) =>
      part.startsWith("@") ? (
        <Text key={index} style={styles.mentionText}>
          {part}
        </Text>
      ) : (
        <Text key={index}>{part}</Text>
      ),
    );
  };

  const toggleThread = (postId) => {
    setExpandedPostId(expandedPostId === postId ? null : postId);
    if (expandedPostId !== postId) {
      setIsReplyFocused(false);
      setActiveLongPressReply(null);
    }
  };

  const insertText = (textToInsert) => {
    if (imageLock.current) return;
    imagePostId.current = null;
    setNewPostText((prev) => prev + textToInsert);
  };

  let filteredPosts = posts.filter(
    (post) =>
      post.channel === activeChannelObj?.name &&
      post.status !== "deleted" &&
      post.moderationStatus !== "hidden" &&
      !isBlockedUser(resolveContentAuthorUid(post.authorUid, post.user)),
  );
  if (searchQuery.trim() !== "") {
    filteredPosts = filteredPosts.filter(
      (post) =>
        post.content.includes(searchQuery) || post.user.includes(searchQuery),
    );
  }

  const pinnedPosts = filteredPosts.filter((p) => p.isPinned);
  const regularPosts = filteredPosts
    .filter((p) => !p.isPinned)
    .sort((a, b) => {
      if (a.status === "pending" && b.status !== "pending") return -1;
      if (a.status !== "pending" && b.status === "pending") return 1;
      return 0;
    });

  const renderPostCard = (post, isPinnedArea = false) => {
    const viewport = isPinnedArea ? pinnedImages : feedImages;
    const isPending = post.status === "pending";
    const validReplies = post.replies
      ? post.replies.filter(
          (reply) =>
            reply.status !== "deleted" &&
            reply.moderationStatus !== "hidden" &&
            !isBlockedUser(
              resolveContentAuthorUid(reply.authorUid, reply.user),
            ),
        )
      : [];

    const isExpanded = expandedPostId === post.id;
    const readTargetProfiles = getPostReadTargetProfiles(post);
    const unreadProfiles = getUnreadPostProfiles(post);
    const readTargetCount = readTargetProfiles.length;
    const readCount = Math.max(0, readTargetCount - unreadProfiles.length);
    const isUnread =
      isReadEligible &&
      post.user !== displayUserName &&
      !isPostReadByCurrentUser(post);
    const markRead = () => {
      if (isPending || !isUnread || imageScope.current !== destination) return;
      setPosts((prevPosts) =>
        prevPosts.map((p) =>
          p.id === post.id
            ? {
                ...p,
                readBy: [...new Set([...(p.readBy || []), currentUser])],
                readByUids: currentUserUid
                  ? [
                      ...new Set([
                        ...(p.readByUids || []),
                        currentUserUid,
                      ]),
                    ]
                  : p.readByUids || [],
              }
            : p,
        ),
      );
      if (activeTeamId) {
        markWorkspacePostRead(
          activeTeamId,
          post.id,
          currentUserUid,
          currentUser,
          separateReads,
        ).catch((error) => {
          console.log("掲示板既読更新エラー:", error);
        });
      }
    };

    return (
      <TouchableOpacity
        key={post.id}
        style={[
          styles.postCard,
          isPinnedArea && styles.pinnedCard,
          isPending && styles.pendingCard,
          isPinnedArea && { marginBottom: 10 },
          activeLongPressPostId === post.id && {
            zIndex: 9999,
            elevation: 9999,
          },
        ]}
        activeOpacity={0.8}
        onLayout={post.imageBatch ? event => viewport.layout(post.id, event.nativeEvent.layout) : undefined}
        onPress={() => {
          if (!isPending) {
            toggleThread(post.id);
            markRead();
          }
        }}
        onLongPress={() => !isPending && setActiveLongPressPostId(post.id)}
        delayLongPress={300}
      >
        {isPending && (
          <View style={styles.pendingHeader}>
            <ActivityIndicator
              size="small"
              color={COLORS.secondary}
              style={{ marginRight: 5 }}
            />
            <Text style={styles.pendingHeaderText}>
              電波復旧待ち（自動送信されます）
            </Text>
          </View>
        )}
        <View style={styles.postHeader}>
          <View
            style={[styles.userIcon, isPending && { backgroundColor: "#aaa" }]}
          >
            <Text style={styles.userIconText}>{post.user.charAt(0)}</Text>
          </View>
          <Text
            style={[
              styles.postUser,
              isUnread && { fontWeight: "900", color: "#000" },
            ]}
          >
            {post.user}
          </Text>
          {isUnread && <Text style={styles.newPostBadge}>NEW</Text>}
          <Text style={styles.postTime}>
            {isPending
              ? "送信待機中..."
              : `${formatRelativeTime(post.createdAt, post.time, currentTime)}${post.editedAt ? "・編集済み" : ""}`}
          </Text>
        </View>

        {post.replyTo && isExpanded && (
          <View style={styles.quoteContainer}>
            <Text style={styles.quoteUser}>{post.replyTo.user}</Text>
            <Text style={styles.quoteContent} numberOfLines={2}>
              {post.replyTo.content}
            </Text>
          </View>
        )}

        <Text
          style={styles.postContent}
          numberOfLines={isExpanded || isPinnedArea ? undefined : 1}
        >
          {renderContentWithMentions(post.content)}
        </Text>
        {post.imageBatch && activeChannelObj && post.channelId === activeChannelId && !membershipBatchPending &&
          canViewChannel(activeChannelObj, { ...currentUserProfile, role: userRole }, audienceMembers) &&
          <WorkspacePostAttachments key={destination + post.imageBatch} viewport={viewport}
          post={post} teamId={activeTeamId} uid={currentUserUid} onViewed={markRead}
          now={currentTime} offline={isOffline} />}

        {!isPending && isPinnedArea && (
          <View style={styles.compactReactions}>
            {Object.entries(post.reactions || {}).map(([emoji, count]) => (
              <TouchableOpacity key={emoji} disabled={!canViewWorkspaceReactionSenders(post, currentUserUid, userRole) || isOffline}
                onPress={(event) => { event.stopPropagation(); reactionState.openDetails(post.id, emoji); }}
                accessibilityLabel={`${emoji} ${count}件のスタンプ送信者`}>
                <Text style={styles.compactReactionText}>{emoji}{count}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {!isPending && !isExpanded && !isPinnedArea && (
          <View style={styles.compactFooter}>
            <Text style={styles.compactFooterText}>
              タップして詳細を表示{" "}
              {validReplies.length > 0 ? `(💬 ${validReplies.length}件)` : ""}
            </Text>
            {Object.keys(post.reactions || {}).length > 0 && (
              <View style={styles.compactReactions}>
                {Object.entries(post.reactions || {}).map(([emoji, count]) => (
                  <TouchableOpacity key={emoji} disabled={!canViewWorkspaceReactionSenders(post, currentUserUid, userRole) || isOffline}
                    onPress={(event) => { event.stopPropagation(); reactionState.openDetails(post.id, emoji); }}
                    accessibilityLabel={`${emoji} ${count}件のスタンプ送信者`}>
                    <Text style={styles.compactReactionText}>{emoji}{count}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        )}

        {!isPending && isExpanded && !isPinnedArea && (
          <View style={styles.actionBar}>
            <View style={styles.actionLeft}>
              <Text style={styles.replyCountText}>
                💬{" "}
                {validReplies.length > 0
                  ? `${validReplies.length}件の返信`
                  : "返信なし"}
              </Text>
            </View>
            <View style={styles.actionRight}>
              <TouchableOpacity
                disabled={!isStaffOrAbove}
                onPress={() => setSelectedUnreadPost(post)}
                style={styles.readCountButton}
              >
                <Text
                  style={[
                    styles.readCountText,
                    isStaffOrAbove && styles.readCountTextClickable,
                  ]}
                >
                  既読 {readCount}/{readTargetCount}
                  {isStaffOrAbove ? " ›" : ""}
                </Text>
              </TouchableOpacity>
              <View style={styles.reactionsContainer}>
                {(() => {
                  const hasReacted = Boolean(
                    reactionState.ownReactions[post.id],
                  );
                  return (
                    <>
                      {Object.entries(post.reactions || {}).map(
                        ([emoji, count]) => (
                          <TouchableOpacity
                            key={emoji}
                            style={styles.reactionBadge}
                            disabled={!canViewWorkspaceReactionSenders(post, currentUserUid, userRole) || isOffline}
                            onPress={(event) => { event.stopPropagation(); reactionState.openDetails(post.id, emoji); }}
                            accessibilityLabel={`${emoji} ${count}件のスタンプ送信者`}
                          >
                            <Text style={styles.reactionText}>
                              {emoji} {count}
                            </Text>
                          </TouchableOpacity>
                        ),
                      )}
                  <TouchableOpacity
                    style={styles.addReactionBadge}
                    disabled={hasReacted || isOffline || reactionState.busyPostId === post.id}
                    onPress={(event) => { event.stopPropagation(); handleOpenReactionPicker(post.id); }}
                    accessibilityLabel={hasReacted ? "スタンプ送信済み" : "スタンプを送る"}
                  >
                    <Text style={styles.addReactionText}>{hasReacted ? "✓" : "+"}</Text>
                  </TouchableOpacity>
                  {activeReactionPostId === post.id && !hasReacted && (
                    <View style={styles.reactionPicker}>
                      {REACTION_EMOJIS.map((emoji) => (
                        <TouchableOpacity
                          key={emoji}
                          disabled={reactionState.busyPostId === post.id}
                          onPress={(event) => { event.stopPropagation(); handleReaction(post.id, emoji); }}
                        >
                          <Text style={styles.reactionPickerEmoji}>{emoji}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                    </>
                  );
                })()}
              </View>
            </View>
          </View>
        )}

        {activeLongPressPostId === post.id && !isPending && (
          <View style={styles.longPressMenu}>
            {isStaffOrAbove && (
              <>
                <TouchableOpacity
                  style={styles.longPressMenuItem}
                  onPress={() => togglePin(post.id)}
                >
                  <Text style={styles.longPressMenuText}>
                    {post.isPinned ? "📌 固定を解除" : "📌 固定する"}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.longPressMenuItem}
                  onPress={() => handleShareToNotice(post)}
                >
                  <Text style={styles.longPressMenuText}>📋 掲示板に共有</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.longPressMenuItem}
                  onPress={() => handleModerateContent(post.id)}
                >
                  <Text
                    style={[styles.longPressMenuText, { color: COLORS.danger }]}
                  >
                    🛡️ 管理者として非表示
                  </Text>
                </TouchableOpacity>
                {post.authorUid !== currentUserUid && (
                  <TouchableOpacity
                    style={styles.longPressMenuItem}
                    onPress={() => handleDeletePost(post.id)}
                  >
                    <Text
                      style={[
                        styles.longPressMenuText,
                        { color: COLORS.danger },
                      ]}
                    >
                      🗑 管理者として削除
                    </Text>
                  </TouchableOpacity>
                )}
              </>
            )}
            {post.authorUid === currentUserUid && (
              <>
                <TouchableOpacity
                  style={styles.longPressMenuItem}
                  onPress={() =>
                    openOwnContentEditor({
                      postId: post.id,
                      content: post.content,
                    })
                  }
                >
                  <Text style={styles.longPressMenuText}>✏️ 投稿を編集</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.longPressMenuItem}
                  onPress={() => handleDeleteOwnContent({ postId: post.id })}
                >
                  <Text
                    style={[styles.longPressMenuText, { color: COLORS.danger }]}
                  >
                    🗑 自分の投稿を削除
                  </Text>
                </TouchableOpacity>
              </>
            )}
            {canBlockUser(
              resolveContentAuthorUid(post.authorUid, post.user),
            ) && (
              <TouchableOpacity
                style={styles.longPressMenuItem}
                onPress={() =>
                  handleBlockUser(
                    resolveContentAuthorUid(post.authorUid, post.user),
                    post.user,
                  )
                }
              >
                <Text
                  style={[styles.longPressMenuText, { color: COLORS.danger }]}
                >
                  🚫 このユーザーをブロック
                </Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.longPressMenuItem}
              disabled={imageBusy}
              onPress={() => {
                insertText(`@${post.user} `);
                setActiveLongPressPostId(null);
              }}
            >
              <Text style={styles.longPressMenuText}>@ メンションする</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.longPressMenuItem}
              disabled={imageBusy}
              onPress={() => {
                if (imageLock.current) return;
                imagePostId.current = null;
                setReplyingTo({ user: post.user, content: post.content });
                setActiveLongPressPostId(null);
              }}
            >
              <Text style={styles.longPressMenuText}>↩️ リプライする</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.longPressMenuItem}
              onPress={() =>
                openReportModal(
                  "post",
                  post.id,
                  null,
                  resolveContentAuthorUid(post.authorUid, post.user),
                )
              }
            >
              <Text
                style={[styles.longPressMenuText, { color: COLORS.danger }]}
              >
                🚨 報告する
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.longPressMenuItem}
              onPress={() => setActiveLongPressPostId(null)}
            >
              <Text
                style={[styles.longPressMenuText, { color: COLORS.textSub }]}
              >
                ✕ キャンセル
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {expandedPostId === post.id && !isPending && !isPinnedArea && (
          <View style={styles.threadContainer}>
            <View style={styles.replyInputContainer}>
              <TextInput
                ref={replyInputRef}
                style={styles.replyInput}
                placeholder="返信を追加..."
                value={replyDraftsByPostId[post.id] || ""}
                onChangeText={(text) =>
                  setReplyDraftsByPostId((drafts) => ({
                    ...drafts,
                    [post.id]: text,
                  }))
                }
                multiline
                onFocus={() => setIsReplyFocused(true)}
                onBlur={() => setIsReplyFocused(false)}
              />
              <TouchableOpacity
                style={[
                  styles.sendButton,
                  isOffline && { backgroundColor: COLORS.secondary },
                ]}
                onPress={() => handleSendReply(post.id)}
              >
                <Text style={styles.sendButtonText}>送信</Text>
              </TouchableOpacity>
            </View>

            {validReplies.map((reply) => {
              const isReplyPending = reply.status === "pending";
              return (
                <TouchableOpacity
                  key={reply.id}
                  style={[
                    styles.replyCard,
                    { position: "relative", zIndex: 1 },
                    isReplyPending && styles.pendingCard,
                    activeLongPressReply?.replyId === reply.id && {
                      zIndex: 9999,
                      elevation: 9999,
                    },
                  ]}
                  activeOpacity={0.8}
                  onLongPress={() =>
                    !isReplyPending &&
                    setActiveLongPressReply({
                      postId: post.id,
                      replyId: reply.id,
                    })
                  }
                  delayLongPress={400}
                >
                  {isReplyPending && (
                    <Text
                      style={[styles.pendingHeaderText, { marginBottom: 5 }]}
                    >
                      🕒 待機中
                    </Text>
                  )}
                  <View style={styles.postHeader}>
                    <Text style={styles.replyUser}>{reply.user}</Text>
                    <Text style={styles.postTime}>
                      {isReplyPending
                        ? "待機中..."
                        : `${formatRelativeTime(reply.createdAt, reply.time, currentTime)}${reply.editedAt ? "・編集済み" : ""}`}
                    </Text>
                  </View>
                  <Text style={styles.replyContent}>
                    {renderContentWithMentions(reply.content)}
                  </Text>
                  {activeLongPressReply?.replyId === reply.id &&
                    !isReplyPending && (
                      <View
                        style={[styles.longPressMenu, { top: 10, right: 10 }]}
                      >
                        {isStaffOrAbove && (
                          <>
                            <TouchableOpacity
                              style={styles.longPressMenuItem}
                              onPress={() =>
                                handleModerateContent(post.id, reply.id)
                              }
                            >
                              <Text
                                style={[
                                  styles.longPressMenuText,
                                  { color: COLORS.danger },
                                ]}
                              >
                                🛡️ 管理者として非表示
                              </Text>
                            </TouchableOpacity>
                            {reply.authorUid !== currentUserUid && (
                              <TouchableOpacity
                                style={styles.longPressMenuItem}
                                onPress={() => {
                                  const replies = (post.replies || []).map(
                                    (item) =>
                                      item.id === reply.id
                                        ? {
                                            ...item,
                                            status: "deleted",
                                            deletedBy: displayUserName,
                                            deletedAt: new Date().toISOString(),
                                          }
                                        : item,
                                  );
                                  setPosts((prevPosts) =>
                                    prevPosts.map((p) =>
                                      p.id === post.id ? { ...p, replies } : p,
                                    ),
                                  );
                                  persistReplyUpdate(
                                    post.id,
                                    reply.id,
                                    (item) => ({
                                      ...item,
                                      status: "deleted",
                                      deletedBy: displayUserName,
                                      deletedAt: new Date().toISOString(),
                                    }),
                                  );
                                  setActiveLongPressReply(null);
                                }}
                              >
                                <Text
                                  style={[
                                    styles.longPressMenuText,
                                    { color: COLORS.danger },
                                  ]}
                                >
                                  🗑 管理者として削除
                                </Text>
                              </TouchableOpacity>
                            )}
                          </>
                        )}
                        {reply.authorUid === currentUserUid && (
                          <>
                            <TouchableOpacity
                              style={styles.longPressMenuItem}
                              onPress={() =>
                                openOwnContentEditor({
                                  postId: post.id,
                                  replyId: reply.id,
                                  content: reply.content,
                                })
                              }
                            >
                              <Text style={styles.longPressMenuText}>
                                ✏️ 返信を編集
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={styles.longPressMenuItem}
                              onPress={() =>
                                handleDeleteOwnContent({
                                  postId: post.id,
                                  replyId: reply.id,
                                })
                              }
                            >
                              <Text
                                style={[
                                  styles.longPressMenuText,
                                  { color: COLORS.danger },
                                ]}
                              >
                                🗑 自分の返信を削除
                              </Text>
                            </TouchableOpacity>
                          </>
                        )}
                        {canBlockUser(
                          resolveContentAuthorUid(reply.authorUid, reply.user),
                        ) && (
                          <TouchableOpacity
                            style={styles.longPressMenuItem}
                            onPress={() =>
                              handleBlockUser(
                                resolveContentAuthorUid(
                                  reply.authorUid,
                                  reply.user,
                                ),
                                reply.user,
                              )
                            }
                          >
                            <Text
                              style={[
                                styles.longPressMenuText,
                                { color: COLORS.danger },
                              ]}
                            >
                              🚫 このユーザーをブロック
                            </Text>
                          </TouchableOpacity>
                        )}
                        <TouchableOpacity
                          style={styles.longPressMenuItem}
                          onPress={() =>
                            openReportModal(
                              "reply",
                              post.id,
                              reply.id,
                              resolveContentAuthorUid(
                                reply.authorUid,
                                reply.user,
                              ),
                            )
                          }
                        >
                          <Text
                            style={[
                              styles.longPressMenuText,
                              { color: COLORS.danger },
                            ]}
                          >
                            🚨 報告する
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.longPressMenuItem}
                          onPress={() => setActiveLongPressReply(null)}
                        >
                          <Text
                            style={[
                              styles.longPressMenuText,
                              { color: COLORS.textSub },
                            ]}
                          >
                            ✕ キャンセル
                          </Text>
                        </TouchableOpacity>
                      </View>
                    )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={
          Platform.OS === "ios"
            ? "padding"
            : Platform.OS === "android"
              ? "height"
              : undefined
        }
      >
        <View
          style={[
            styles.header,
            isOffline && styles.headerOffline,
            { paddingVertical: 10, height: "auto", minHeight: 60 },
          ]}
        >
          <TouchableOpacity
            style={{ flex: 1, justifyContent: "center", marginRight: 10 }}
            activeOpacity={canOpenTeamSelect ? 0.75 : 1}
            disabled={!canOpenTeamSelect || imageBusy}
            onPress={() => navigation.navigate("TeamSelect")}
          >
            <Text style={styles.headerTitle} numberOfLines={1}>
              {isOffline
                ? "⚠️ オフラインモード"
                : `🏢 ${teamName || "チーム未設定"}`}
            </Text>
            <Text
              style={{
                color: "#e6f2ff",
                fontSize: 11,
                marginTop: 2,
                fontWeight: "bold",
              }}
              numberOfLines={1}
            >
              こんにちは、{displayUserName} さん
            </Text>
          </TouchableOpacity>
          <View style={styles.headerRight}>
            <TouchableOpacity
              style={styles.headerIconBtn}
              onPress={() => navigation.navigate("NotificationCenter")}
            >
              <Text style={styles.headerIcon}>🔔</Text>
              {unreadTotal > 0 && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>
                    {unreadTotal > 99 ? "99+" : unreadTotal}
                  </Text>
                </View>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.headerIconBtn}
              onPress={() => navigation.navigate("Settings")}
            >
              <Text style={styles.headerIcon}>⚙️</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.menuRow}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.menuScroll}
          >
            {!isGuardian && (
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => navigation.navigate("TacticalNotes")}
              accessibilityLabel="戦術ノート"
            >
              <View style={styles.menuIconContainer}>
                <Text style={styles.menuIconText}>📋</Text>
              </View>
              <Text style={styles.menuLabel}>戦術ノート</Text>
            </TouchableOpacity>
            )}

            {!isGuardian && (
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => navigation.navigate("Diary")}
            >
              <View style={styles.menuIconContainer}>
                <Text style={styles.menuIconText}>📝</Text>
                {/* ★ 修正：カレンダーにあったメディカルの通知バッジを振り返りに移動！ */}
                {isStaffOrAbove && unreadMedicalDangerCount > 0 && (
                  <View accessibilityLabel="未確認の体調アラートがあります" style={[styles.menuBadge, { minWidth: 10, width: 10, height: 10, borderRadius: 5 }]} />
                )}
              </View>
              <Text style={styles.menuLabel}>振り返り</Text>
            </TouchableOpacity>
            )}

            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => navigation.navigate("Calendar")}
            >
              <View style={styles.menuIconContainer}>
                <Text style={styles.menuIconText}>📅</Text>
                {/* ★ 修正：ここからバッジを削除しました */}
              </View>
              <Text style={styles.menuLabel}>カレンダー</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => navigation.navigate("ProjectList")}
            >
              <View style={styles.menuIconContainer}>
                <Text style={styles.menuIconText}>🎬</Text>
              </View>
              <Text style={styles.menuLabel}>動画</Text>
            </TouchableOpacity>

            {isStaffOrAbove && (
              <TouchableOpacity
                style={styles.menuItem}
                onPress={() => navigation.navigate("Roster")}
              >
                <View style={styles.menuIconContainer}>
                  <Text style={styles.menuIconText}>📖</Text>
                </View>
                <Text style={styles.menuLabel}>選手名簿</Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>

        {isOffline && (
          <View style={styles.offlineBanner}>
            <ActivityIndicator
              size="small"
              color="#fff"
              style={{ marginRight: 8 }}
            />
            <Text style={styles.offlineBannerText}>
              現在オフラインです。投稿は通信復旧時に自動で送信されます。
            </Text>
          </View>
        )}

        <View style={styles.searchContainer}>
          <TextInput
            style={styles.searchInput}
            placeholder="投稿やメッセージを検索..."
            onSubmitEditing={() => history?.searchAll()}
            value={searchQuery}
            onChangeText={setSearchQuery}
            editable={!isOffline}
          />
        </View>

        <View style={styles.channelSection}>
          <HistoryLoadingControls history={history} search={Boolean(searchQuery.trim())} />
          <View style={styles.channelHelpRow}>
          <ScrollView
            horizontal
            style={{ flex: 1 }}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.channelScroll}
          >
            {visibleChannels.map((channel) => (
              <TouchableOpacity
                key={channel.id}
                style={[
                  styles.channelTab,
                  activeChannelId === channel.id && styles.activeTab,
                ]}
                disabled={imageBusy}
                onPress={() => moveToChannel(channel.id)}
                onLongPress={() => {
                  if (!isStaffOrAbove) return;
                  openEditChannelModal(channel);
                }}
              >
                <Text
                  style={[
                    styles.channelTabText,
                    activeChannelId === channel.id && styles.activeTabText,
                  ]}
                >
                  {channel.shareScope === "team" ? "# " : "🔐 "}
                  {channelDisplayName(channel)} {channel.isReadOnly && "🔒"}
                </Text>
              </TouchableOpacity>
            ))}
            {canCreateChannel && !isOffline && (
              <TouchableOpacity
                style={styles.addChannelButton}
                onPress={openAddChannelModal}
              >
                <Text style={styles.addChannelButtonText}>＋ 追加</Text>
              </TouchableOpacity>
            )}
          </ScrollView>
          <GuideHelpLink topic="communication" style={{ marginRight: 10 }} />
          </View>
        </View>

        {pinnedPosts.length > 0 && (
          <View style={styles.pinnedContainer}>
            <View style={styles.pinnedHeaderTitleRow}>
              <Text style={styles.pinnedHeaderTitleText}>
                📌 ピン留めされた投稿 ({pinnedPosts.length}件)
              </Text>
            </View>
            <ScrollView
              style={styles.pinnedScrollArea}
              {...pinnedImages.props}
              nestedScrollEnabled={true}
            >
              {pinnedPosts.map((post) => renderPostCard(post, true))}
            </ScrollView>
          </View>
        )}

        <ScrollView
          style={styles.feedSection}
          {...feedImages.props}
          contentContainerStyle={{ paddingBottom: 100 }}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => {
            reactionPickerRequestRef.current++;
            setActiveReactionPostId(null);
            setActiveLongPressPostId(null);
            setActiveLongPressReply(null);
          }}
        >
          {regularPosts.length === 0 ? (
            <Text style={styles.emptyText}>{channelError || (!channelsReady
              ? (isOffline ? "接続後に掲示板を読み込みます。" : "掲示板を読み込み中...")
              : !activeChannelObj ? "表示できる掲示板がありません。"
              : postsLoading ? "投稿を読み込み中..." : "まだ投稿がありません。")}</Text>
          ) : (
            regularPosts.map((post) => renderPostCard(post, false))
          )}
        </ScrollView>

        {!isReplyFocused && activeChannelObj && (
          <View style={styles.createPostContainer}>
            {!canPostToReadOnly && activeChannelObj.isReadOnly ? (
              <View style={styles.readOnlyContainer}>
                <Text style={styles.readOnlyText}>
                  ※「{channelDisplayName(activeChannelObj)}
                  」は管理者・キャプテンのみ投稿可能です。
                </Text>
              </View>
            ) : (
              <>
                {replyingTo && (
                  <View style={styles.replyingToPreview}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.replyingToUser}>
                        {replyingTo.user} へのリプライ
                      </Text>
                      <Text style={styles.replyingToContent} numberOfLines={1}>
                        {replyingTo.content}
                      </Text>
                    </View>
                    <TouchableOpacity
                      disabled={imageBusy}
                      onPress={() => {
                        if (imageLock.current) return;
                        imagePostId.current = null;
                        setReplyingTo(null);
                      }}
                      style={styles.cancelReplyBtn}
                      accessibilityLabel="リプライを解除"
                    >
                      <Text style={styles.cancelReplyBtnText}>✕</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {photos.length > 0 && (
                  <View style={{ marginBottom: 8 }}>
                    <Text style={{ fontSize: 12, marginBottom: 6 }}>
                      {isOffline ? "画像は接続後に投稿できます" : `画像 ${photos.length}/3枚 ・ 保存期間3カ月 ・ 投稿後は差し替え不可`}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 12 }}>
                      {photos.map((asset, index) => (
                        <View key={index}>
                          <TouchableOpacity onPress={() => setPreview(asset.uri)} accessibilityLabel="添付画像を確認">
                            <Image source={{ uri: asset.uri }} style={{ width: 72, height: 64, borderRadius: 6 }} />
                          </TouchableOpacity>
                          <TouchableOpacity disabled={imageBusy} accessibilityLabel={`画像${index + 1}を取り消す`}
                            onPress={() => { imagePostId.current = null; setPhotos(photos.filter((_, i) => i !== index)); }}
                            style={{ position: "absolute", right: -5, top: -5, backgroundColor: "#25354a", borderRadius: 14, padding: 5 }}>
                            <Text style={{ color: "white" }}> × </Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                    {preview && <WorkspaceImageViewer image={preview} close={() => setPreview(null)} />}
                  </View>
                )}
                <View style={styles.inputRow}>
                  {imagesEnabled && !isOffline && photos.length < 3 && (
                    <TouchableOpacity disabled={imageBusy} onPress={pickPhotos}
                      accessibilityRole="button" accessibilityLabel="写真を添付"
                      style={{ width: 44, height: 44, justifyContent: "center", opacity: imageBusy ? 0.4 : 1 }}>
                      <PhotoIcon />
                    </TouchableOpacity>
                  )}
                  <TextInput
                    ref={mainInputRef}
                    editable={!imageBusy}
                    style={styles.createPostInput}
                    placeholder={`# ${channelDisplayName(activeChannelObj)} に${isOffline ? "下書きを作成..." : "新しく投稿する..."}`}
                    value={newPostText}
                    onChangeText={text => { if (!imageLock.current) { imagePostId.current = null; setNewPostText(text); } }}
                    multiline
                  />
                  <TouchableOpacity
                    style={[
                      styles.createPostButton,
                      isOffline && { backgroundColor: COLORS.secondary },
                      newPostText.trim() === "" &&
                        styles.createPostButtonDisabled,
                    ]}
                    onPress={handleCreatePost}
                    disabled={imageBusy || newPostText.trim() === "" || (photos.length > 0 && isOffline)}
                  >
                    <Text style={styles.createPostButtonText}>
                      {imageBusy ? "処理中" : isOffline ? "待機" : "投稿"}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        )}
      </KeyboardAvoidingView>

      {(isLoading || isSavingChannel) && (
        <View style={styles.globalLoadingOverlay}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.globalLoadingText}>通信中...</Text>
        </View>
      )}

      <Modal
        visible={Boolean(editingOwnContent)}
        transparent={true}
        animationType="fade"
        onRequestClose={closeOwnContentEditor}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={[styles.modalContent, styles.ownContentEditor]}>
            <Text style={styles.modalTitle}>
              {editingOwnContent?.replyId ? "返信を編集" : "投稿を編集"}
            </Text>
            <TextInput
              style={[styles.modalInput, styles.ownContentEditorInput]}
              value={editingOwnContentText}
              onChangeText={setEditingOwnContentText}
              placeholder="内容を入力してください"
              multiline
              scrollEnabled
              maxLength={5000}
              editable={!isSavingOwnContent}
              autoFocus
            />
            <Text style={styles.reportCharacterCount}>
              {editingOwnContentText.length}/5000
            </Text>
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={closeOwnContentEditor}
                disabled={isSavingOwnContent}
              >
                <Text style={styles.modalCancelText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.modalSubmitBtn,
                  (!editingOwnContentText.trim() || isSavingOwnContent) &&
                    styles.reportOptionDisabled,
                ]}
                onPress={handleSaveOwnContent}
                disabled={!editingOwnContentText.trim() || isSavingOwnContent}
              >
                {isSavingOwnContent ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.modalSubmitText}>保存する</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={isNotifModalVisible}
        transparent={true}
        animationType="slide"
      >
        <SafeAreaView style={styles.dashboardContainer}>
          <View style={styles.dashboardHeader}>
            <Text style={[styles.dashboardTitle, { color: COLORS.textMain }]}>
              🔔 通知センター
            </Text>
            <TouchableOpacity onPress={() => setIsNotifModalVisible(false)}>
              <Text style={{ fontSize: 24, color: COLORS.textMain }}>✕</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={styles.dashboardContent}>
            {notifications.length === 0 ? (
              <Text style={styles.emptyText}>
                現在、新しい通知はありません。
              </Text>
            ) : (
              notifications.map((n) => (
                <View key={n.id} style={styles.notifWrapper}>
                  <TouchableOpacity
                    style={[styles.notifCard, n.isRead && styles.notifCardRead]}
                    activeOpacity={0.8}
                    onPress={() => {
                      handleManageNotification(n, "read");
                    }}
                  >
                    <View style={styles.notifHeader}>
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          flex: 1,
                        }}
                      >
                        {!n.isRead && <View style={styles.unreadMark} />}
                        <Text
                          style={[
                            styles.notifTitle,
                            n.isRead && { color: "#888" },
                          ]}
                          numberOfLines={1}
                        >
                          {n.title}
                        </Text>
                      </View>
                      <Text style={styles.notifTime}>{n.time}</Text>
                    </View>
                    <Text
                      style={[
                        styles.notifContent,
                        n.isRead && { color: "#aaa" },
                      ]}
                      numberOfLines={2}
                    >
                      {n.content}
                    </Text>

                    <View style={styles.notifActionRow}>
                      <TouchableOpacity
                        style={styles.notifJumpBtn}
                        disabled={imageBusy}
                        onPress={() => {
                          if (imageLock.current) return;
                          setIsNotifModalVisible(false);
                          const targetPost = posts.find(
                            (p) => p.id === n.postId,
                          );
                          if (targetPost) {
                            const targetChannel = visibleChannels.find(
                              (c) => c.name === targetPost.channel,
                            );
                            if (targetChannel) moveToChannel(targetChannel.id, () => {
                              handleManageNotification(n, "read");
                              setExpandedPostId(n.postId);
                            });
                          }
                        }}
                      >
                        <Text style={styles.notifJumpBtnText}>
                          👉 投稿を確認する
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.notifDismissBtn}
                    onPress={() => {
                      Alert.alert(
                        "通知の削除",
                        "この通知をリストから削除しますか？",
                        [
                          { text: "キャンセル", style: "cancel" },
                          {
                            text: "削除する",
                            style: "destructive",
                            onPress: () =>
                              handleManageNotification(n, "dismiss"),
                          },
                        ],
                      );
                    }}
                  >
                    <Text style={styles.notifDismissText}>削除</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal visible={Boolean(reactionState.details)} transparent={true} animationType="fade"
        onRequestClose={reactionState.closeDetails}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, styles.unreadMembersModal]}>
            <Text style={styles.modalTitle}>{reactionState.details?.emoji} スタンプを送った人</Text>
            {reactionState.details?.loading ? <ActivityIndicator color={COLORS.primary} /> :
              reactionState.details?.error ? (
                <>
                  <Text style={styles.unreadMembersEmpty}>{reactionState.details.error}</Text>
                  <TouchableOpacity style={styles.modalCancelBtn} onPress={() => reactionState.openDetails(reactionState.details.postId, reactionState.details.emoji)}>
                    <Text style={styles.modalCancelText}>再試行</Text>
                  </TouchableOpacity>
                </>
              ) : (() => {
                const senders = workspaceReactionSenders(reactionState.details?.reactors,
                  reactionState.details?.emoji, userProfiles);
                const unknownCount = Math.max(0, (reactionState.details?.count || 0) - senders.length);
                return (
                  <ScrollView style={styles.unreadMembersList}>
                    {senders.map((sender) => (
                      <View key={sender.uid} style={styles.unreadMemberRow}>
                        <Text style={styles.unreadMemberName}>{sender.name}</Text>
                      </View>
                    ))}
                    {unknownCount > 0 && <Text style={styles.unreadMembersEmpty}>送信者情報がないスタンプが{unknownCount}件あります。</Text>}
                    {senders.length === 0 && unknownCount === 0 && <Text style={styles.unreadMembersEmpty}>このスタンプの送信者はいません。</Text>}
                  </ScrollView>
                );
              })()}
            <TouchableOpacity style={[styles.modalSubmitBtn, styles.unreadMembersCloseButton]} onPress={reactionState.closeDetails}>
              <Text style={styles.modalSubmitText}>閉じる</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={selectedUnreadPost !== null}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setSelectedUnreadPost(null)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, styles.unreadMembersModal]}>
            <Text style={styles.modalTitle}>未読者</Text>
            {(() => {
              const currentPost =
                posts.find((post) => post.id === selectedUnreadPost?.id) ||
                selectedUnreadPost;
              const unreadProfiles = currentPost
                ? getUnreadPostProfiles(currentPost)
                : [];
              const readTargetProfiles = currentPost
                ? getPostReadTargetProfiles(currentPost)
                : [];

              return (
                <>
                  <Text style={styles.unreadMembersSummary}>
                    既読対象 {readTargetProfiles.length}人のうち、未読は
                    {unreadProfiles.length}人です。
                  </Text>
                  <ScrollView style={styles.unreadMembersList}>
                    {unreadProfiles.length === 0 ? (
                      <Text style={styles.unreadMembersEmpty}>
                        全員が確認済みです。
                      </Text>
                    ) : (
                      unreadProfiles.map((profile) => (
                        <View key={profile.uid} style={styles.unreadMemberRow}>
                          <Text style={styles.unreadMemberName}>
                            {profile.name || "名称未設定"}
                          </Text>
                          <Text style={styles.unreadMemberRole}>
                            {profile.role === "owner"
                              ? "監督"
                              : profile.role === "admin"
                                ? "管理者"
                                : profile.role === "staff"
                                  ? "スタッフ"
                                  : profile.role === "captain"
                                    ? "キャプテン"
                                    : "部員"}
                          </Text>
                        </View>
                      ))
                    )}
                  </ScrollView>
                </>
              );
            })()}
            <TouchableOpacity
              style={[styles.modalSubmitBtn, styles.unreadMembersCloseButton]}
              onPress={() => setSelectedUnreadPost(null)}
            >
              <Text style={styles.modalSubmitText}>閉じる</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={isAddChannelModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => { if (!isSavingChannel) resetChannelForm(); }}
      >
        <View style={styles.modalOverlay}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={{ width: "90%", maxHeight: "85%" }}
          >
            <View
              style={[
                styles.modalContent,
                { width: "100%", maxHeight: "100%", padding: 0 },
              ]}
            >
              <View
                style={{
                  padding: 20,
                  borderBottomWidth: 1,
                  borderBottomColor: "#eee",
                }}
              >
                <Text style={[styles.modalTitle, { marginBottom: 0 }]}>
                  {editingChannel
                    ? `「${channelDisplayName(editingChannel)}」の設定`
                    : "新しいタブを作成"}
                </Text>
                <GuideHelpLink topic="notifications" style={{ marginTop: 8 }} />
              </View>

              <ScrollView
                pointerEvents={isSavingChannel ? 'none' : 'auto'}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ padding: 20 }}
              >
                <Text style={styles.inputLabel}>
                  掲示板名{" "}
                  <Text style={{ color: COLORS.danger, fontSize: 12 }}>*</Text>
                </Text>
                <TextInput
                  style={styles.modalInput}
                  placeholder="例: 1年生専用"
                  value={newChannelName}
                  onChangeText={setNewChannelName}
                  editable={isStaffOrAbove && !isSavingChannel && !membershipBatchPending}
                  accessibilityLabel="掲示板名"
                  maxLength={100}
                />

                <View style={styles.switchContainer}>
                  <View style={{ flex: 1, paddingRight: 15 }}>
                    <Text style={styles.switchLabel}>
                      部員は閲覧のみ (投稿不可)
                    </Text>
                    <Text style={styles.switchSubLabel}>
                      オンにすると、管理者の発信専用になります。
                    </Text>
                  </View>
                  <Switch
                    value={newChannelIsReadOnly}
                    onValueChange={setNewChannelIsReadOnly}
                    trackColor={{ false: "#d9d9d9", true: "#81b0ff" }}
                    thumbColor={
                      newChannelIsReadOnly ? COLORS.primary : "#f4f3f4"
                    }
                  />
                </View>

                <Text style={styles.inputLabel}>共有範囲（複数選択可）</Text>
                <View style={styles.memberSelectorWrapper}>
                  {ROLE_GROUP_OPTIONS.map((option) => {
                    const isSelected = option.id === "students"
                      ? selectedMemberAudience !== "none" : selectedRoleGroups.includes(option.id);
                    return (
                      <TouchableOpacity
                        key={option.id}
                        style={[
                          styles.memberOption,
                          isSelected && styles.memberOptionSelected,
                        ]}
                        onPress={() => option.id === "students"
                          ? setSelectedMemberAudience(selectedMemberAudience === "none" ? "all" : "none")
                          : toggleRoleGroupSelection(option.id)}
                      >
                        <View style={styles.roleOptionTextContainer}>
                          <Text
                            style={[
                              styles.memberOptionText,
                              isSelected && styles.memberOptionTextSelected,
                            ]}
                          >
                            {option.label}
                          </Text>
                          <Text style={styles.roleOptionDescription}>
                            {option.description}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.roleOptionStatus,
                            isSelected && styles.roleOptionStatusSelected,
                          ]}
                        >
                          {isSelected ? "ON ✓" : "OFF"}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {selectedMemberAudience !== "none" && (
                  <>
                    <Text style={styles.inputLabel}>部員の公開範囲</Text>
                    <View style={styles.memberSelectorWrapper}>
                      {[
                        { id: "all", label: "部員全体", description: "学年・グループ未設定の部員も含む全員" },
                        { id: "grades", label: "学年・グループごと", description: "選択した学年・グループの部員・キャプテン" },
                      ].map((option) => {
                        const isSelected = selectedMemberAudience === option.id;
                        return (
                          <TouchableOpacity key={option.id}
                            accessibilityRole="radio" accessibilityState={{ checked: isSelected }}
                            style={[styles.memberOption, isSelected && styles.memberOptionSelected]}
                            onPress={() => setSelectedMemberAudience(option.id)}>
                            <View style={styles.roleOptionTextContainer}>
                              <Text style={[styles.memberOptionText, isSelected && styles.memberOptionTextSelected]}>{option.label}</Text>
                              <Text style={styles.roleOptionDescription}>{option.description}</Text>
                            </View>
                            <Text style={[styles.roleOptionStatus, isSelected && styles.roleOptionStatusSelected]}>{isSelected ? "選択中 ✓" : "選択"}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </>
                )}
                {selectedMemberAudience === "grades" && (
                  <View style={styles.memberSelectorWrapper}>
                    {[...new Set([...grades, ...selectedGrades])].map((grade) => {
                      const isSelected = selectedGrades.includes(grade);
                      return (
                        <TouchableOpacity key={`grade:${grade}`}
                          style={[styles.memberOption, isSelected && styles.memberOptionSelected]}
                          onPress={() => toggleGradeSelection(grade)}>
                          <View style={styles.roleOptionTextContainer}>
                            <Text style={[styles.memberOptionText, isSelected && styles.memberOptionTextSelected]}>{grade}</Text>
                            <Text style={styles.roleOptionDescription}>{grades.includes(grade) ? "この学年・グループの部員・キャプテン" : "学年・グループ管理から削除済み"}</Text>
                          </View>
                          <Text style={[styles.roleOptionStatus, isSelected && styles.roleOptionStatusSelected]}>{isSelected ? "ON ✓" : "OFF"}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
                <Text style={styles.guardianDefaultNote}>
                  ※保護者は新規作成時、デフォルトでOFFです。「部員全体」は学年・グループ未設定者も対象です。「学年・グループごと」は選択した学年・グループのいずれかに所属する部員が対象です。
                </Text>
                {grades.length === 0 && selectedMemberAudience === "grades" && (
                  <Text style={styles.guardianDefaultNote}>学年・グループ管理で学年・グループを登録してください。学年・グループを使わない場合は「部員全体」を選択できます。</Text>
                )}
                {editingChannel && editingChannel.shareScope !== "grades" && (
                  <Text style={styles.guardianDefaultNote}>
                    保存すると、従来のキャプテン・一般部員の指定を選択した部員の公開範囲へ切り替えます。保存するまでは現在の公開範囲を維持します。
                  </Text>
                )}
                <Text style={styles.inputLabel}>新規投稿の通知</Text>
                <Text style={styles.switchSubLabel}>
                  投稿者本人を除く公開対象の部員・キャプテン・保護者へ通知します。管理者・スタッフには、下で選択した公開対象者だけへ通知します。プッシュ通知のON/OFFは各自の通知設定で変更できます。
                </Text>
                <Text style={styles.inputLabel}>管理者・スタッフの通知先（複数選択可）</Text>
                {!selectedRoleGroups.includes("staff") && (
                  <Text style={styles.guardianDefaultNote}>共有範囲でスタッフをONにすると、選択したスタッフへ通知します。</Text>
                )}
                <View style={styles.memberSelectorWrapper}>
                  {notificationRecipientProfiles.map((profile) => {
                    const isSelected = selectedNotificationRecipientUids.includes(profile.uid);
                    return (
                      <TouchableOpacity key={profile.uid}
                        style={[styles.memberOption, isSelected && styles.memberOptionSelected]}
                        disabled={!selectedRoleGroups.includes("staff")}
                        onPress={() => toggleNotificationRecipient(profile.uid)}>
                        <View style={styles.roleOptionTextContainer}>
                          <Text style={[styles.memberOptionText, isSelected && styles.memberOptionTextSelected]}>{profile.name || "名称未設定"}</Text>
                          <Text style={styles.roleOptionDescription}>{profile.role === "owner" ? "監督" : profile.role === "admin" ? "管理者" : "スタッフ"}</Text>
                        </View>
                        <Text style={[styles.roleOptionStatus, isSelected && styles.roleOptionStatusSelected]}>{isSelected ? "ON ✓" : "OFF"}</Text>
                      </TouchableOpacity>
                    );
                  })}
                  {notificationRecipientProfiles.length === 0 && <Text style={styles.guardianDefaultNote}>通知先に指定できる管理者・スタッフがいません。</Text>}
                </View>
                {editingChannel &&
                  editingChannel.id !== "ch_1" &&
                  editingChannel.id !== "ch_diary" && (
                    <TouchableOpacity
                      style={styles.deleteChannelButton}
                      onPress={() => {
                        resetChannelForm();
                        handleDeleteChannel(editingChannel);
                      }}
                    >
                      <Text style={styles.deleteChannelButtonText}>
                        このチャンネルを削除
                      </Text>
                    </TouchableOpacity>
                  )}
              </ScrollView>

              <View
                style={[
                  styles.modalButtons,
                  { padding: 15, borderTopWidth: 1, borderTopColor: "#eee" },
                ]}
              >
                <TouchableOpacity
                  style={styles.modalCancelBtn}
                  disabled={isSavingChannel}
                  onPress={resetChannelForm}
                >
                  <Text style={styles.modalCancelText}>キャンセル</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.modalSubmitBtn}
                  disabled={isSavingChannel || !isStaffOrAbove || membershipBatchPending}
                  onPress={handleSaveChannel}
                >
                  <Text style={styles.modalSubmitText}>
                    {isSavingChannel ? "保存中…" : editingChannel ? "保存する" : "作成する"}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      <Modal
        visible={isReportModalVisible}
        transparent={true}
        animationType="fade"
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={[styles.modalContent, { maxHeight: "90%" }]}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={[styles.modalTitle, { textAlign: "center" }]}>
                運営へ通報する
              </Text>
              <Text style={styles.reportHelpText}>
                通報内容と通報時点の対象データは、調査と安全対応のため通常データから分離して保全されます。
              </Text>

              <Text style={styles.reportSectionLabel}>通報対象</Text>
              <View style={styles.reportSubjectRow}>
                <TouchableOpacity
                  style={[
                    styles.reportSubjectBtn,
                    reportSubject === "content" && styles.reportOptionSelected,
                  ]}
                  onPress={() => setReportSubject("content")}
                  disabled={isSubmittingReport}
                >
                  <Text style={styles.reportSubjectText}>投稿内容</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.reportSubjectBtn,
                    reportSubject === "user" && styles.reportOptionSelected,
                    (!reportingTarget?.targetUserUid ||
                      reportingTarget?.targetUserUid === currentUserUid) &&
                      styles.reportOptionDisabled,
                  ]}
                  onPress={() => setReportSubject("user")}
                  disabled={
                    isSubmittingReport ||
                    !reportingTarget?.targetUserUid ||
                    reportingTarget?.targetUserUid === currentUserUid
                  }
                >
                  <Text style={styles.reportSubjectText}>投稿したユーザー</Text>
                </TouchableOpacity>
              </View>
              {(!reportingTarget?.targetUserUid ||
                reportingTarget?.targetUserUid === currentUserUid) && (
                <Text style={styles.reportHintText}>
                  ユーザー通報を利用できないため、必要な場合は投稿内容を通報してください。
                </Text>
              )}
              {canBlockUser(reportingTarget?.targetUserUid) && (
                <TouchableOpacity
                  style={[
                    styles.reasonBtn,
                    { borderColor: COLORS.danger, marginTop: 10 },
                  ]}
                  onPress={() =>
                    handleBlockUser(
                      reportingTarget.targetUserUid,
                      "この投稿のユーザー",
                    )
                  }
                  disabled={isSubmittingReport}
                >
                  <Text
                    style={[styles.reasonBtnText, { color: COLORS.danger }]}
                  >
                    🚫 このユーザーをブロック
                  </Text>
                </TouchableOpacity>
              )}

              <Text style={styles.reportSectionLabel}>理由</Text>
              {REPORT_REASONS.map((reason) => (
                <TouchableOpacity
                  key={reason.value}
                  style={[
                    styles.reasonBtn,
                    reportReason === reason.value && styles.reportOptionSelected,
                  ]}
                  onPress={() => setReportReason(reason.value)}
                  disabled={isSubmittingReport}
                >
                  <Text style={styles.reasonBtnText}>{reason.label}</Text>
                </TouchableOpacity>
              ))}

              <Text style={styles.reportSectionLabel}>補足（任意）</Text>
              <TextInput
                style={styles.reportDetailsInput}
                value={reportDetails}
                onChangeText={setReportDetails}
                placeholder="状況や運営に伝えたいことを入力してください"
                multiline
                maxLength={1000}
                editable={!isSubmittingReport}
              />
              <Text style={styles.reportCharacterCount}>
                {reportDetails.length}/1000
              </Text>

              <TouchableOpacity
                style={[
                  styles.reportSubmitBtn,
                  (!reportReason || isSubmittingReport) &&
                    styles.reportOptionDisabled,
                ]}
                onPress={submitReport}
                disabled={!reportReason || isSubmittingReport}
              >
                {isSubmittingReport ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.reportSubmitText}>通報を送信</Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={{ marginTop: 10, alignItems: "center", padding: 10 }}
                onPress={closeReportModal}
                disabled={isSubmittingReport}
              >
                <Text
                  style={{ color: "#888", fontWeight: "bold", fontSize: 15 }}
                >
                  キャンセル
                </Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  globalLoadingOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(255,255,255,0.7)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 9999,
  },
  globalLoadingText: {
    marginTop: 10,
    color: COLORS.primary,
    fontWeight: "bold",
    fontSize: 16,
  },

  header: {
    height: 60,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 15,
  },
  headerOffline: { backgroundColor: "#7f8c8d" },
  headerTitle: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "bold",
    flex: 1,
    textAlign: "left",
  },
  headerRight: { flexDirection: "row", alignItems: "center" },
  headerIconBtn: { position: "relative", marginRight: 15, padding: 5 },
  headerIcon: { fontSize: 20 },
  badge: {
    position: "absolute",
    top: -5,
    right: -5,
    backgroundColor: COLORS.danger,
    borderRadius: 10,
    minWidth: 18,
    height: 18,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 4,
  },
  badgeText: { color: "#fff", fontSize: 10, fontWeight: "bold" },

  menuRow: {
    backgroundColor: COLORS.card,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingVertical: 15,
  },
  menuScroll: { paddingHorizontal: 15 },
  menuItem: { alignItems: "center", marginRight: 25, width: 70 },
  menuIconContainer: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: "#f0f4f8",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 6,
    position: "relative",
  },
  menuIconText: { fontSize: 24 },
  menuItemDisabled: { opacity: 0.55 },
  menuLockOverlay: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#64748b",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  menuLockIcon: { fontSize: 13 },
  menuLabel: {
    fontSize: 11,
    color: COLORS.textSub,
    fontWeight: "bold",
    textAlign: "center",
  },
  menuMaintenanceLabel: {
    fontSize: 10,
    color: COLORS.textSub,
    fontWeight: "bold",
    marginTop: 1,
  },
  menuBadge: {
    position: "absolute",
    top: -2,
    right: -5,
    backgroundColor: COLORS.danger,
    borderRadius: 10,
    minWidth: 18,
    height: 18,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 4,
    zIndex: 10,
  },
  menuBadgeText: { color: "#fff", fontSize: 10, fontWeight: "bold" },

  offlineBanner: {
    backgroundColor: COLORS.secondary,
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  offlineBannerText: { color: "#fff", fontSize: 12, fontWeight: "bold" },

  searchContainer: {
    padding: 15,
    backgroundColor: COLORS.card,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  searchInput: {
    height: 40,
    backgroundColor: "#f0f0f0",
    borderRadius: 20,
    paddingHorizontal: 15,
    fontSize: 14,
  },

  channelSection: {
    backgroundColor: COLORS.card,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  channelScroll: { paddingHorizontal: 15 },
  channelHelpRow: { flexDirection: "row", alignItems: "center" },
  channelTab: {
    backgroundColor: "#f0f0f0",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
    marginRight: 10,
    borderWidth: 1,
    borderColor: "transparent",
  },
  channelTabText: { color: COLORS.textSub, fontWeight: "bold", fontSize: 14 },
  activeTab: { backgroundColor: "#e6f2ff", borderColor: COLORS.primary },
  activeTabText: { color: COLORS.primary },
  addChannelButton: {
    backgroundColor: "#e2f0d9",
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 20,
    marginRight: 30,
    borderWidth: 1,
    borderColor: COLORS.success,
    borderStyle: "dashed",
  },
  addChannelButtonText: {
    color: COLORS.success,
    fontWeight: "bold",
    fontSize: 14,
  },

  pinnedContainer: {
    backgroundColor: "#fffdf5",
    borderBottomWidth: 2,
    borderBottomColor: "#f3c623",
    padding: 10,
    paddingBottom: 0,
  },
  pinnedHeaderTitleRow: { marginBottom: 8, paddingHorizontal: 5 },
  pinnedHeaderTitleText: { color: "#d4a000", fontSize: 13, fontWeight: "bold" },
  pinnedScrollArea: { maxHeight: 180 },

  feedSection: { flex: 1, padding: 15 },
  emptyText: {
    textAlign: "center",
    color: "#888",
    marginTop: 20,
    fontSize: 15,
  },
  postCard: {
    backgroundColor: COLORS.card,
    padding: 15,
    borderRadius: 12,
    marginBottom: 15,
    elevation: 2,
    zIndex: 1,
    position: "relative",
  },
  postHeader: { flexDirection: "row", alignItems: "center", marginBottom: 10 },
  userIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primary,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 10,
  },
  userIconText: { color: "#fff", fontWeight: "bold", fontSize: 16 },
  postUser: {
    fontSize: 15,
    fontWeight: "bold",
    color: COLORS.textMain,
    flex: 1,
  },
  postTime: { fontSize: 12, color: "#888" },
  postContent: {
    fontSize: 15,
    color: COLORS.textMain,
    lineHeight: 22,
    marginBottom: 5,
  },
  mentionText: { color: COLORS.primary, fontWeight: "bold" },
  newPostBadge: {
    color: "#fff",
    backgroundColor: COLORS.danger,
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    marginRight: 8,
    fontSize: 10,
    fontWeight: "900",
    overflow: "hidden",
  },

  compactFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "#f5f5f5",
  },
  compactFooterText: { fontSize: 12, color: "#888", fontWeight: "bold" },
  compactReactions: { flexDirection: "row" },
  compactReactionText: {
    fontSize: 11,
    color: "#555",
    backgroundColor: "#f0f0f0",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    marginLeft: 5,
  },

  actionBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "#f0f0f0",
    paddingTop: 10,
    marginTop: 10,
    zIndex: 2,
  },
  actionLeft: { flex: 1 },
  replyCountText: { color: "#555", fontSize: 13, fontWeight: "bold" },
  actionRight: { flexDirection: "row", alignItems: "center" },
  readCountButton: { marginRight: 10, paddingVertical: 6 },
  readCountText: { fontSize: 12, color: "#888" },
  readCountTextClickable: { color: COLORS.primary, fontWeight: "bold" },
  reactionsContainer: {
    flexDirection: "row",
    position: "relative",
    alignItems: "center",
  },
  reactionBadge: {
    backgroundColor: "#f0f0f0",
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 12,
    marginLeft: 5,
  },
  reactionText: { fontSize: 12, color: "#555", fontWeight: "bold" },
  addReactionBadge: {
    backgroundColor: "#f0f0f0",
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    marginLeft: 5,
  },
  addReactionText: { fontSize: 14, color: "#888", fontWeight: "bold" },
  reactionPicker: {
    position: "absolute",
    bottom: 35,
    right: 0,
    flexDirection: "row",
    backgroundColor: COLORS.card,
    borderRadius: 20,
    padding: 8,
    elevation: 5,
    zIndex: 10,
  },
  reactionPickerEmoji: { fontSize: 22, marginHorizontal: 6 },

  longPressMenu: {
    position: "absolute",
    top: 40,
    right: 15,
    backgroundColor: COLORS.card,
    borderRadius: 8,
    padding: 5,
    elevation: 6,
    zIndex: 20,
  },
  longPressMenuItem: {
    paddingVertical: 10,
    paddingHorizontal: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#f0f0f0",
  },
  longPressMenuText: {
    fontSize: 14,
    fontWeight: "bold",
    color: COLORS.primary,
  },

  threadContainer: {
    marginTop: 15,
    paddingTop: 15,
    borderTopWidth: 1,
    borderTopColor: "#eee",
  },
  replyCard: {
    backgroundColor: "#f9f9f9",
    padding: 12,
    borderRadius: 8,
    marginBottom: 10,
  },
  replyUser: {
    fontSize: 14,
    fontWeight: "bold",
    color: COLORS.textMain,
    flex: 1,
  },
  replyContent: { fontSize: 14, color: "#444", marginTop: 4 },
  replyInputContainer: {
    flexDirection: "row",
    alignItems: "flex-end",
    marginBottom: 15,
  },
  replyInput: {
    flex: 1,
    backgroundColor: "#f0f0f0",
    borderRadius: 18,
    paddingHorizontal: 15,
    paddingTop: 10,
    paddingBottom: 10,
    minHeight: 40,
    maxHeight: 100,
    fontSize: 14,
  },
  sendButton: {
    marginLeft: 10,
    backgroundColor: COLORS.primary,
    borderRadius: 18,
    paddingVertical: 10,
    paddingHorizontal: 15,
    justifyContent: "center",
  },
  sendButtonText: { color: "#fff", fontWeight: "bold", fontSize: 14 },

  createPostContainer: {
    backgroundColor: COLORS.card,
    padding: 15,
    borderTopWidth: 1,
    borderTopColor: "#ddd",
  },
  readOnlyContainer: {
    paddingVertical: 20,
    alignItems: "center",
    backgroundColor: "#f9f9f9",
    borderRadius: 8,
  },
  readOnlyText: { color: "#888", fontSize: 14, fontWeight: "bold" },
  replyingToPreview: {
    flexDirection: "row",
    backgroundColor: "#f0f0f0",
    padding: 10,
    borderRadius: 8,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.primary,
    marginBottom: 10,
    alignItems: "center",
  },
  replyingToUser: {
    fontSize: 12,
    fontWeight: "bold",
    color: COLORS.primary,
    marginBottom: 2,
  },
  replyingToContent: { fontSize: 13, color: "#555" },
  cancelReplyBtn: { padding: 5, marginLeft: 10 },
  cancelReplyBtnText: { fontSize: 16, color: "#888", fontWeight: "bold" },
  inputRow: { flexDirection: "row", alignItems: "center" },
  createPostInput: {
    flex: 1,
    backgroundColor: "#f9f9f9",
    borderRadius: 8,
    paddingHorizontal: 15,
    paddingTop: 10,
    paddingBottom: 10,
    minHeight: 40,
    maxHeight: 100,
    fontSize: 14,
    borderWidth: 1,
    borderColor: "#eee",
  },
  createPostButton: {
    marginLeft: 10,
    backgroundColor: COLORS.primary,
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 15,
    justifyContent: "center",
  },
  createPostButtonDisabled: { backgroundColor: "#b3d9ff" },
  createPostButtonText: { color: "#fff", fontWeight: "bold", fontSize: 14 },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContent: {
    width: "85%",
    backgroundColor: COLORS.card,
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginBottom: 15,
    color: COLORS.textMain,
  },
  modalInput: {
    backgroundColor: "#f0f0f0",
    padding: 12,
    borderRadius: 8,
    fontSize: 16,
    marginBottom: 15,
    borderWidth: 1,
    borderColor: "#ddd",
  },
  ownContentEditor: { height: 360, maxHeight: "95%" },
  ownContentEditorInput: { flex: 1, marginBottom: 0, textAlignVertical: "top" },
  modalButtons: { flexDirection: "row", justifyContent: "flex-end" },
  modalCancelBtn: {
    paddingVertical: 10,
    paddingHorizontal: 15,
    marginRight: 10,
  },
  modalCancelText: { color: "#888", fontWeight: "bold", fontSize: 15 },
  modalSubmitBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 8,
  },
  modalSubmitText: { color: "#fff", fontWeight: "bold", fontSize: 15 },
  unreadMembersModal: { maxHeight: "70%" },
  unreadMembersSummary: {
    color: COLORS.textSub,
    fontSize: 13,
    marginBottom: 12,
  },
  unreadMembersList: { maxHeight: 320 },
  unreadMembersEmpty: {
    color: COLORS.success,
    fontWeight: "bold",
    textAlign: "center",
    paddingVertical: 24,
  },
  unreadMemberRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  unreadMemberName: {
    flex: 1,
    color: COLORS.textMain,
    fontSize: 15,
    fontWeight: "bold",
  },
  unreadMemberRole: {
    color: COLORS.textSub,
    fontSize: 12,
    backgroundColor: "#f0f0f0",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  unreadMembersCloseButton: { alignSelf: "flex-end", marginTop: 16 },

  dashboardContainer: { flex: 1, backgroundColor: "#f9f9f9" },
  dashboardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingTop: Platform.OS === "ios" ? 60 : 30,
    paddingBottom: 20,
    paddingHorizontal: 20,
    backgroundColor: COLORS.card,
    borderBottomWidth: 1,
    borderBottomColor: "#ddd",
  },
  dashboardTitle: { fontSize: 20, fontWeight: "bold", color: COLORS.danger },
  dashboardContent: { padding: 15 },
  dashboardCard: {
    backgroundColor: COLORS.card,
    padding: 15,
    borderRadius: 10,
    marginBottom: 15,
    borderWidth: 1,
    borderColor: "#ffcccc",
  },
  dashBtn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 5 },

  notifWrapper: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  notifCard: {
    flex: 1,
    backgroundColor: COLORS.card,
    padding: 15,
    borderRadius: 10,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.primary,
    elevation: 1,
  },
  notifCardRead: {
    borderLeftColor: "#ccc",
    backgroundColor: "#fafafa",
    opacity: 0.8,
  },
  unreadMark: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.danger,
    marginRight: 8,
  },
  notifHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 5,
  },
  notifTitle: {
    fontSize: 14,
    fontWeight: "bold",
    color: COLORS.textMain,
    flex: 1,
  },
  notifTime: { fontSize: 12, color: COLORS.textSub, marginLeft: 10 },
  notifContent: { fontSize: 13, color: COLORS.textSub, marginBottom: 10 },
  notifActionRow: {
    flexDirection: "row",
    justifyContent: "flex-start",
    marginTop: 5,
  },
  notifJumpBtn: {
    backgroundColor: "#e6f2ff",
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
  },
  notifJumpBtnText: { color: COLORS.primary, fontSize: 12, fontWeight: "bold" },
  notifDismissBtn: {
    paddingHorizontal: 15,
    paddingVertical: 20,
    justifyContent: "center",
  },
  notifDismissText: { color: "#ccc", fontSize: 16, fontWeight: "bold" },

  typeContainer: { flexDirection: "row", marginBottom: 15 },
  typeBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#ddd",
    marginRight: 10,
  },
  typeBtnActive: { backgroundColor: "#e6f2ff", borderColor: COLORS.primary },
  typeBtnText: { fontSize: 13, color: "#555", fontWeight: "bold" },
  typeBtnTextActive: { color: COLORS.primary },

  switchContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 20,
    backgroundColor: "#f9f9f9",
    padding: 15,
    borderRadius: 8,
  },
  switchLabel: { fontSize: 15, fontWeight: "bold", color: COLORS.textMain },
  switchSubLabel: { fontSize: 12, color: "#888", marginTop: 4 },
  inputLabel: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#555",
    marginBottom: 8,
  },
  fixedChannelNameNote: {
    color: COLORS.textSub,
    fontSize: 12,
    marginTop: -8,
    marginBottom: 15,
  },
  deleteChannelButton: {
    marginTop: 24,
    minHeight: 46,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.danger,
    borderRadius: 8,
  },
  deleteChannelButtonText: { color: COLORS.danger, fontWeight: "bold" },

  memberSelectorWrapper: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    overflow: "hidden",
    marginBottom: 15,
    backgroundColor: "#fff",
  },
  memberSelector: { maxHeight: 200 },
  memberOption: {
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  memberOptionSelected: { backgroundColor: "#e6f2ff" },
  memberOptionText: { fontSize: 15, color: "#333" },
  memberOptionTextSelected: { color: COLORS.primary, fontWeight: "bold" },
  checkIcon: { color: COLORS.primary, fontSize: 16, fontWeight: "bold" },
  roleOptionTextContainer: { flex: 1, paddingRight: 12 },
  roleOptionDescription: { color: COLORS.textSub, fontSize: 12, marginTop: 3 },
  roleOptionStatus: { color: COLORS.textSub, fontSize: 12, fontWeight: "bold" },
  roleOptionStatusSelected: { color: COLORS.primary },
  guardianDefaultNote: {
    color: COLORS.textSub,
    fontSize: 12,
    marginTop: -7,
    marginBottom: 18,
  },

  reasonBtn: {
    backgroundColor: "#f9f9f9",
    paddingVertical: 15,
    paddingHorizontal: 20,
    borderRadius: 8,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#ddd",
    alignItems: "center",
  },
  reasonBtnText: {
    fontSize: 16,
    color: COLORS.danger,
    fontWeight: "bold",
  },
  reportHelpText: {
    color: COLORS.textSub,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 18,
  },
  reportSectionLabel: {
    color: COLORS.textMain,
    fontSize: 14,
    fontWeight: "bold",
    marginBottom: 8,
    marginTop: 4,
  },
  reportSubjectRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8,
  },
  reportSubjectBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    backgroundColor: "#f9f9f9",
  },
  reportSubjectText: {
    color: COLORS.textMain,
    fontSize: 13,
    fontWeight: "bold",
    textAlign: "center",
  },
  reportOptionSelected: {
    borderColor: COLORS.danger,
    backgroundColor: "#fff1f0",
  },
  reportOptionDisabled: { opacity: 0.45 },
  reportHintText: {
    color: COLORS.textSub,
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 12,
  },
  reportDetailsInput: {
    minHeight: 100,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 12,
    textAlignVertical: "top",
    backgroundColor: "#fff",
    color: COLORS.textMain,
  },
  reportCharacterCount: {
    color: COLORS.textSub,
    fontSize: 11,
    textAlign: "right",
    marginTop: 4,
    marginBottom: 12,
  },
  reportSubmitBtn: {
    minHeight: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.danger,
  },
  reportSubmitText: { color: "#fff", fontSize: 15, fontWeight: "bold" },
});

export default WorkspaceHomeScreen;
