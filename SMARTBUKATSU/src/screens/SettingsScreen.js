import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useFocusEffect } from "@react-navigation/native";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Switch,
  Modal,
  Clipboard,
  ActivityIndicator,
  Linking,
  Share,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as Application from "expo-application";
import * as ExpoClipboard from "expo-clipboard";
import { useAds } from "../ads/AdManager";
import { formatAdDiagnostics } from "../ads/adDiagnostics";
import {
  firestoreDiagnosticsEnabled,
  getFirestoreDiagnosticsText,
} from "../services/firestoreSubscription";
import { useAuth } from "../AuthContext";
import AccountReauthenticationFields from "../components/AccountReauthenticationFields";
import LoginMethods from "../components/LoginMethods";
import { PASSWORD, hasAuthMethod, reauthenticateAccount, reauthenticationMethods, socialAuthErrorMessage } from "../services/socialAuth";
import MembershipManagementModal, { AlumniArchiveModal } from "../components/MembershipManagementModal";
import GradeOrderList from "../components/GradeOrderList";
import { reorderTeamGrades } from "../services/gradeOrderService";
import { setTacticalPlayerConversations } from "../services/tacticalConversationService";
import MedicalSafetyNotice from "../components/MedicalSafetyNotice";
import { auth, db } from "../firebase";
import { memberGrades } from "../../functions/workspaceAudience";
import {
  MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START,
  isAbsenceDeadlineHours,
} from "../../functions/absenceDeadline";
import { createMemberProfiles, mergeMemberIdentity } from "../utils/memberProfiles";
import { doc, getDoc, updateDoc } from "firebase/firestore";

import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from "firebase/auth";

import {
  getTeamInviteCode,
  getUserTeams,
  getTeamMembersFromServer,
  SHARP_RISE_INVITE_CODE,
  subscribeTeamData,
  addTeamArrayItem,
  removeTeamArrayItem,
  updateMemberProfile,
  updateMemberRoleConfig,
  setGuardianChildren,
  createManualAbsenceChildId,
  subscribeManualAbsenceChildren,
  removeTeamMember,
  setUserBlocked,
  submitSupportRequest,
  deleteTeam,
  transferTeamOwnership,
  moderateWorkspaceContent,
  updateDailyReportCommentSettings,
  updateCalendarWeekStartSettings,
} from "../services/firestoreService";
import InterstitialSettingsPanel from "../components/InterstitialSettingsPanel";
import { INTERSTITIAL_ADS_ENABLED } from "../ads/adSettings";
import { MEDICAL_SCALE_MAX } from "../utils/medicalScale";
import { CUSTOM_SPORT_OPTIONS, SPORT_CATEGORIES, getCategoryLabel, getSportsForCategory } from "../constants/sportsCategories";
import { SMARTBUKATSU_GUIDE_URL } from "../constants/helpLinks";
import { openGuideUrl } from "../utils/openGuide";
import { invitationMessage, normalizeInviteCode } from "../utils/teamInvitation";
import { openAppReviewStore } from "../services/appReviewService";
import { createGuidanceRequestId } from "../services/operatorGuidanceService";
import GuideHelpLink from "../components/GuideHelpLink";
import {
  SMARTBUKATSU_PRIVACY_URL,
  SMARTBUKATSU_SUPPORT_URL,
  SMARTBUKATSU_TERMS_URL,
} from "../legal";


const ThresholdSelector = ({ label, value, min, max, onChange }) => (
  <View style={styles.thresholdRow}>
    <Text style={styles.thresholdLabel}>{label}</Text>
    <View style={styles.thresholdControl}>
      <TouchableOpacity
        style={styles.thresholdBtn}
        onPress={() => value > min && onChange(value - 1)}
      >
        <Text style={styles.thresholdBtnText}>-</Text>
      </TouchableOpacity>
      <Text style={styles.thresholdValue}>{value}</Text>
      <TouchableOpacity
        style={styles.thresholdBtn}
        onPress={() => value < max && onChange(value + 1)}
      >
        <Text style={styles.thresholdBtnText}>+</Text>
      </TouchableOpacity>
    </View>
  </View>
);

const SUPPORT_REQUEST_CATEGORIES = [
  { value: "bug_report", label: "バグ報告" },
  { value: "feature_request", label: "改善要望" },
  { value: "safety_consultation", label: "ハラスメント・規約違反相談" },
];

const SectionCard = ({ isExp, onToggle, title, children }) => (
  <View style={styles.card}>
    <TouchableOpacity
      style={[styles.cardHeader, isExp && styles.cardHeaderExpanded]}
      onPress={onToggle}
      activeOpacity={0.7}
    >
      <Text style={styles.cardTitle}>{title}</Text>
      <Text style={styles.chevron}>{isExp ? "▼" : "▶"}</Text>
    </TouchableOpacity>
    {isExp && <View style={styles.cardContent}>{children}</View>}
  </View>
);

const OptionSelector = ({ options, selected, onSelect }) => (
  <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 15 }}>
    {options.map((opt) => (
      <TouchableOpacity
        key={opt}
        style={[styles.optionBtn, selected === opt && styles.optionBtnActive]}
        onPress={() => onSelect(opt)}
      >
        <Text
          style={[
            styles.optionText,
            selected === opt && styles.optionTextActive,
          ]}
        >
          {opt}
        </Text>
      </TouchableOpacity>
    ))}
  </View>
);

const SettingsScreen = ({
  navigation,
  isAdmin,
  currentUser,
  currentUserUid: currentUserUidProp = "",
  setCurrentUser,
  clubMembers = [],
  setClubMembers,
  grades,
  setGrades,
  membershipBatchPending = false,
  positions,
  alertThresholds,
  setAlertThresholds,
  userProfiles = {},
  absenceDeadlineDaysBefore = 3,
  absenceDeadlineHoursBeforeStart = 0,
  absenceDeadlineReady = false,
  absenceDetailsVisible = true,
  setAbsenceDetailsVisible,
  dailyReportCommentsEnabled = false,
  dailyReportCommentSettingsReady = false,
  tacticalPlayerConversationsEnabled = false,
  tacticalPlayerSettingsReady = false,
  calendarWeekStartsOnMonday = false,
  calendarSettingsReady = false,
  videoLinkReady = false,
  videoLinkVisible = false,
  setUserProfiles,
  posts = [],
  setPosts,
}) => {
  const { activeTeamId, teamIds = [], blockedUserUids = [], signOut, user, currentMemberProfile, userName } = useAuth();
  const { diagnostics, privacyOptionsRequired, showPrivacyOptions } = useAds();
  const [isFirestoreDiagnosticsExpanded, setIsFirestoreDiagnosticsExpanded] = useState(false);
  const [firestoreDiagnosticsText, setFirestoreDiagnosticsText] = useState("");
  const [isAdDiagnosticsExpanded, setIsAdDiagnosticsExpanded] = useState(false);
  const [adDiagnosticsAccess, setAdDiagnosticsAccess] = useState(null);
  const adMembershipKey = JSON.stringify([user?.uid, teamIds]);
  const canViewAdDiagnostics = Boolean(
    user?.uid &&
    adDiagnosticsAccess?.key === adMembershipKey &&
    adDiagnosticsAccess?.allowed,
  );
  // Share the existing verified membership result; opening Settings adds no callable request.
  const canSendGuidance = canViewAdDiagnostics;

  useFocusEffect(useCallback(() => {
    let active = true;
    setAdDiagnosticsAccess(null);
    setIsAdDiagnosticsExpanded(false);
    if (!user?.uid || Platform.OS === "web") return;

    void getUserTeams(user.uid).then((teams) => {
      if (!active) return;
      setAdDiagnosticsAccess({
        key: adMembershipKey,
        allowed: teams.some((team) => team?.inviteCode === SHARP_RISE_INVITE_CODE),
      });
    }).catch(() => {
      if (active) setAdDiagnosticsAccess(null);
    });

    return () => { active = false; };
  }, [user?.uid, adMembershipKey]));

  // Reuse the verified membership result; do not add Firestore reads for diagnostics.
  const canViewFirestoreDiagnostics = firestoreDiagnosticsEnabled && canViewAdDiagnostics;
  const refreshFirestoreDiagnostics = () => {
    if (!canViewFirestoreDiagnostics) return "";
    const text = getFirestoreDiagnosticsText();
    setFirestoreDiagnosticsText(text);
    return text;
  };
  const copyFirestoreDiagnostics = async () => {
    if (!canViewFirestoreDiagnostics) return;
    const text = refreshFirestoreDiagnostics();
    try {
      const copied = await ExpoClipboard.setStringAsync(text);
      if (!copied) throw new Error("Clipboard unavailable");
      Alert.alert("コピー完了", "Firestore購読の計測結果をコピーしました。");
    } catch {
      Alert.alert("コピーできませんでした", "計測結果のテキストを長押ししてコピーしてください。");
    }
  };

  useFocusEffect(useCallback(() => {
    if (canViewFirestoreDiagnostics) {
      setFirestoreDiagnosticsText(getFirestoreDiagnosticsText());
    } else {
      setFirestoreDiagnosticsText("");
      setIsFirestoreDiagnosticsExpanded(false);
    }
  }, [canViewFirestoreDiagnostics]));

  const adDiagnosticsText = useMemo(() => formatAdDiagnostics(diagnostics, {
    platform: Platform.OS,
    version: Application.nativeApplicationVersion,
    build: Application.nativeBuildVersion,
  }), [diagnostics]);
  const copyAdDiagnostics = async () => {
    if (!canViewAdDiagnostics) return;
    try {
      const copied = await ExpoClipboard.setStringAsync(adDiagnosticsText);
      if (!copied) throw new Error("Clipboard unavailable");
      Alert.alert("コピー完了", "広告の診断情報をコピーしました。相談先に貼り付けて共有できます。");
    } catch {
      Alert.alert("コピーできませんでした", "診断情報のテキストを長押ししてコピーしてください。");
    }
  };
  const [inviteCode, setInviteCode] = useState("読み込み中...");
  const [inviteCodeTeamId, setInviteCodeTeamId] = useState(null);
  const [isSharingInvite, setIsSharingInvite] = useState(false);

  const currentUserUid =
    currentUserUidProp || user?.uid || auth.currentUser?.uid || "";
  const [isRefreshingMembers, setIsRefreshingMembers] = useState(false);
  const [memberRefreshMessage, setMemberRefreshMessage] = useState("");
  const memberRefreshPending = useRef(false);
  const memberRefreshVisit = useRef(null);
  const memberRefreshKey = JSON.stringify([activeTeamId, currentUserUid]);
  if (memberRefreshVisit.current?.key !== memberRefreshKey) memberRefreshVisit.current = { key: memberRefreshKey };
  useEffect(() => {
    const visit = memberRefreshVisit.current;
    setIsRefreshingMembers(false); setMemberRefreshMessage(""); memberRefreshPending.current = false;
    return () => { if (memberRefreshVisit.current === visit) memberRefreshVisit.current = null; };
  }, [memberRefreshKey]);
  const handleRefreshMembers = async () => {
    if (memberRefreshPending.current || !activeTeamId || !currentUserUid || !setClubMembers || !setUserProfiles) return;
    const visit = memberRefreshVisit.current;
    memberRefreshPending.current = true; setIsRefreshingMembers(true); setMemberRefreshMessage("");
    try {
      const rows = await getTeamMembersFromServer(activeTeamId, currentUserUid);
      if (memberRefreshVisit.current !== visit) return;
      const identity = currentMemberProfile ? { ...currentMemberProfile, name: currentMemberProfile.name || userName || "名称未設定" } : null;
      const { names, profiles } = createMemberProfiles(mergeMemberIdentity(rows, identity));
      setClubMembers(names); setUserProfiles(profiles);
      setMemberRefreshMessage(`${names.length}人分の最新情報を取得しました。`);
    } catch {
      if (memberRefreshVisit.current === visit) setMemberRefreshMessage("一覧を更新できませんでした。通信状態を確認して、もう一度お試しください。");
    } finally {
      if (memberRefreshVisit.current === visit) { memberRefreshPending.current = false; setIsRefreshingMembers(false); }
    }
  };
  const getMemberProfileByUid = (uid) =>
    Object.values(userProfiles).find((profile) => profile?.uid === uid) || {};
  const currentUserProfile = getMemberProfileByUid(currentUserUid);
  const currentMemberRole =
    currentUserProfile.role || (isAdmin ? "admin" : "member");
  const userRole = global.TEST_ROLE || currentMemberRole;
  const isSupervisor = ["owner", "admin"].includes(userRole);
  const canManageCalendarSettings = ["owner", "admin"].includes(currentUserProfile.role);
  const isStaffOrAbove = ["owner", "staff", "admin"].includes(userRole);
  const canManageMemberVideoPermissions = isStaffOrAbove;
  const [selectedGuardianUid, setSelectedGuardianUid] = useState(null);
  const [guardianChildrenDraft, setGuardianChildrenDraft] = useState([]);
  const [manualChildIdsDraft, setManualChildIdsDraft] = useState([]);
  const [newManualChildrenDraft, setNewManualChildrenDraft] = useState([]);
  const [manualChildName, setManualChildName] = useState("");
  const [manualChildCatalog, setManualChildCatalog] = useState([]);
  const [manualChildCatalogReady, setManualChildCatalogReady] = useState(false);
  const [manualChildCatalogError, setManualChildCatalogError] = useState(false);
  const [isSavingGuardianChildren, setIsSavingGuardianChildren] = useState(false);
  const guardianSavePending = useRef(false);
  const guardianContext = useRef(null);
  const guardianContextKey = JSON.stringify([activeTeamId, currentUserUid, userRole]);
  if (guardianContext.current?.key !== guardianContextKey) guardianContext.current = { key: guardianContextKey };
  useEffect(() => {
    setSelectedGuardianUid(null);
    setGuardianChildrenDraft([]);
    setManualChildIdsDraft([]);
    setNewManualChildrenDraft([]);
    setManualChildName("");
    setIsSavingGuardianChildren(false);
    guardianSavePending.current = false;
  }, [guardianContextKey]);
  useEffect(() => () => { guardianContext.current = null; }, []);
  useEffect(() => {
    setManualChildCatalog([]);
    setManualChildCatalogReady(false);
    setManualChildCatalogError(false);
    if (!selectedGuardianUid || !activeTeamId || !isStaffOrAbove) return undefined;
    let active = true;
    const stop = subscribeManualAbsenceChildren(activeTeamId, (children) => {
      if (!active) return;
      setManualChildCatalog(children);
      setManualChildCatalogReady(true);
      setManualChildCatalogError(false);
    }, () => {
      if (!active) return;
      setManualChildCatalogReady(false);
      setManualChildCatalogError(true);
    });
    return () => { active = false; stop(); };
  }, [selectedGuardianUid, guardianContextKey, isStaffOrAbove]);
  const manualChildOptions = [...manualChildCatalog,
    ...newManualChildrenDraft.filter((child) => !manualChildCatalog.some((saved) => saved.id === child.id))]
    .sort((a, b) => a.name.localeCompare(b.name, "ja"));
  const childCandidates = Object.values(userProfiles)
    .filter((profile) => profile?.uid && ["member", "captain", "staff"].includes(profile.role))
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  const openGuardianChildren = (profile) => {
    if (!isStaffOrAbove) return;
    const candidates = new Set(childCandidates.map((child) => child.uid));
    setGuardianChildrenDraft((profile.childUids || []).filter((uid) => candidates.has(uid)));
    setManualChildIdsDraft((profile.manualChildren || []).map((child) => child.id));
    setNewManualChildrenDraft([]);
    setManualChildName("");
    setManualChildCatalogReady(false);
    setSelectedGuardianUid(profile.uid);
  };
  const addManualChild = () => {
    const name = manualChildName.trim();
    if (!isStaffOrAbove || !selectedGuardianUid || guardianSavePending.current || !manualChildCatalogReady || !name) return;
    if (name.length > 100 || guardianChildrenDraft.length + manualChildIdsDraft.length >= 100) {
      Alert.alert("入力確認", "名前は100文字以内、子供は合計100人まで設定できます。");
      return;
    }
    const id = createManualAbsenceChildId(activeTeamId);
    setNewManualChildrenDraft((previous) => [...previous, { id, name }]);
    setManualChildIdsDraft((previous) => [...previous, id]);
    setManualChildName("");
  };
  const saveGuardianChildren = async () => {
    if (!isStaffOrAbove || !activeTeamId || !selectedGuardianUid || guardianSavePending.current || !manualChildCatalogReady) return;
    if (manualChildName.trim()) {
      Alert.alert("名前の追加", "入力中の名前は「名前を追加」を押してから保存してください。");
      return;
    }
    const context = guardianContext.current;
    guardianSavePending.current = true;
    setIsSavingGuardianChildren(true);
    try {
      await setGuardianChildren(activeTeamId, selectedGuardianUid, guardianChildrenDraft, manualChildIdsDraft,
        newManualChildrenDraft.filter((child) => manualChildIdsDraft.includes(child.id)));
      if (guardianContext.current !== context) return;
      setSelectedGuardianUid(null);
      Alert.alert("設定完了", "子供の設定を保存しました。");
    } catch (error) {
      if (guardianContext.current === context) Alert.alert("エラー", error.message || "子供の設定を保存できませんでした。");
    } finally {
      if (guardianContext.current === context) {
        guardianSavePending.current = false;
        setIsSavingGuardianChildren(false);
      }
    }
  };
  const blockedUsersDetails = useMemo(
    () =>
      blockedUserUids.map((uid) => {
        const profile = getMemberProfileByUid(uid);
        return {
          uid,
          name:
            profile.name ||
            `現在のチーム外のユーザー（${uid.slice(0, 6)}…）`,
        };
      }),
    [blockedUserUids, userProfiles],
  );
  const hiddenContentItems = useMemo(
    () =>
      posts.flatMap((post) => {
        const items = [];
        if (post.moderationStatus === "hidden") {
          items.push({
            key: `post-${post.id}`,
            type: "post",
            postId: post.id,
            replyId: null,
            author: post.user || "名称未設定",
            content: post.content || "",
            reason: post.moderationReason || "チーム管理者による安全対応",
          });
        }
        (post.replies || []).forEach((reply) => {
          if (reply.moderationStatus !== "hidden") return;
          items.push({
            key: `reply-${post.id}-${reply.id}`,
            type: "reply",
            postId: post.id,
            replyId: reply.id,
            author: reply.user || "名称未設定",
            content: reply.content || "",
            reason: reply.moderationReason || "チーム管理者による安全対応",
          });
        });
        return items;
      }),
    [posts],
  );
  const [isUpdatingSafetySetting, setIsUpdatingSafetySetting] =
    useState(false);

  useEffect(() => {
    if (!activeTeamId) return;

    let isMounted = true;
    const fetchInvite = async () => {
      if (isStaffOrAbove) {
        const code = await getTeamInviteCode(activeTeamId);
        if (isMounted) {
          setInviteCode(code || "未発行");
          setInviteCodeTeamId(activeTeamId);
        }
      }
    };
    fetchInvite();

    return () => {
      isMounted = false;
    };
  }, [activeTeamId, isStaffOrAbove]);

  const [newGradeName, setNewGradeName] = useState("");
  const [newPositionName, setNewPositionName] = useState("");
  const [isGradeDragging, setIsGradeDragging] = useState(false);
  const [isGradeOrderBusy, setIsGradeOrderBusy] = useState(false);
  const settingsScrollRef = useRef(null);
  const gradeScrollState = useRef({ offset: 0, top: 0, height: 0, contentHeight: 0 });
  const gradeOrderScope = JSON.stringify([activeTeamId, currentUserUid]);
  const gradeOrderScopeRef = useRef(gradeOrderScope);
  gradeOrderScopeRef.current = gradeOrderScope;
  useEffect(() => {
    gradeOrderScopeRef.current = gradeOrderScope;setIsGradeDragging(false);setIsGradeOrderBusy(false);
    return () => { if (gradeOrderScopeRef.current === gradeOrderScope) gradeOrderScopeRef.current = null; };
  }, [gradeOrderScope]);
  const handleReorderGrades = async (before, after) => {
    if (!isStaffOrAbove || !activeTeamId || membershipBatchPending) throw new Error('現在は並べ替えできません。');
    const scope = gradeOrderScope;
    await reorderTeamGrades(activeTeamId, before, after);
    if (gradeOrderScopeRef.current === scope) setGrades?.(after);
  };

  const [expanded, setExpanded] = useState({
    teamInfo: false,
    absence: false,
    videoLink: false,
    dailyReportComments: false,
    tacticalPlayers: false,
    calendar: false,
    alert: false,
    member: false,
    grade: false,
    ads: false,
    position: false,
    myProfile: false,
    myPassword: false,
    blockedUsers: false,
    moderatedContent: false,
  });

  const [myNewName, setMyNewName] = useState(currentUser);

  const [isDeletingTeam, setIsDeletingTeam] = useState(false);
  const [isOwnershipTransferModalVisible, setIsOwnershipTransferModalVisible] =
    useState(false);
  const [selectedOwnershipTargetUid, setSelectedOwnershipTargetUid] =
    useState("");
  const [ownershipTransferPassword, setOwnershipTransferPassword] =
    useState("");
  const [ownershipMethod, setOwnershipMethod] = useState(null);
  const [isTransferringOwnership, setIsTransferringOwnership] =
    useState(false);
  const ownershipBusy = useRef(false);
  const ownershipMethods = reauthenticationMethods(user);
  const [absenceDeadlineDraft, setAbsenceDeadlineDraft] = useState(
    String(absenceDeadlineDaysBefore),
  );
  const [absenceDeadlineHoursDraft, setAbsenceDeadlineHoursDraft] = useState(
    String(absenceDeadlineHoursBeforeStart),
  );
  const isSameDayAbsenceDeadline = /^0+$/.test(absenceDeadlineDraft.trim());
  const absenceDeadlineSaveRef = useRef(null);
  const [isSavingAbsenceDeadline, setIsSavingAbsenceDeadline] = useState(false);
  const [isSavingAbsenceDetails, setIsSavingAbsenceDetails] = useState(false);
  const [absenceDetailsVisibleDraft, setAbsenceDetailsVisibleDraft] = useState(
    absenceDetailsVisible,
  );
  const [dailyReportCommentsDraft, setDailyReportCommentsDraft] = useState(false);
  const [isSavingDailyReportComments, setIsSavingDailyReportComments] = useState(false);
  const commentSaveRequestRef = useRef(0);
  const commentSettingsTeamRef = useRef(activeTeamId);
  commentSettingsTeamRef.current = activeTeamId;

  const calendarSettingsScope = JSON.stringify([activeTeamId, user?.uid]);
  const calendarSettingsScopeRef = useRef(calendarSettingsScope);
  const [videoLinkDraft, setVideoLinkDraft] = useState(videoLinkVisible);
  const [savingVideoLink, setSavingVideoLink] = useState(false);
  const videoLinkSave = useRef(null);
  useEffect(() => {
    videoLinkSave.current = null;
    setSavingVideoLink(false);
  }, [calendarSettingsScope]);
  useEffect(() => {
    setVideoLinkDraft(videoLinkVisible);
  }, [calendarSettingsScope, videoLinkVisible, videoLinkReady]);
  calendarSettingsScopeRef.current = calendarSettingsScope;
  const tacticalPlayerSave = useRef(null);
  const [savingTacticalPlayers, setSavingTacticalPlayers] = useState(null);
  const calendarSaveRef = useRef(null);
  const [isSavingCalendarSettings, setIsSavingCalendarSettings] = useState(false);
  const [calendarSettingsDraft, setCalendarSettingsDraft] = useState({
    scope: calendarSettingsScope, mondayStart: calendarWeekStartsOnMonday === true,
  });
  const calendarMondayDraft = calendarSettingsDraft.scope === calendarSettingsScope
    ? calendarSettingsDraft.mondayStart : calendarWeekStartsOnMonday === true;

  useEffect(() => {
    calendarSaveRef.current = null;
    setIsSavingCalendarSettings(false);
    return () => { calendarSaveRef.current = null; };
  }, [calendarSettingsScope]);
  useEffect(() => {
    setCalendarSettingsDraft({ scope: calendarSettingsScope, mondayStart: calendarWeekStartsOnMonday === true });
  }, [calendarSettingsScope, calendarWeekStartsOnMonday, calendarSettingsReady]);

  useEffect(() => {
    commentSaveRequestRef.current += 1;
    setIsSavingDailyReportComments(false);
    return () => { commentSaveRequestRef.current += 1; };
  }, [activeTeamId]);
  useEffect(() => {
    setDailyReportCommentsDraft(dailyReportCommentsEnabled === true);
  }, [activeTeamId, dailyReportCommentsEnabled, dailyReportCommentSettingsReady]);

  useEffect(() => {
    setAbsenceDeadlineDraft(String(absenceDeadlineDaysBefore));
    setAbsenceDeadlineHoursDraft(String(absenceDeadlineHoursBeforeStart));
  }, [calendarSettingsScope, absenceDeadlineDaysBefore, absenceDeadlineHoursBeforeStart]);

  useEffect(() => {
    setIsSavingAbsenceDeadline(false);
    return () => { absenceDeadlineSaveRef.current = null; };
  }, [calendarSettingsScope]);

  useEffect(() => {
    setAbsenceDetailsVisibleDraft(absenceDetailsVisible);
  }, [absenceDetailsVisible]);

  useEffect(() => {
    setMyNewName(currentUser);
  }, [currentUser]);

  const [inputTeamName, setInputTeamName] = useState("読み込み中...");
  const [invitationTeam, setInvitationTeam] = useState(null);
  const [teamCreatedBy, setTeamCreatedBy] = useState("");
  const [teamSportCategory, setTeamSportCategory] = useState("");
  const [teamSportName, setTeamSportName] = useState("");
  const [teamCustomSportName, setTeamCustomSportName] = useState("");
  const [isEditingTeamSport, setIsEditingTeamSport] = useState(false);
  useEffect(() => {
    let active = true;
    setInvitationTeam(null);
    if (activeTeamId) {
      const fetchTeamName = async () => {
        try {
          const teamRef = doc(db, "teams", activeTeamId);
          const teamSnap = await getDoc(teamRef);
          if (!active) return;
          if (teamSnap.exists()) {
            const data = teamSnap.data();
            setInputTeamName(data.teamName || data.name || "");
            setInvitationTeam({ id: activeTeamId, name: data.teamName || data.name || "チーム" });
            setTeamCreatedBy(data.createdBy || "");
            setTeamSportCategory(data.sportCategory || "ball_sports");
            setTeamSportName(data.sportName || "ハンドボール");
            setTeamCustomSportName(data.customSportName || "");
          }
        } catch (error) {
          if (!active) return;
          console.log("チーム名取得エラー", error);
          setInputTeamName("エラー");
        }
      };
      fetchTeamName();
    }
    return () => { active = false; };
  }, [activeTeamId]);

  const [myPosition, setMyPosition] = useState(
    currentUserProfile.position || "",
  );

  useEffect(() => {
    setMyPosition(currentUserProfile.position || "");
  }, [currentUserProfile.position]);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [showConfirmPass, setShowConfirmPass] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isRoleModalVisible, setIsRoleModalVisible] = useState(false);
  const [selectedMemberForRole, setSelectedMemberForRole] = useState(null);
  const [isChangingMemberRole, setIsChangingMemberRole] = useState(false);
  const [membershipEditor, setMembershipEditor] = useState(null);
  const [showAlumniArchive, setShowAlumniArchive] = useState(false);
  const [selectedGradeMemberUid, setSelectedGradeMemberUid] = useState(null);
  const [editingMemberGrades, setEditingMemberGrades] = useState([]);
  const [isSavingMemberGrade, setIsSavingMemberGrade] = useState(false);

  const [isAssignStaffModalVisible, setIsAssignStaffModalVisible] =
    useState(false);
  const [selectedMemberForAssign, setSelectedMemberForAssign] = useState(null);

  const [isStaffScopeModalVisible, setIsStaffScopeModalVisible] =
    useState(false);
  const [selectedStaffForScope, setSelectedStaffForScope] = useState(null);
  const [isSupportModalVisible, setIsSupportModalVisible] = useState(false);
  const [supportCategory, setSupportCategory] = useState("");
  const [supportDetails, setSupportDetails] = useState("");
  const [isSubmittingSupport, setIsSubmittingSupport] = useState(false);
  const supportSubmission = useRef(null);
  const supportSendLocked = useRef(false);

  const isTeamCreator =
    !!currentUserUid && !!teamCreatedBy && currentUserUid === teamCreatedBy;
  const canDeleteTeam = isSupervisor && isTeamCreator;
  const hasSupervisor = Object.values(userProfiles).some((profile) =>
    ["owner", "admin"].includes(profile?.role),
  );
  const selectedMemberProfile = getMemberProfileByUid(selectedMemberForRole);
  const selectedMemberName =
    selectedMemberProfile.name || "対象メンバー";
  const selectedMemberForAssignProfile = getMemberProfileByUid(
    selectedMemberForAssign,
  );
  const selectedStaffForScopeProfile = getMemberProfileByUid(
    selectedStaffForScope,
  );
  const ownershipTransferCandidates = useMemo(
    () =>
      Object.values(userProfiles).filter(
        (profile) =>
          profile?.uid &&
          profile.uid !== currentUserUid &&
          ["owner", "admin"].includes(profile.role),
      ),
    [currentUserUid, userProfiles],
  );
  const hasOtherTeamMembers = Object.values(userProfiles).some(
    (profile) => profile?.uid && profile.uid !== currentUserUid,
  );
  const canPromoteSelectedMemberToSupervisor =
    !!selectedMemberForRole &&
    ((isTeamCreator && selectedMemberForRole !== currentUserUid) ||
      (selectedMemberForRole === currentUserUid &&
        (isTeamCreator ||
          (currentMemberRole === "staff" && !hasSupervisor))));

  const roleConfig = {
    owner: { label: "監督(オーナー)", color: "#e74c3c", bg: "#fceeea" },
    admin: { label: "監督", color: "#e74c3c", bg: "#fceeea" },
    staff: { label: "スタッフ", color: "#9b59b6", bg: "#f5eef8" },
    captain: { label: "キャプテン", color: "#e67e22", bg: "#fdf2e9" },
    alumni: { label: "OB・OG", color: "#607d8b", bg: "#eceff1" },
    guardian: { label: "保護者", color: "#16a085", bg: "#e8f8f5" },
    member: { label: "一般部員", color: "#3498db", bg: "#ebf5fb" },
  };

  const staffList = clubMembers.filter((m) => {
    const r = userProfiles[m]?.role;
    return r === "owner" || r === "staff" || r === "admin";
  });

  // ★ 追加：部員リストを「役職順」かつ「五十音順」に自動並び替えする処理
  const sortedMembers = useMemo(() => {
    return [...clubMembers].sort((a, b) => {
      const roleA = userProfiles[a]?.role || "member";
      const roleB = userProfiles[b]?.role || "member";

      // 権限の強さ（数字が小さいほど上に表示）
      const getRoleWeight = (role) => {
        if (role === "owner" || role === "admin") return 1; // 管理者
        if (role === "staff") return 2; // スタッフ
        if (role === "captain") return 3; // キャプテン
        if (role === "guardian") return 4;
        return 5; // 一般部員
      };

      const weightA = getRoleWeight(roleA);
      const weightB = getRoleWeight(roleB);

      // まず役職順で比較
      if (weightA !== weightB) {
        return weightA - weightB;
      }

      // 役職が同じ場合は名前で五十音順（日本語ソート）
      const nameA = userProfiles[a]?.name || a;
      const nameB = userProfiles[b]?.name || b;
      return nameA.localeCompare(nameB, "ja");
    });
  }, [clubMembers, userProfiles]);

  const toggleSection = (sectionKey) => {
    setExpanded((prev) => ({ ...prev, [sectionKey]: !prev[sectionKey] }));
  };

  const handleDeleteMember = (targetUid) => {
    const targetProfile = getMemberProfileByUid(targetUid);
    const memberName = targetProfile.name || "対象ユーザー";
    const isSelf = targetUid && targetUid === auth.currentUser?.uid;
    const targetRole = targetProfile.role || "member";
    const title = isSelf ? "チームから退会" : "メンバーの除外";
    const message = isSelf
      ? `${memberName} としてこのチームから退会しますか？\nチームの情報は削除されず、招待コードまたはFirestore上のチーム情報から確認できます。`
      : `${memberName} をチームから除外しますか？\nチームの情報は削除されず、このユーザーの所属チーム枠は1つ空きます。`;
    const actionText = isSelf ? "退会する" : "除外する";

    Alert.alert(title, message, [
      { text: "キャンセル", style: "cancel" },
      {
        text: actionText,
        style: "destructive",
        onPress: async () => {
          try {
            if (activeTeamId && targetUid) {
              await removeTeamMember(activeTeamId, targetUid);
              Alert.alert(
                isSelf ? "退会完了" : "除外完了",
                isSelf
                  ? "このチームから退会しました。"
                  : `${memberName} をチームから除外しました。`,
                isSelf
                  ? [
                      {
                        text: "OK",
                        onPress: () => {
                          if (navigation.canGoBack()) navigation.goBack();
                        },
                      },
                    ]
                  : undefined,
              );
            }
          } catch (error) {
            console.log("メンバー除外エラー:", error);
            if (
              error?.details?.reason === "team-owner-transfer-required"
            ) {
              Alert.alert(
                "所有権の処理が必要です",
                "チーム作成者は、別の管理者へ所有権を移管するかチームを削除するまで退会・除外できません。",
              );
              return;
            }
            Alert.alert(
              "エラー",
              targetRole === "admin" || targetRole === "owner"
                ? "退会または除外に失敗しました。権限設定を確認してください。"
                : "除外に失敗しました。",
            );
          }
        },
      },
    ]);
  };

  const handleDeleteTeam = () => {
    if (!activeTeamId || !canDeleteTeam || isDeletingTeam) return;

    const teamName = inputTeamName || "このチーム";
    Alert.alert(
      "チームを削除",
      `${teamName} を削除しますか？\n他のメンバーが所属している場合は削除できません。`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除手続きへ",
          style: "destructive",
          onPress: () => {
            Alert.alert(
              "最終確認",
              "チーム内の予定・動画・投稿・日報・添付ファイルと招待コードが完全に削除され、元に戻せません。",
              [
                { text: "キャンセル", style: "cancel" },
                {
                  text: "完全に削除する",
                  style: "destructive",
                  onPress: async () => {
                    setIsDeletingTeam(true);
                    try {
                      await deleteTeam(activeTeamId);
                      Alert.alert(
                        "削除完了",
                        `${teamName} を削除しました。`,
                        [
                          {
                            text: "OK",
                            onPress: () => {
                              if (navigation.canGoBack()) navigation.goBack();
                            },
                          },
                        ],
                      );
                    } catch (error) {
                      console.log("チーム削除エラー:", error);
                      const errorCode = String(error?.code || "");
                      const errorMessage = errorCode.includes(
                        "failed-precondition",
                      )
                        ? "他のメンバーが所属しているため削除できません。"
                        : errorCode.includes("permission-denied")
                          ? "チームを削除できるのは監督かつチーム作成者本人だけです。"
                          : "チームを削除できませんでした。通信状態を確認してください。";
                      Alert.alert("エラー", errorMessage);
                    } finally {
                      setIsDeletingTeam(false);
                    }
                  },
                },
              ],
            );
          },
        },
      ],
    );
  };

  const getOwnershipTargetProfile = (targetUid) =>
    ownershipTransferCandidates.find((profile) => profile.uid === targetUid) ||
    {};

  const showOwnershipTransferError = (error) => {
    const errorCode = String(error?.code || "");
    const reason = error?.details?.reason;

    if (
      errorCode.includes("auth/invalid-credential") ||
      errorCode.includes("auth/wrong-password") || errorCode === "auth/user-mismatch"
    ) {
      Alert.alert("本人確認エラー", socialAuthErrorMessage(error));
      return;
    }
    if (
      errorCode.includes("auth/too-many-requests") ||
      errorCode.includes("auth/user-disabled")
    ) {
      Alert.alert(
        "本人確認エラー",
        "現在は本人確認を行えません。時間をおいてから再度お試しください。",
      );
      return;
    }
    if (reason === "recent-auth-required") {
      Alert.alert(
        "再認証が必要です",
        "本人確認の有効時間が切れました。もう一度本人確認してください。",
      );
      return;
    }
    if (reason === "target-admin-required") {
      Alert.alert(
        "管理者設定が必要です",
        "移管先の役割が変更されています。先に管理者へ設定してください。",
      );
      return;
    }
    if (reason === "target-not-team-member") {
      Alert.alert(
        "移管先を確認できません",
        "選択した管理者はこのチームに所属していません。",
      );
      return;
    }
    if (errorCode.includes("permission-denied")) {
      Alert.alert(
        "権限エラー",
        "所有権を移管できるのはチーム作成者本人だけです。",
      );
      return;
    }

    Alert.alert(
      "所有権移管エラー",
      "所有権を移管できませんでした。通信状態と移管先の権限を確認してください。",
    );
  };

  const handleOpenOwnershipTransfer = (targetUid) => {
    if (!isTeamCreator || isTransferringOwnership) return;
    setSelectedOwnershipTargetUid(targetUid);
    setOwnershipTransferPassword("");
    setOwnershipMethod(ownershipMethods[0]);
    setIsOwnershipTransferModalVisible(true);
  };

  const performOwnershipTransfer = async (expectedUser, targetUid, targetName) => {
    if (ownershipBusy.current) return;
    ownershipBusy.current = true;
    setIsTransferringOwnership(true);
    try {
      await transferTeamOwnership(activeTeamId, targetUid, expectedUser);
      setTeamCreatedBy(targetUid);
      setSelectedOwnershipTargetUid("");
      Alert.alert(
        "所有権移管完了",
        `${targetName} にチーム所有権を移管しました。引き続き管理者として利用することも、チーム管理画面から退会またはアカウント削除へ進むこともできます。`,
      );
    } catch (error) {
      console.log("所有権移管エラー:", error?.code || error?.message);
      showOwnershipTransferError(error);
    } finally {
      ownershipBusy.current = false;
      setIsTransferringOwnership(false);
    }
  };

  const handleConfirmOwnershipTransfer = async () => {
    if (ownershipBusy.current || !ownershipMethods.includes(ownershipMethod)) return;
    const targetProfile = getOwnershipTargetProfile(
      selectedOwnershipTargetUid,
    );
    if (!activeTeamId || !targetProfile.uid) {
      Alert.alert("入力エラー", "移管先の管理者を確認できませんでした。");
      return;
    }
    if (ownershipMethod === PASSWORD && !ownershipTransferPassword) {
      Alert.alert("入力エラー", "現在のパスワードを入力してください。");
      return;
    }

    ownershipBusy.current = true;
    setIsTransferringOwnership(true);
    try {
      if (!(await reauthenticateAccount(user, ownershipMethod, ownershipTransferPassword))) return;

      const targetUid = targetProfile.uid;
      const targetName = targetProfile.name || "選択した管理者";
      setIsOwnershipTransferModalVisible(false);

      Alert.alert(
        "最終確認",
        `${inputTeamName || "このチーム"} の所有権を ${targetName} に移管します。移管後、この操作を自分で元に戻すことはできません。`,
        [
          { text: "キャンセル", style: "cancel" },
          {
            text: "所有権を移管する",
            style: "destructive",
            onPress: () => performOwnershipTransfer(user, targetUid, targetName),
          },
        ],
      );
    } catch (error) {
      showOwnershipTransferError(error);
    } finally {
      setOwnershipTransferPassword("");
      ownershipBusy.current = false;
      setIsTransferringOwnership(false);
    }
  };

  const handleAddTeamArrayItem = async (field, value, setter) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    try {
      await addTeamArrayItem(activeTeamId, field, trimmed);
      setter("");
    } catch (error) {
      Alert.alert("エラー", "追加に失敗しました。権限を確認してください。");
    }
  };

  const handleDeleteTeamArrayItem = (field, value, label) => {
    Alert.alert(`${label}の削除`, `「${value}」を削除しますか？`, [
      { text: "キャンセル", style: "cancel" },
      {
        text: "削除",
        style: "destructive",
        onPress: async () => {
          try {
            await removeTeamArrayItem(activeTeamId, field, value);
          } catch (error) {
            Alert.alert("エラー", "削除に失敗しました。");
          }
        },
      },
    ]);
  };

  const handleSaveMemberProfile = async () => {
    const trimmedName = myNewName.trim();
    if (trimmedName === "") {
      Alert.alert("エラー", "名前を入力してください。");
      return;
    }

    try {
      const uid = auth.currentUser?.uid;
      if (uid) {
        await updateMemberProfile(
          activeTeamId,
          uid,
          trimmedName,
          myPosition,
        );
      }
      Alert.alert(
        "保存完了",
        "プロフィールを更新しました。\n（※すぐに他の画面にも反映されます）",
      );
    } catch (error) {
      console.log("プロフィール更新エラー:", error);
      Alert.alert("エラー", "プロフィールの更新に失敗しました。");
    }
  };

  const handleSaveTeamName = async () => {
    const trimmedName = inputTeamName.trim();
    if (!trimmedName) {
      return Alert.alert("エラー", "チーム名を入力してください。");
    }
    try {
      if (activeTeamId) {
        const teamRef = doc(db, "teams", activeTeamId);
        await updateDoc(teamRef, {
          teamName: trimmedName,
          name: trimmedName,
        });
        setInvitationTeam(current => current?.id === activeTeamId ? { id: activeTeamId, name: trimmedName } : current);
        Alert.alert(
          "保存完了",
          "チーム名を更新しました！\n※ホーム画面に戻ると反映されます。",
        );
      }
    } catch (error) {
      console.log("チーム名更新エラー:", error);
      Alert.alert("エラー", "チーム名の更新に失敗しました。");
    }
  };

  const handleSaveTeamSport = async () => {
    if (!teamSportCategory || !teamSportName) return Alert.alert("エラー", "スポーツの分類と競技を選択してください。");
    if (CUSTOM_SPORT_OPTIONS.has(teamSportName) && !teamCustomSportName.trim()) return Alert.alert("エラー", "競技名を入力してください。");
    try {
      await updateDoc(doc(db, "teams", activeTeamId), {
        sportCategory: teamSportCategory,
        sportName: teamSportName,
        ...(teamCustomSportName.trim() ? { customSportName: teamCustomSportName.trim() } : { customSportName: "" }),
      });
      setIsEditingTeamSport(false);
      Alert.alert("保存完了", "スポーツカテゴリを更新しました。");
    } catch (error) {
      console.log("スポーツカテゴリ更新エラー:", error);
      Alert.alert("エラー", "スポーツカテゴリの更新に失敗しました。");
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      Alert.alert("エラー", "すべての項目を入力してください。");
      return;
    }
    if (newPassword.length < 6) {
      Alert.alert("エラー", "新しいパスワードは6文字以上で入力してください。");
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert(
        "エラー",
        "新しいパスワードと確認用パスワードが一致しません。",
      );
      return;
    }

    setIsChangingPassword(true);
    try {
      const user = auth.currentUser;
      if (user && user.email) {
        const credential = EmailAuthProvider.credential(
          user.email,
          currentPassword,
        );
        await reauthenticateWithCredential(user, credential);
        await updatePassword(user, newPassword);

        Alert.alert("成功", "パスワードを安全に変更しました。");
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
        setExpanded((prev) => ({ ...prev, myPassword: false }));
      }
    } catch (error) {
      console.log("パスワード変更エラー:", error);
      if (
        error.code === "auth/invalid-credential" ||
        error.code === "auth/wrong-password"
      ) {
        Alert.alert("エラー", "現在のパスワードが間違っています。");
      } else {
        Alert.alert(
          "エラー",
          "パスワードの変更に失敗しました。再度ログインし直してからお試しください。",
        );
      }
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleOpenRoleModal = (memberUid) => {
    setSelectedMemberForRole(memberUid);
    setIsRoleModalVisible(true);
  };

  const saveMemberRole = async (targetUid, newRole) => {
    if (!activeTeamId || !targetUid || isChangingMemberRole) return;

    const memberName = getMemberProfileByUid(targetUid).name || "対象メンバー";
    setIsChangingMemberRole(true);
    try {
      await updateMemberRoleConfig(activeTeamId, targetUid, { role: newRole });
      setIsRoleModalVisible(false);
      setSelectedMemberForRole(null);
      Alert.alert(
        "設定完了",
        memberName +
          " の権限を「" +
          roleConfig[newRole].label +
          "」に変更しました。",
      );
    } catch (error) {
      console.log("権限変更エラー:", error);
      Alert.alert(
        "エラー",
        "権限を変更できませんでした。権限と通信状態を確認してください。",
      );
    } finally {
      setIsChangingMemberRole(false);
    }
  };

  const handleChangeRole = (newRole) => {
    if (newRole === "alumni") { setMembershipEditor({ memberUid: selectedMemberForRole }); setIsRoleModalVisible(false); return; }
    if (!selectedMemberForRole) return;

    const previousRole = selectedMemberProfile.role || "member";
    const requiresDowngradeConfirmation =
      ["owner", "admin", "staff"].includes(previousRole) &&
      ["member", "captain", "guardian"].includes(newRole);

    if (requiresDowngradeConfirmation) {
      Alert.alert(
        "権限変更の確認",
        "一般部員、キャプテン、または保護者へ変更すると、このメンバーは自力で監督・スタッフ権限へ戻せなくなります。それでも変更しますか？",
        [
          { text: "キャンセル", style: "cancel" },
          {
            text: "変更する",
            style: "destructive",
            onPress: () => saveMemberRole(selectedMemberForRole, newRole),
          },
        ],
      );
      return;
    }

    saveMemberRole(selectedMemberForRole, newRole);
  };

  const handleRestoreSupervisorRole = async () => {
    if (!isTeamCreator || !activeTeamId || !currentUserUid) return;

    setIsChangingMemberRole(true);
    try {
      await updateMemberRoleConfig(activeTeamId, currentUserUid, {
        role: "admin",
      });
      Alert.alert("設定完了", "監督権限へ戻しました。");
    } catch (error) {
      console.log("監督権限復旧エラー:", error);
      Alert.alert(
        "エラー",
        "監督権限へ戻せませんでした。権限と通信状態を確認してください。",
      );
    } finally {
      setIsChangingMemberRole(false);
    }
  };

  const handleToggleMemberVideoPermission = async (targetUid, field, value) => {
    if (!canManageMemberVideoPermissions || !activeTeamId || !targetUid) return;

    try {
      await updateMemberRoleConfig(activeTeamId, targetUid, { [field]: value });
      setUserProfiles((prev) =>
        Object.fromEntries(
          Object.entries(prev).map(([profileKey, profile]) => [
            profileKey,
            profile?.uid === targetUid
              ? { ...profile, [field]: value }
              : profile,
          ]),
        ),
      );
    } catch (error) {
      Alert.alert("エラー", "保護者権限の更新に失敗しました。");
    }
  };

  useEffect(() => { setMembershipEditor(null); setShowAlumniArchive(false); }, [activeTeamId, currentUserUid]);

  const handleOpenMemberGrade = (profile) => {
    if (!isStaffOrAbove || !profile.uid) return;
    setSelectedGradeMemberUid(profile.uid);
    setEditingMemberGrades(memberGrades(profile));
  };

  const handleSaveMemberGrade = async () => {
    if (!isStaffOrAbove || !activeTeamId || !selectedGradeMemberUid || isSavingMemberGrade) return;
    if (editingMemberGrades.some((grade) => !grades.includes(grade))) {
      Alert.alert("学年・グループを確認してください", "削除済みの学年・グループの選択を解除してください。すべて解除すると未設定になります。");
      return;
    }
    setIsSavingMemberGrade(true);
    try {
      await updateMemberRoleConfig(activeTeamId, selectedGradeMemberUid, {
        grades: editingMemberGrades, grade: editingMemberGrades[0] || "",
      });
      setSelectedGradeMemberUid(null);
      Alert.alert("保存完了", "学年・グループを更新しました。");
    } catch (error) {
      Alert.alert("保存できませんでした", "権限と通信状態を確認してください。");
    } finally {
      setIsSavingMemberGrade(false);
    }
  };

  const handleOpenAssignStaffModal = (memberUid) => {
    setSelectedMemberForAssign(memberUid);
    setIsAssignStaffModalVisible(true);
  };

  const handleAssignStaff = async (staffUid) => {
    if (!selectedMemberForAssign) return;
    const staffName = staffUid
      ? getMemberProfileByUid(staffUid).name || null
      : null;

    if (activeTeamId) {
      await updateMemberRoleConfig(activeTeamId, selectedMemberForAssign, {
        assignedStaff: staffName,
      });
    }
    setIsAssignStaffModalVisible(false);
    setSelectedMemberForAssign(null);
  };

  const handleOpenStaffScopeModal = (staffUid) => {
    setSelectedStaffForScope(staffUid);
    setIsStaffScopeModalVisible(true);
  };

  const handleStaffScope = async (scope) => {
    if (!selectedStaffForScope) return;

    if (activeTeamId) {
      await updateMemberRoleConfig(activeTeamId, selectedStaffForScope, {
        staffScope: scope,
      });
    }
    setIsStaffScopeModalVisible(false);
    setSelectedStaffForScope(null);
  };

  const handleSaveAbsenceDeadline = async () => {
    if (!isStaffOrAbove || !activeTeamId || !absenceDeadlineReady ||
        isSavingAbsenceDetails || absenceDeadlineSaveRef.current) return;

    const trimmedValue = absenceDeadlineDraft.trim();
    const nextValue = Number(trimmedValue);
    if (
      !/^\d+$/.test(trimmedValue) ||
      !Number.isInteger(nextValue) ||
      nextValue < 0 ||
      nextValue > 365
    ) {
      Alert.alert("入力エラー", "0～365の整数を入力してください。");
      return;
    }

    const trimmedHours = absenceDeadlineHoursDraft.trim();
    const hours = Number(trimmedHours);
    if (nextValue === 0 && (!/^\d+$/.test(trimmedHours) || !isAbsenceDeadlineHours(hours))) {
      Alert.alert("入力エラー", `0～${MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START}の整数を入力してください。`);
      return;
    }

    const request = { scope: calendarSettingsScope };
    absenceDeadlineSaveRef.current = request;
    setIsSavingAbsenceDeadline(true);
    try {
      await updateDoc(doc(db, "teams", activeTeamId), {
        absenceDeadlineDaysBefore: nextValue,
        ...(nextValue === 0 && { absenceDeadlineHoursBeforeStart: hours }),
      });
      if (absenceDeadlineSaveRef.current !== request || calendarSettingsScopeRef.current !== request.scope) return;
      setAbsenceDeadlineDraft(String(nextValue));
      if (nextValue === 0) setAbsenceDeadlineHoursDraft(String(hours));
      else setAbsenceDeadlineHoursDraft(String(absenceDeadlineHoursBeforeStart));
      Alert.alert(
        "保存完了",
        nextValue === 0
          ? `不参加連絡は${hours === 0 ? "予定の開始時刻" : `予定開始の${hours}時間前`}で締め切ります。終日・開始時刻未設定の予定は当日午前0時が締切です。`
          : "不参加連絡は予定日の" +
            nextValue +
            "日前の午前0時から送信できなくなります。",
      );
    } catch (error) {
      if (absenceDeadlineSaveRef.current !== request || calendarSettingsScopeRef.current !== request.scope) return;
      console.log("不参加連絡期限の保存エラー:", error);
      Alert.alert(
        "エラー",
        "不参加連絡期限を保存できませんでした。権限と通信状態を確認してください。",
      );
    } finally {
      if (absenceDeadlineSaveRef.current === request) {
        absenceDeadlineSaveRef.current = null;
        setIsSavingAbsenceDeadline(false);
      }
    }
  };

  const handleSaveVideoLink = async () => {
    if (!isStaffOrAbove || !activeTeamId || !videoLinkReady || videoLinkSave.current) return;
    const request = { scope: calendarSettingsScope };
    videoLinkSave.current = request;
    const isCurrent = () => videoLinkSave.current === request && calendarSettingsScopeRef.current === request.scope;
    try {
      setSavingVideoLink(true);
      await updateDoc(doc(db, "teams", activeTeamId), { videoLinkVisible: videoLinkDraft });
      if (isCurrent()) Alert.alert("保存完了", "動画リンクの表示設定を保存しました。");
    } catch {
      if (isCurrent()) Alert.alert("保存エラー", "権限と通信状態を確認し、もう一度保存してください。");
    } finally {
      if (isCurrent()) {
        videoLinkSave.current = null;
        setSavingVideoLink(false);
      }
    }
  };

  const handleSaveCalendarSettings = async () => {
    if (!canManageCalendarSettings || !activeTeamId || !calendarSettingsReady || calendarSaveRef.current) return;
    const request = { scope: calendarSettingsScope };
    const mondayStart = calendarMondayDraft;
    calendarSaveRef.current = request;
    setIsSavingCalendarSettings(true);
    try {
      await updateCalendarWeekStartSettings(activeTeamId, mondayStart);
      if (calendarSaveRef.current !== request || calendarSettingsScopeRef.current !== request.scope) return;
      Alert.alert("保存完了", mondayStart
        ? "このチームのカレンダーを月曜始まりにしました。"
        : "このチームのカレンダーを日曜始まりにしました。");
    } catch (error) {
      if (calendarSaveRef.current !== request || calendarSettingsScopeRef.current !== request.scope) return;
      Alert.alert("保存できませんでした", error?.message || "権限と通信状態を確認してください。");
    } finally {
      if (calendarSaveRef.current === request && calendarSettingsScopeRef.current === request.scope) {
        calendarSaveRef.current = null;
        setIsSavingCalendarSettings(false);
      }
    }
  };

  const handleSaveDailyReportComments = async () => {
    if (!isSupervisor || !activeTeamId || !dailyReportCommentSettingsReady || isSavingDailyReportComments) return;
    const teamId = activeTeamId;
    const requestId = ++commentSaveRequestRef.current;
    setIsSavingDailyReportComments(true);
    try {
      await updateDailyReportCommentSettings(teamId, dailyReportCommentsDraft);
      if (commentSaveRequestRef.current !== requestId || commentSettingsTeamRef.current !== teamId) return;
      Alert.alert("保存完了", dailyReportCommentsDraft
        ? "直接コメントを有効にしました。通報時の証拠保存と、通報後の変更追跡を行います。"
        : "直接コメントを無効にしました。新規コメント送信と通報用の証拠コピーを停止します。");
    } catch (error) {
      if (commentSaveRequestRef.current !== requestId || commentSettingsTeamRef.current !== teamId) return;
      Alert.alert("保存できませんでした", error?.message || "権限と通信状態を確認してください。");
    } finally {
      if (commentSaveRequestRef.current === requestId) setIsSavingDailyReportComments(false);
    }
  };

  const handleTacticalPlayerChange = async (enabled) => {
    if (!isSupervisor || !activeTeamId || !tacticalPlayerSettingsReady || membershipBatchPending ||
        tacticalPlayerSave.current?.scope === calendarSettingsScope) return;
    const request = { scope: calendarSettingsScope };
    tacticalPlayerSave.current = request;
    setSavingTacticalPlayers(request.scope);
    try {
      await setTacticalPlayerConversations(activeTeamId, enabled);
    } catch (error) {
      if (calendarSettingsScopeRef.current === request.scope) {
        Alert.alert("保存できませんでした", error?.message || "通信状態を確認し、もう一度お試しください。");
      }
    } finally {
      if (tacticalPlayerSave.current === request) {
        tacticalPlayerSave.current = null;
        setSavingTacticalPlayers(null);
      }
    }
  };

  const handleSaveAbsenceDetailsVisibility = async () => {
    if (!isStaffOrAbove || !activeTeamId || isSavingAbsenceDetails || absenceDeadlineSaveRef.current) return;

    setIsSavingAbsenceDetails(true);
    try {
      await updateDoc(doc(db, "teams", activeTeamId), {
        absenceDetailsVisible: absenceDetailsVisibleDraft,
      });
      setAbsenceDetailsVisible?.(absenceDetailsVisibleDraft);
      Alert.alert(
        "保存完了",
        absenceDetailsVisibleDraft
          ? "不参加者の詳細を表示します。"
          : "不参加者の詳細を非表示にしました。件数のみ表示されます。",
      );
    } catch (error) {
      console.log("不参加者詳細表示の保存エラー:", error);
      Alert.alert(
        "エラー",
        "不参加者詳細の表示設定を保存できませんでした。権限と通信状態を確認してください。",
      );
    } finally {
      setIsSavingAbsenceDetails(false);
    }
  };

  const copyToClipboard = (text, label) => {
    Clipboard.setString(text);
    Alert.alert(
      "コピー完了",
      `${label}をコピーしました。部員に送ってください。`,
    );
  };

  const canShareInvite = isStaffOrAbove && inviteCodeTeamId === activeTeamId && invitationTeam?.id === activeTeamId && Boolean(normalizeInviteCode(inviteCode));
  const shareTeamInvitation = async (copy = false) => {
    if (!canShareInvite || isSharingInvite) return;
    setIsSharingInvite(true);
    try {
      const message = invitationMessage(invitationTeam.name, inviteCode);
      if (copy) {
        const copied = await ExpoClipboard.setStringAsync(message);
        if (!copied) throw new Error("Clipboard unavailable");
        Alert.alert("コピー完了", "取得リンク・参加リンク・招待コードを含む招待文をコピーしました。");
      } else {
        await Share.share({ message }, { subject: "SMARTBUKATSUへのチーム招待" });
      }
    } catch {
      Alert.alert("招待文を共有できません", "もう一度お試しください。招待コードをコピーして伝えることもできます。");
    } finally {
      setIsSharingInvite(false);
    }
  };

  const handleLogout = () => {
    Alert.alert("ログアウト", "アカウントからログアウトしますか？", [
      { text: "キャンセル", style: "cancel" },
      {
        text: "ログアウト",
        style: "destructive",
        onPress: async () => {
          try {
            await signOut();
          } catch (error) {
            console.log("ログアウトエラー:", error);
            Alert.alert("エラー", "ログアウトに失敗しました。");
          }
        },
      },
    ]);
  };

  const handleUnblockUser = (blockedUser) => {
    Alert.alert(
      "ブロックを解除",
      `${blockedUser.name}のブロックを解除しますか？`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "解除する",
          onPress: async () => {
            setIsUpdatingSafetySetting(true);
            try {
              await setUserBlocked(null, blockedUser.uid, false);
            } catch (error) {
              Alert.alert(
                "解除できませんでした",
                error?.message || "通信状態を確認してください。",
              );
            } finally {
              setIsUpdatingSafetySetting(false);
            }
          },
        },
      ],
    );
  };

  const handleRestoreModeratedContent = (item) => {
    if (!activeTeamId || !isStaffOrAbove) return;
    Alert.alert(
      item.type === "reply" ? "返信を再表示" : "投稿を再表示",
      "このコンテンツをチームメンバーへ再表示しますか？",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "再表示する",
          onPress: async () => {
            setIsUpdatingSafetySetting(true);
            try {
              await moderateWorkspaceContent({
                teamId: activeTeamId,
                postId: item.postId,
                replyId: item.replyId,
                action: "restore",
                reason: item.reason,
              });
              setPosts?.((currentPosts) =>
                currentPosts.map((post) => {
                  if (post.id !== item.postId) return post;
                  if (!item.replyId) {
                    return { ...post, moderationStatus: "active" };
                  }
                  return {
                    ...post,
                    replies: (post.replies || []).map((reply) =>
                      reply.id === item.replyId
                        ? { ...reply, moderationStatus: "active" }
                        : reply,
                    ),
                  };
                }),
              );
            } catch (error) {
              Alert.alert(
                "再表示できませんでした",
                error?.message || "権限と通信状態を確認してください。",
              );
            } finally {
              setIsUpdatingSafetySetting(false);
            }
          },
        },
      ],
    );
  };

  const openExternalPage = async (url, pageName) => {
    try {
      if (url === SMARTBUKATSU_GUIDE_URL) {
        await openGuideUrl(url);
      } else {
        await Linking.openURL(url);
      }
    } catch (error) {
      console.log(`${pageName}を開けませんでした:`, error);
      Alert.alert(
        "ページを開けません",
        `${pageName}を開けませんでした。通信環境をご確認ください。`,
      );
    }
  };

  const closeSupportModal = () => {
    if (supportSendLocked.current) return;
    supportSubmission.current = null;
    setIsSupportModalVisible(false);
    setSupportCategory("");
    setSupportDetails("");
  };

  const handleSubmitSupportRequest = async () => {
    if (supportSendLocked.current) return;
    if (!supportCategory || !supportDetails.trim()) {
      Alert.alert("入力確認", "相談種別と内容を入力してください。");
      return;
    }
    if (!activeTeamId || !user?.uid) {
      Alert.alert("送信できません", "所属チームを確認してください。");
      return;
    }

    const request = { expectedUid: user.uid, teamId: activeTeamId, category: supportCategory, details: supportDetails.trim() };
    const previous = supportSubmission.current;
    const requestId = previous && Object.keys(request).every((key) => request[key] === previous[key])
      ? previous.requestId : createGuidanceRequestId();
    supportSubmission.current = { ...request, requestId };
    supportSendLocked.current = true;
    setIsSubmittingSupport(true);
    try {
      await submitSupportRequest(supportSubmission.current);
      supportSubmission.current = null;
      setIsSupportModalVisible(false);
      setSupportCategory("");
      setSupportDetails("");
      Alert.alert(
        "相談を受け付けました",
        "運営が内容を確認します。緊急の危険がある場合は、保護者・所属団体責任者・警察等の適切な窓口にも連絡してください。",
        [
          { text: "閉じる", style: "cancel" },
          { text: "自分の相談を見る", onPress: () => navigation.navigate("OperatorGuidanceInbox", { mode: "mine" }) },
        ],
      );
    } catch (error) {
      console.log("相談送信エラー:", error?.code);
      Alert.alert(
        "送信できませんでした",
        error?.message || "通信状態を確認し、時間をおいて再度お試しください。",
      );
    } finally {
      supportSendLocked.current = false;
      setIsSubmittingSupport(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => navigation.goBack()}
          >
            <Text style={styles.backBtnText}>◁ 戻る</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>⚙️ 設定</Text>
          <View style={{ width: 60 }} />
        </View>

        <ScrollView ref={settingsScrollRef} style={styles.content} keyboardShouldPersistTaps="handled" scrollEnabled={!isGradeDragging}
          scrollEventThrottle={16}
          onScroll={event => { gradeScrollState.current.offset = event.nativeEvent.contentOffset.y; }}
          onLayout={event => { gradeScrollState.current.height = event.nativeEvent.layout.height; }}
          onContentSizeChange={(_width, height) => { gradeScrollState.current.contentHeight = height; }}>
          <View style={styles.card}>
            <Text style={styles.legalTitle}>使い方</Text>
            <TouchableOpacity
              style={[styles.legalButton, styles.legalButtonLast]}
              onPress={() =>
                openExternalPage(SMARTBUKATSU_GUIDE_URL, "操作ガイド・Q＆A")
              }
              accessibilityRole="link"
              accessibilityHint="公式サイトの操作ガイドをブラウザーで開きます"
            >
              <Text style={styles.legalButtonText}>操作ガイド・Q＆A</Text>
              <Text style={styles.legalButtonArrow}>›</Text>
            </TouchableOpacity>
          </View>

          {Platform.OS !== "web" && (
            <View style={styles.card}>
              <TouchableOpacity
                style={[styles.legalButton, styles.legalButtonLast]}
                onPress={async () => {
                  try { await openAppReviewStore(); }
                  catch {
                    Alert.alert("ストアを開けませんでした", "通信状態を確認して、もう一度お試しください。");
                  }
                }}
                accessibilityRole="link"
                accessibilityHint="ストアの評価ページを開きます"
              >
                <Text style={styles.legalButtonText}>アプリを評価する</Text>
                <Text style={styles.legalButtonArrow}>›</Text>
              </TouchableOpacity>
            </View>
          )}

          {!isStaffOrAbove ? (
            <>
              <Text style={styles.sectionDescription}>
                自分のプロフィールやパスワードを変更できます。
              </Text>

              <SectionCard
                isExp={expanded.myProfile}
                onToggle={() => toggleSection("myProfile")}
                title="👤 プロフィール設定"
              >
                <Text style={styles.label}>
                  表示名（本名またはニックネーム）
                </Text>
                <TextInput
                  style={styles.input}
                  value={myNewName}
                  onChangeText={setMyNewName}
                  placeholder="表示名"
                />
                <Text style={styles.hintText}>
                  ※変更するとアプリ全体の表示名が切り替わります。
                </Text>

                <Text style={styles.hintText}>
                  学年・グループ：{memberGrades(currentUserProfile).join(" / ") || "未設定"}（変更は管理者へ依頼してください）
                </Text>

                <Text style={styles.label}>ポジション・役割</Text>
                {positions.length > 0 ? (
                  <OptionSelector
                    options={positions}
                    selected={myPosition}
                    onSelect={setMyPosition}
                  />
                ) : (
                  <Text style={styles.emptyText}>
                    管理者がポジションを登録していません
                  </Text>
                )}

                <TouchableOpacity
                  style={styles.saveBtn}
                  onPress={handleSaveMemberProfile}
                >
                  <Text style={styles.saveBtnText}>プロフィールを保存</Text>
                </TouchableOpacity>
              </SectionCard>

              {hasAuthMethod(user, PASSWORD) && <SectionCard
                isExp={expanded.myPassword}
                onToggle={() => toggleSection("myPassword")}
                title="🔑 パスワードの変更"
              >
                <Text style={styles.subText}>
                  セキュリティのため、現在のパスワードを入力してから新しいパスワードを設定してください。
                </Text>

                <Text style={styles.label}>現在のパスワード</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="現在のパスワード"
                    secureTextEntry={!showCurrentPass}
                    value={currentPassword}
                    onChangeText={setCurrentPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowCurrentPass(!showCurrentPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showCurrentPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.label}>新しいパスワード (6文字以上)</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="新しいパスワード"
                    secureTextEntry={!showNewPass}
                    value={newPassword}
                    onChangeText={setNewPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowNewPass(!showNewPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showNewPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.label}>新しいパスワード (確認用)</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="もう一度入力してください"
                    secureTextEntry={!showConfirmPass}
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowConfirmPass(!showConfirmPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showConfirmPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={[
                    styles.saveBtn,
                    { backgroundColor: "#3498db", marginTop: 5 },
                  ]}
                  onPress={handleChangePassword}
                  disabled={isChangingPassword}
                >
                  {isChangingPassword ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.saveBtnText}>パスワードを変更</Text>
                  )}
                </TouchableOpacity>
              </SectionCard>}

              {isTeamCreator && !isStaffOrAbove && (
                <SectionCard
                  isExp={expanded.teamInfo}
                  onToggle={() => toggleSection("teamInfo")}
                  title="🛡️ 監督権限の復旧"
                >
                  <Text style={styles.subText}>
                    このチームの作成者は、自分の役割を監督へ戻すことができます。
                  </Text>
                  <TouchableOpacity
                    style={[
                      styles.saveBtn,
                      isChangingMemberRole && { opacity: 0.7 },
                    ]}
                    onPress={handleRestoreSupervisorRole}
                    disabled={isChangingMemberRole}
                  >
                    {isChangingMemberRole ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.saveBtnText}>監督権限へ戻す</Text>
                    )}
                  </TouchableOpacity>
                </SectionCard>
              )}
            </>
          ) : (
            <>
              <Text style={styles.sectionDescription}>
                チームの管理・設定を行うことができます。
              </Text>

              <SectionCard
                isExp={expanded.myProfile}
                onToggle={() => toggleSection("myProfile")}
                title="👤 あなたのプロフィール設定"
              >
                <Text style={styles.label}>
                  表示名（本名またはニックネーム）
                </Text>
                <TextInput
                  style={styles.input}
                  value={myNewName}
                  onChangeText={setMyNewName}
                  placeholder="表示名"
                />
                <Text style={styles.hintText}>
                  ※変更するとアプリ全体の表示名が切り替わります。
                </Text>
                <TouchableOpacity
                  style={styles.saveBtn}
                  onPress={handleSaveMemberProfile}
                >
                  <Text style={styles.saveBtnText}>プロフィールを保存</Text>
                </TouchableOpacity>
              </SectionCard>

              <SectionCard
                isExp={expanded.teamInfo}
                onToggle={() => toggleSection("teamInfo")}
                title="🏟️ 所属チーム情報・入部用コード"
              >
                <GuideHelpLink topic="members" />
                <Text style={styles.label}>現在のチーム名</Text>
                <View style={styles.addMemberRow}>
                  <TextInput
                    style={styles.inputFlex}
                    value={inputTeamName}
                    onChangeText={setInputTeamName}
                    placeholder="チーム名を入力"
                  />
                  <TouchableOpacity
                    style={[
                      styles.addMemberBtn,
                      { backgroundColor: "#3498db" },
                    ]}
                    onPress={handleSaveTeamName}
                  >
                    <Text style={styles.addMemberBtnText}>保存</Text>
                  </TouchableOpacity>
                </View>

                <View
                  style={[
                    styles.idInfoBox,
                    {
                      borderTopWidth: 1,
                      borderTopColor: "#eee",
                      paddingTop: 15,
                    },
                  ]}
                >
                  <Text style={styles.idLabel}>
                    部員に教える【招待コード】:
                  </Text>
                  <Text style={styles.idValueHighlight}>{inviteCode}</Text>
                  <TouchableOpacity style={[styles.saveBtn, (!canShareInvite || isSharingInvite) && { opacity: 0.5 }]}
                    disabled={!canShareInvite || isSharingInvite} onPress={() => shareTeamInvitation()}>
                    <Text style={styles.saveBtnText}>部員を招待（LINE・メールなど）</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.copySubBtn} disabled={!canShareInvite || isSharingInvite}
                    onPress={() => shareTeamInvitation(true)}>
                    <Text style={styles.copySubBtnText}>招待文をコピー</Text>
                  </TouchableOpacity>
                  <Text style={styles.hintText}>アプリの取得・参加リンクと招待コードをまとめて送れます。送信先は共有画面で選択してください。</Text>
                  <TouchableOpacity
                    style={styles.copySubBtn}
                    onPress={() => copyToClipboard(inviteCode, "招待コード")}
                  >
                    <Text style={styles.copySubBtnText}>
                      招待コードをコピー
                    </Text>
                  </TouchableOpacity>
                </View>
                {isStaffOrAbove && (
                  <View style={styles.teamSportBox}>
                    <Text style={styles.label}>スポーツ分類</Text>
                    {!isEditingTeamSport ? (
                      <>
                        <Text style={styles.teamSportValue}>{getCategoryLabel(teamSportCategory) || "未設定"}</Text>
                        <Text style={styles.label}>競技</Text>
                        <Text style={styles.teamSportValue}>{teamCustomSportName || teamSportName || "未設定"}</Text>
                        <TouchableOpacity style={styles.teamSportEditBtn} onPress={() => setIsEditingTeamSport(true)}>
                          <Text style={styles.teamSportEditBtnText}>スポーツカテゴリを変更</Text>
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        <View style={styles.optionGroup}>
                          {SPORT_CATEGORIES.map((category) => (
                            <TouchableOpacity key={category.id} style={[styles.optionButton, teamSportCategory === category.id && styles.optionButtonActive]} onPress={() => { setTeamSportCategory(category.id); setTeamSportName(""); setTeamCustomSportName(""); }}>
                              <Text style={[styles.optionText, teamSportCategory === category.id && styles.optionTextActive]}>{category.label}</Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                        {teamSportCategory && <><Text style={styles.label}>競技</Text><View style={styles.optionGroup}>{getSportsForCategory(teamSportCategory).map((sport) => <TouchableOpacity key={sport} style={[styles.optionButton, teamSportName === sport && styles.optionButtonActive]} onPress={() => { setTeamSportName(sport); setTeamCustomSportName(""); }}><Text style={[styles.optionText, teamSportName === sport && styles.optionTextActive]}>{sport}</Text></TouchableOpacity>)}</View></>}
                        {CUSTOM_SPORT_OPTIONS.has(teamSportName) && <TextInput style={styles.input} value={teamCustomSportName} onChangeText={setTeamCustomSportName} placeholder="競技名を入力" />}
                        <TouchableOpacity style={styles.saveBtn} onPress={handleSaveTeamSport}><Text style={styles.saveBtnText}>スポーツカテゴリを保存</Text></TouchableOpacity>
                      </>
                    )}
                  </View>
                )}
                <View
                  style={[
                    styles.idInfoBox,
                    {
                      marginTop: 15,
                      borderTopWidth: 1,
                      borderTopColor: "#eee",
                      paddingTop: 15,
                    },
                  ]}
                >
                  <Text style={styles.idLabel}>チームID (システム用):</Text>
                  <Text style={styles.idValueSmall}>
                    {activeTeamId || "---"}
                  </Text>
                </View>
                {isTeamCreator && (
                  <View style={styles.ownershipTransferBox}>
                    <Text style={styles.ownershipTransferTitle}>
                      チーム所有権の移管
                    </Text>
                    <Text style={styles.ownershipTransferDescription}>
                      アカウントを削除またはチームから退会する場合は、先に別の管理者へ所有権を移管してください。移管前に連携済みのログイン方法で本人確認を行います。
                    </Text>

                    {ownershipTransferCandidates.length > 0 ? (
                      ownershipTransferCandidates.map((profile) => (
                        <TouchableOpacity
                          key={profile.uid}
                          style={styles.ownershipCandidateBtn}
                          onPress={() =>
                            handleOpenOwnershipTransfer(profile.uid)
                          }
                          disabled={isTransferringOwnership}
                        >
                          <Text style={styles.ownershipCandidateName}>
                            {profile.name || "名称未設定の管理者"}
                          </Text>
                          <Text style={styles.ownershipCandidateAction}>
                            この管理者へ移管
                          </Text>
                        </TouchableOpacity>
                      ))
                    ) : (
                      <>
                        <Text style={styles.ownershipTransferWarning}>
                          移管できる別の管理者がいません。
                          {hasOtherTeamMembers
                            ? "先に部員リストから移管先を管理者へ設定してください。"
                            : "所属者が自分だけの場合は、下のボタンからチームを削除できます。"}
                        </Text>
                        {hasOtherTeamMembers && (
                          <TouchableOpacity
                            style={styles.ownershipAddAdminBtn}
                            onPress={() => {
                              setExpanded((prev) => ({
                                ...prev,
                                teamInfo: false,
                                member: true,
                              }));
                              Alert.alert(
                                "管理者を追加",
                                "部員リストで移管先メンバーの役割を開き、「監督（管理者）」を選択してください。",
                              );
                            }}
                          >
                            <Text style={styles.ownershipAddAdminBtnText}>
                              部員リストで管理者を追加
                            </Text>
                          </TouchableOpacity>
                        )}
                      </>
                    )}
                  </View>
                )}
                {canDeleteTeam && (
                  <View style={styles.teamDeleteBox}>
                    <Text style={styles.teamDeleteWarning}>
                      チーム作成者本人で、所属者が自分だけの場合に限り削除できます。
                    </Text>
                    <TouchableOpacity
                      style={[
                        styles.teamDeleteBtn,
                        isDeletingTeam && { opacity: 0.7 },
                      ]}
                      onPress={handleDeleteTeam}
                      disabled={isDeletingTeam}
                    >
                      {isDeletingTeam ? (
                        <ActivityIndicator color="#fff" />
                      ) : (
                        <Text style={styles.teamDeleteBtnText}>
                          チームを完全に削除
                        </Text>
                      )}
                    </TouchableOpacity>
                  </View>
                )}
              </SectionCard>

              {hasAuthMethod(user, PASSWORD) && <SectionCard
                isExp={expanded.myPassword}
                onToggle={() => toggleSection("myPassword")}
                title="🔑 パスワードの変更"
              >
                <Text style={styles.subText}>
                  セキュリティのため、現在のパスワードを入力してから新しいパスワードを設定してください。
                </Text>

                <Text style={styles.label}>現在のパスワード</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="現在のパスワード"
                    secureTextEntry={!showCurrentPass}
                    value={currentPassword}
                    onChangeText={setCurrentPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowCurrentPass(!showCurrentPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showCurrentPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.label}>新しいパスワード (6文字以上)</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="新しいパスワード"
                    secureTextEntry={!showNewPass}
                    value={newPassword}
                    onChangeText={setNewPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowNewPass(!showNewPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showNewPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.label}>新しいパスワード (確認用)</Text>
                <View style={styles.passwordRow}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="もう一度入力してください"
                    secureTextEntry={!showConfirmPass}
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                  />
                  <TouchableOpacity
                    style={styles.toggleBtn}
                    onPress={() => setShowConfirmPass(!showConfirmPass)}
                  >
                    <Text style={styles.toggleBtnText}>
                      {showConfirmPass ? "隠す" : "表示"}
                    </Text>
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={[
                    styles.saveBtn,
                    { backgroundColor: "#3498db", marginTop: 5 },
                  ]}
                  onPress={handleChangePassword}
                  disabled={isChangingPassword}
                >
                  {isChangingPassword ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.saveBtnText}>パスワードを変更</Text>
                  )}
                </TouchableOpacity>
              </SectionCard>}

              <SectionCard
                isExp={expanded.absence}
                onToggle={() => toggleSection("absence")}
                title="📅 不参加連絡期限"
              >
                <Text style={styles.subText}>
                  1日以上は、予定日から指定した日数だけ前の午前0時に締め切ります。0日は予定の開始時刻を基準に設定できます。
                </Text>
                <Text style={styles.label}>送信を締め切る日数（0～365日）</Text>
                <TextInput
                  style={styles.input}
                  value={absenceDeadlineDraft}
                  onChangeText={setAbsenceDeadlineDraft}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  maxLength={3}
                  editable={absenceDeadlineReady && !isSavingAbsenceDeadline}
                  accessibilityLabel="送信を締め切る日数"
                  placeholder="3"
                />
                {isSameDayAbsenceDeadline && (
                  <>
                    <Text style={styles.label}>
                      予定開始の何時間前に締め切るか（0～{MAX_ABSENCE_DEADLINE_HOURS_BEFORE_START}時間）
                    </Text>
                    <TextInput
                      style={styles.input}
                      value={absenceDeadlineHoursDraft}
                      onChangeText={setAbsenceDeadlineHoursDraft}
                      keyboardType="number-pad"
                      inputMode="numeric"
                      editable={absenceDeadlineReady && !isSavingAbsenceDeadline}
                      accessibilityLabel="予定開始から締切までの時間"
                    />
                    <Text style={styles.subText}>
                      0時間は開始時刻が締切です。終日・開始時刻未設定の予定は当日午前0時に締め切ります。
                    </Text>
                  </>
                )}
                <TouchableOpacity
                  style={[
                    styles.saveBtn,
                    (!absenceDeadlineReady || isSavingAbsenceDeadline || isSavingAbsenceDetails) && { opacity: 0.7 },
                  ]}
                  onPress={handleSaveAbsenceDeadline}
                  disabled={!absenceDeadlineReady || isSavingAbsenceDeadline || isSavingAbsenceDetails}
                >
                  {isSavingAbsenceDeadline ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.saveBtnText}>不参加連絡期限を保存</Text>
                  )}
                </TouchableOpacity>
                <View style={styles.switchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.thresholdLabel}>不参加者詳細を表示</Text>
                    <Text style={styles.switchSubLabel}>
                      オフにすると、不参加者の氏名・コメントは表示されず、件数のみ確認できます。
                    </Text>
                  </View>
                  <Switch
                    value={absenceDetailsVisibleDraft}
                    onValueChange={setAbsenceDetailsVisibleDraft}
                    disabled={isSavingAbsenceDetails || isSavingAbsenceDeadline}
                    trackColor={{ false: "#d9d9d9", true: "#3498db" }}
                  />
                </View>
                <TouchableOpacity
                  style={[
                    styles.saveBtn,
                    { backgroundColor: "#3498db", marginTop: 12 },
                    (isSavingAbsenceDetails || isSavingAbsenceDeadline) && { opacity: 0.7 },
                  ]}
                  onPress={handleSaveAbsenceDetailsVisibility}
                  disabled={isSavingAbsenceDetails || isSavingAbsenceDeadline}
                >
                  {isSavingAbsenceDetails ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.saveBtnText}>不参加者詳細の表示設定を保存</Text>
                  )}
                </TouchableOpacity>
              </SectionCard>

              <SectionCard
                isExp={expanded.videoLink}
                onToggle={() => toggleSection("videoLink")}
                title="🎬 動画設定"
              >
                <View style={styles.switchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.thresholdLabel}>動画リンクを表示</Text>
                    <Text style={styles.switchSubLabel}>
                      監督・管理者・スタッフが動画編集の歯車からリンクをコピーしたり、LINEで送ったりできます。
                    </Text>
                  </View>
                  <Switch
                    accessibilityLabel="動画リンクを表示"
                    value={videoLinkDraft}
                    onValueChange={setVideoLinkDraft}
                    disabled={!videoLinkReady || savingVideoLink}
                    trackColor={{ false: "#d9d9d9", true: "#3498db" }}
                  />
                </View>
                <Text style={styles.subText}>
                  公開設定によってはチーム外の方も視聴できます。オフに戻しても共有済みのリンクは無効になりません。
                </Text>
                <TouchableOpacity
                  style={[styles.saveBtn, { backgroundColor: "#3498db", marginTop: 12 },
                    (!videoLinkReady || savingVideoLink) && { opacity: 0.7 }]}
                  onPress={handleSaveVideoLink}
                  disabled={!videoLinkReady || savingVideoLink}
                >
                  {savingVideoLink ? <ActivityIndicator color="#fff" /> : (
                    <Text style={styles.saveBtnText}>動画リンクの表示設定を保存</Text>
                  )}
                </TouchableOpacity>
              </SectionCard>

              {canManageCalendarSettings && (
                <SectionCard
                  isExp={expanded.calendar}
                  onToggle={() => toggleSection("calendar")}
                  title="📅 カレンダーの開始曜日"
                >
                  <View style={styles.switchRow}>
                    <Text style={[styles.thresholdLabel, { flex: 1 }]}>カレンダーを月曜始まりにする</Text>
                    <Switch
                      accessibilityLabel="カレンダーを月曜始まりにする"
                      value={calendarMondayDraft}
                      onValueChange={(mondayStart) => setCalendarSettingsDraft({ scope: calendarSettingsScope, mondayStart })}
                      disabled={!calendarSettingsReady || isSavingCalendarSettings}
                      trackColor={{ false: "#d9d9d9", true: "#3498db" }}
                    />
                  </View>
                  <Text style={styles.subText}>
                    保存すると、このチームの全メンバーに適用されます。OFFは日曜始まりです。予定の日付や時刻は変わりません。
                  </Text>
                  <TouchableOpacity
                    style={[styles.saveBtn, (!calendarSettingsReady || isSavingCalendarSettings) && { opacity: 0.7 }]}
                    onPress={handleSaveCalendarSettings}
                    disabled={!calendarSettingsReady || isSavingCalendarSettings}
                  >
                    {isSavingCalendarSettings ? <ActivityIndicator color="#fff" />
                      : <Text style={styles.saveBtnText}>カレンダーの開始曜日を保存</Text>}
                  </TouchableOpacity>
                </SectionCard>
              )}

              {isSupervisor && (
                <SectionCard
                  isExp={expanded.dailyReportComments}
                  onToggle={() => toggleSection("dailyReportComments")}
                  title="💬 振り返りの直接コメント"
                >
                  <View style={styles.switchRow}>
                    <Text style={[styles.thresholdLabel, { flex: 1 }]}>直接コメントを有効にする</Text>
                    <Switch
                      accessibilityLabel="振り返りの直接コメントを有効にする"
                      value={dailyReportCommentsDraft}
                      onValueChange={setDailyReportCommentsDraft}
                      disabled={!dailyReportCommentSettingsReady || isSavingDailyReportComments}
                      trackColor={{ false: "#d9d9d9", true: "#3498db" }}
                    />
                  </View>
                  <Text style={styles.subText}>
                    初期設定はOFFです。OFF中は新規コメント送信と通報用の証拠コピーを停止します。既存コメントの閲覧・通報は可能で、通報理由などの受付情報は保存されます。
                  </Text>
                  <Text style={styles.subText}>
                    ON中は、通報時にコメントと会話部分を証拠として保存し、通報後の関連変更を追跡します。調査・安全対応のため運営が確認し、必要な範囲で情報を開示する場合があります。保存済みの証拠はOFFにしても保持期限に従って保管します。
                  </Text>
                  <TouchableOpacity
                    style={[styles.saveBtn, (!dailyReportCommentSettingsReady || isSavingDailyReportComments) && { opacity: 0.7 }]}
                    onPress={handleSaveDailyReportComments}
                    disabled={!dailyReportCommentSettingsReady || isSavingDailyReportComments}
                  >
                    {isSavingDailyReportComments ? <ActivityIndicator color="#fff" />
                      : <Text style={styles.saveBtnText}>直接コメント設定を保存</Text>}
                  </TouchableOpacity>
                </SectionCard>
              )}

              {isSupervisor && (
                <SectionCard isExp={expanded.tacticalPlayers} onToggle={() => toggleSection("tacticalPlayers")}
                  title="戦術ノートの動画で質問">
                  <View style={styles.switchRow}>
                    <Text style={[styles.thresholdLabel, { flex: 1 }]}>戦術ノートで選手同士のやり取りを許可</Text>
                    <Switch accessibilityLabel="戦術ノートで選手同士のやり取りを許可"
                      value={tacticalPlayerConversationsEnabled} onValueChange={handleTacticalPlayerChange}
                      disabled={!tacticalPlayerSettingsReady || membershipBatchPending || savingTacticalPlayers === calendarSettingsScope}
                      trackColor={{ false: "#d9d9d9", true: "#3498db" }} />
                  </View>
                  <Text style={styles.subText}>OFFの間、選手同士は過去の会話を閲覧できます。先生への質問と返信は引き続き使えます。</Text>
                  {savingTacticalPlayers === calendarSettingsScope && <Text style={styles.subText}>設定を保存中…</Text>}
                </SectionCard>
              )}

              <SectionCard
                isExp={expanded.alert}
                onToggle={() => toggleSection("alert")}
                title="🚨 メディカル・アラート基準"
              >
                <Text style={styles.subText}>
                  コンディション一覧で「注意(黄)」「危険(赤)」になる数値を設定します。
                </Text>
                <MedicalSafetyNotice variant="threshold" />
                <ThresholdSelector
                  label="疲労度「注意」の基準 (5段階中)"
                  value={alertThresholds.fatigueWarning}
                  min={1}
                  max={alertThresholds.fatigueDanger - 1}
                  onChange={(v) =>
                    setAlertThresholds({
                      ...alertThresholds,
                      fatigueWarning: v,
                    })
                  }
                />
                <ThresholdSelector
                  label="疲労度「危険」の基準 (5段階中)"
                  value={alertThresholds.fatigueDanger}
                  min={alertThresholds.fatigueWarning + 1}
                  max={MEDICAL_SCALE_MAX}
                  onChange={(v) =>
                    setAlertThresholds({ ...alertThresholds, fatigueDanger: v })
                  }
                />
                <ThresholdSelector
                  label="痛み「危険」の基準 (5段階中)"
                  value={alertThresholds.painDanger}
                  min={1}
                  max={MEDICAL_SCALE_MAX}
                  onChange={(v) =>
                    setAlertThresholds({ ...alertThresholds, painDanger: v })
                  }
                />
                <View style={styles.switchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.thresholdLabel}>
                      連続悪化の「自動昇格」
                    </Text>
                    <Text style={styles.switchSubLabel}>
                      前回の記録より疲労・痛みが悪化している場合、自動的に「危険」として通知します。
                    </Text>
                  </View>
                  <Switch
                    value={alertThresholds.autoEscalate}
                    onValueChange={(v) =>
                      setAlertThresholds({
                        ...alertThresholds,
                        autoEscalate: v,
                      })
                    }
                    trackColor={{ false: "#d9d9d9", true: "#e74c3c" }}
                  />
                </View>
              </SectionCard>

              <SectionCard
                isExp={expanded.member}
                onToggle={() => toggleSection("member")}
                title="👥 部員リスト・権限・担当管理"
              >
                <GuideHelpLink topic="permissions" />
                <Text>在籍メンバー：{sortedMembers.length}人</Text>
                <TouchableOpacity style={styles.cancelBtn} accessibilityRole="button" accessibilityLabel="部員リストを最新の状態に更新"
                  disabled={isRefreshingMembers || !setClubMembers || !setUserProfiles} onPress={handleRefreshMembers}>
                  <Text>{isRefreshingMembers ? "更新中…" : "一覧を更新"}</Text>
                </TouchableOpacity>
                {!!memberRefreshMessage && <Text accessibilityRole="alert">{memberRefreshMessage}</Text>}
                <Text
                  style={[
                    styles.hintText,
                    { marginBottom: 10, textAlign: "center", color: "#e67e22" },
                  ]}
                >
                  ※部員は招待コードを使用してログインすると自動的に追加されます。
                </Text>

                <View style={styles.memberList}>
                  {/* ★ 修正：並び替えた sortedMembers を使って表示する */}
                  {sortedMembers.map((name) => {
                    const profile = userProfiles[name] || {};
                    const displayName = profile.name || name;
                    const memberRole = profile.role || "member";
                    const roleData =
                      roleConfig[memberRole] || roleConfig.member;
                    const assignedStaff = profile.assignedStaff || "未設定";
                    const staffScope = profile.staffScope || "all";
                    const canUploadVideos = Boolean(profile.canUploadVideos);
                    const canEditTags = Boolean(profile.canEditTags);
                    const canEditCalendar = Boolean(profile.canEditCalendar);
                    const canPostTacticalNotes = Boolean(profile.canPostTacticalNotes);

                    return (
                      <View key={profile.uid || name} style={styles.memberItem}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.memberName}>{displayName}</Text>
                          <TouchableOpacity
                            onPress={() => handleDeleteMember(profile.uid)}
                          >
                            <Text style={styles.deleteText}>
                              {profile.uid === auth.currentUser?.uid ? "退会" : "除外"}
                            </Text>
                          </TouchableOpacity>
                        </View>

                        <View style={{ alignItems: "flex-end" }}>
                          <TouchableOpacity
                            style={[
                              styles.roleBadge,
                              {
                                backgroundColor: roleData.bg,
                                borderColor: roleData.color,
                                marginBottom: 6,
                              },
                            ]}
                            onPress={() => handleOpenRoleModal(profile.uid)}
                          >
                            <Text
                              style={[
                                styles.roleBadgeText,
                                { color: roleData.color },
                              ]}
                            >
                              {roleData.label} ▾
                            </Text>
                          </TouchableOpacity>

                          {(memberRole === "member" ||
                            memberRole === "captain") && (
                            <TouchableOpacity
                              style={styles.subSettingBadge}
                              onPress={() => handleOpenMemberGrade(profile)}
                              accessibilityLabel={`${displayName}の学年・グループを設定`}
                            >
                              <Text style={styles.subSettingText}>学年・グループ: {memberGrades(profile).join(" / ") || "未設定"} ▾</Text>
                            </TouchableOpacity>
                          )}

                          {(memberRole === "member" ||
                            memberRole === "captain") && (
                            <TouchableOpacity
                              style={styles.subSettingBadge}
                              onPress={() => handleOpenAssignStaffModal(profile.uid)}
                            >
                              <Text style={styles.subSettingText}>
                                担当: {assignedStaff} ▾
                              </Text>
                            </TouchableOpacity>
                          )}

                          {memberRole === "staff" && (
                            <TouchableOpacity
                              style={styles.subSettingBadge}
                              onPress={() => handleOpenStaffScopeModal(profile.uid)}
                            >
                              <Text style={styles.subSettingText}>
                                閲覧:{" "}
                                {staffScope === "all" ? "全体" : "担当のみ"} ▾
                              </Text>
                            </TouchableOpacity>
                          )}

                          {memberRole === "guardian" && (
                            <TouchableOpacity
                              style={[styles.subSettingBadge, { maxWidth: 210 }]}
                              onPress={() => openGuardianChildren(profile)}
                              accessibilityLabel={`${displayName}の子供を設定`}
                            >
                              <Text style={styles.subSettingText} numberOfLines={2}>
                                子供: {[...childCandidates.filter((child) => (profile.childUids || []).includes(child.uid)).map((child) => child.name),
                                  ...(profile.manualChildren || []).map((child) => `${child.name}（未登録）`)].join("、") || "未設定"} ▾
                              </Text>
                            </TouchableOpacity>
                          )}

                          {memberRole === "member" && canManageMemberVideoPermissions && (
                            <TouchableOpacity
                              style={[styles.subSettingBadge, canPostTacticalNotes && styles.subSettingBadgeActive]}
                              onPress={() => handleToggleMemberVideoPermission(profile.uid, "canPostTacticalNotes", !canPostTacticalNotes)}
                            >
                              <Text style={[styles.subSettingText, canPostTacticalNotes && styles.subSettingTextActive]}>
                                戦術ノート投稿: {canPostTacticalNotes ? "ON" : "OFF"}
                              </Text>
                            </TouchableOpacity>
                          )}
                          {["guardian", "member"].includes(memberRole) && (
                            <>
                              <TouchableOpacity
                                style={[
                                  styles.subSettingBadge,
                                  canUploadVideos && styles.subSettingBadgeActive,
                                  !canManageMemberVideoPermissions && { opacity: 0.45 },
                                ]}
                                disabled={!canManageMemberVideoPermissions}
                                onPress={() =>
                                  handleToggleMemberVideoPermission(
                                    profile.uid,
                                    "canUploadVideos",
                                    !canUploadVideos,
                                  )
                                }
                              >
                                <Text
                                  style={[
                                    styles.subSettingText,
                                    canUploadVideos && styles.subSettingTextActive,
                                  ]}
                                >
                                  動画追加: {canUploadVideos ? "ON" : "OFF"}
                                </Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[
                                  styles.subSettingBadge,
                                  canEditTags && styles.subSettingBadgeActive,
                                  !canManageMemberVideoPermissions && { opacity: 0.45 },
                                ]}
                                disabled={!canManageMemberVideoPermissions}
                                onPress={() =>
                                  handleToggleMemberVideoPermission(
                                    profile.uid,
                                    "canEditTags",
                                    !canEditTags,
                                  )
                                }
                              >
                                <Text
                                  style={[
                                    styles.subSettingText,
                                    canEditTags && styles.subSettingTextActive,
                                  ]}
                                >
                                  タグ編集: {canEditTags ? "ON" : "OFF"}
                                </Text>
                              </TouchableOpacity>
                              {memberRole === "member" && (
                                <TouchableOpacity
                                  style={[
                                    styles.subSettingBadge,
                                    canEditCalendar && styles.subSettingBadgeActive,
                                    !canManageMemberVideoPermissions && { opacity: 0.45 },
                                  ]}
                                  disabled={!canManageMemberVideoPermissions}
                                  onPress={() =>
                                    handleToggleMemberVideoPermission(
                                      profile.uid,
                                      "canEditCalendar",
                                      !canEditCalendar,
                                    )
                                  }
                                >
                                  <Text
                                    style={[
                                      styles.subSettingText,
                                      canEditCalendar && styles.subSettingTextActive,
                                    ]}
                                  >
                                    カレンダー編集: {canEditCalendar ? "ON" : "OFF"}
                                  </Text>
                                </TouchableOpacity>
                              )}
                            </>
                          )}
                        </View>
                      </View>
                    );
                  })}
                  {sortedMembers.length === 0 && (
                    <Text style={styles.emptyText}>
                      登録されている部員がいません。
                    </Text>
                  )}
                  <TouchableOpacity style={[styles.memberItem, { borderBottomWidth: 0 }]} accessibilityRole="button"
                    accessibilityLabel="OB・OG一覧を開く" onPress={() => setShowAlumniArchive(true)}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.memberName}>OB・OG</Text>
                      <Text style={{ fontSize: 12, color: "#666" }}>卒業生の一覧を表示</Text>
                    </View>
                    <Text style={{ fontSize: 22, color: "#0077cc" }}>›</Text>
                  </TouchableOpacity>
                </View>
              </SectionCard>

              <SectionCard
                isExp={expanded.grade}
                onToggle={() => toggleSection("grade")}
                title="🎓 学年・グループ管理"
              >
                <View style={styles.addMemberRow}>
                  <TextInput
                    style={styles.inputFlex}
                    placeholder="例: 1年生、Aチーム"
                    value={newGradeName}
                    onChangeText={setNewGradeName}
                  />
                  <TouchableOpacity
                    style={[
                      styles.addMemberBtn,
                      { backgroundColor: "#f39c12" },
                    ]}
                    disabled={isGradeOrderBusy || membershipBatchPending}
                    onPress={() =>
                      handleAddTeamArrayItem(
                        "grades",
                        newGradeName,
                        setNewGradeName,
                      )
                    }
                  >
                    <Text style={styles.addMemberBtnText}>追加</Text>
                  </TouchableOpacity>
                </View>
                <GradeOrderList key={gradeOrderScope} grades={grades} menuStyles={styles}
                  disabled={!isStaffOrAbove || membershipBatchPending} onReorder={handleReorderGrades}
                  scrollRef={settingsScrollRef} scrollStateRef={gradeScrollState}
                  onDraggingChange={setIsGradeDragging} onBusyChange={setIsGradeOrderBusy}
                  onEdit={group => { if (!isGradeOrderBusy && !membershipBatchPending) setMembershipEditor({ group }); }}
                  onDelete={group => { if (!isGradeOrderBusy && !membershipBatchPending) handleDeleteTeamArrayItem("grades", group, "学年・グループ"); }} />
              </SectionCard>

              <SectionCard
                isExp={expanded.position}
                onToggle={() => toggleSection("position")}
                title="⚾ ポジション・役割管理"
              >
                <View style={styles.addMemberRow}>
                  <TextInput
                    style={styles.inputFlex}
                    placeholder="例: FW、マネ"
                    value={newPositionName}
                    onChangeText={setNewPositionName}
                  />
                  <TouchableOpacity
                    style={[
                      styles.addMemberBtn,
                      { backgroundColor: "#e67e22" },
                    ]}
                    onPress={() =>
                      handleAddTeamArrayItem(
                        "positions",
                        newPositionName,
                        setNewPositionName,
                      )
                    }
                  >
                    <Text style={styles.addMemberBtnText}>追加</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.memberList}>
                  {positions.map((p) => (
                    <View key={p} style={styles.memberItem}>
                      <Text style={styles.memberName}>{p}</Text>
                      <TouchableOpacity
                        onPress={() =>
                          handleDeleteTeamArrayItem(
                            "positions",
                            p,
                            "ポジション",
                          )
                        }
                      >
                        <Text style={styles.deleteText}>削除</Text>
                      </TouchableOpacity>
                    </View>
                  ))}
                  {positions.length === 0 && (
                    <Text style={styles.emptyText}>登録がありません</Text>
                  )}
                </View>
              </SectionCard>
            </>
          )}

          <SectionCard
            isExp={expanded.notifications}
            onToggle={() => toggleSection("notifications")}
            title="🔔 プッシュ通知"
          >
            <GuideHelpLink topic="notifications" />
            <Text style={styles.subText}>
              通知する項目とチームを選択できます。OFFにした通知は、通知センターと未読件数にも表示されません。ONに戻すと履歴を再表示できます。
            </Text>
            <TouchableOpacity
              style={styles.saveBtn}
              onPress={() => navigation.navigate("NotificationSettings")}
            >
              <Text style={styles.saveBtnText}>通知設定を開く</Text>
            </TouchableOpacity>
          </SectionCard>

          {INTERSTITIAL_ADS_ENABLED && canViewAdDiagnostics && Platform.OS !== "web" && <InterstitialSettingsPanel key={adMembershipKey} />}
          <TouchableOpacity style={styles.saveBtn} onPress={() => navigation.navigate("OperatorGuidanceInbox")}>
            <Text style={styles.saveBtnText}>運営とのやり取り</Text>
          </TouchableOpacity>

          {canSendGuidance && <View>
            <TouchableOpacity style={styles.saveBtn} onPress={() => navigation.navigate("OperatorGuidance", { mode: "send" })}>
              <Text style={styles.saveBtnText}>ご案内を送信</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveBtn} onPress={() => navigation.navigate("OperatorGuidance", { mode: "history" })}>
              <Text style={styles.saveBtnText}>送信履歴</Text>
            </TouchableOpacity>
          </View>}

          <SectionCard
            isExp={expanded.blockedUsers}
            onToggle={() => toggleSection("blockedUsers")}
            title={`🚫 ブロック中のユーザー（${blockedUsersDetails.length}）`}
          >
            <Text style={styles.subText}>
              ブロック中のユーザーによる投稿、返信、メンション通知、日報コメントは表示されません。ブロック設定は所属チームを切り替えても維持されます。
            </Text>
            {blockedUsersDetails.length === 0 ? (
              <Text style={styles.emptyText}>ブロック中のユーザーはいません</Text>
            ) : (
              blockedUsersDetails.map((blockedUser) => (
                <View key={blockedUser.uid} style={styles.safetyListItem}>
                  <Text style={styles.safetyListTitle}>{blockedUser.name}</Text>
                  <TouchableOpacity
                    style={styles.safetyActionButton}
                    onPress={() => handleUnblockUser(blockedUser)}
                    disabled={isUpdatingSafetySetting}
                  >
                    <Text style={styles.safetyActionButtonText}>解除</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}
          </SectionCard>

          {isStaffOrAbove && (
            <SectionCard
              isExp={expanded.moderatedContent}
              onToggle={() => toggleSection("moderatedContent")}
              title={`🛡️ 非表示コンテンツ管理（${hiddenContentItems.length}）`}
            >
              <Text style={styles.subText}>
                安全対応として非表示にした投稿・返信です。内容を確認し、問題が解消した場合だけ再表示してください。
              </Text>
              {hiddenContentItems.length === 0 ? (
                <Text style={styles.emptyText}>非表示コンテンツはありません</Text>
              ) : (
                hiddenContentItems.map((item) => (
                  <View key={item.key} style={styles.moderatedContentItem}>
                    <Text style={styles.safetyListTitle}>
                      {item.type === "reply" ? "返信" : "投稿"}・{item.author}
                    </Text>
                    <Text style={styles.moderatedContentText} numberOfLines={3}>
                      {item.content}
                    </Text>
                    <Text style={styles.moderatedContentReason}>
                      理由：{item.reason}
                    </Text>
                    <TouchableOpacity
                      style={styles.restoreContentButton}
                      onPress={() => handleRestoreModeratedContent(item)}
                      disabled={isUpdatingSafetySetting}
                    >
                      <Text style={styles.restoreContentButtonText}>再表示</Text>
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </SectionCard>
          )}

          {canViewFirestoreDiagnostics && (
            <SectionCard
              isExp={isFirestoreDiagnosticsExpanded}
              onToggle={() => {
                if (!isFirestoreDiagnosticsExpanded) refreshFirestoreDiagnostics();
                setIsFirestoreDiagnosticsExpanded((value) => !value);
              }}
              title="Firestore購読の計測（開発用）"
            >
              <Text style={styles.subText}>
                起動後の累計です。更新ボタンで現在値を確認できます。
                再起動するとリセットされます。個人情報・文書内容は記録せず、外部へ送信しません。
                計測値はFirestoreの課金読取り数とは一致しません。
              </Text>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={refreshFirestoreDiagnostics}
                accessibilityRole="button"
              >
                <Text style={styles.saveBtnText}>計測結果を更新</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={copyFirestoreDiagnostics}
                accessibilityRole="button"
              >
                <Text style={styles.saveBtnText}>計測結果をコピー</Text>
              </TouchableOpacity>
              <Text selectable style={styles.adDiagnosticsText}>
                {firestoreDiagnosticsText}
              </Text>
            </SectionCard>
          )}

          {Platform.OS !== "web" && canViewAdDiagnostics && diagnostics && (
            <SectionCard
              isExp={isAdDiagnosticsExpanded}
              onToggle={() => setIsAdDiagnosticsExpanded((value) => !value)}
              title="広告の診断情報"
            >
              <Text style={styles.subText}>
                広告が表示されないときに、状態をコピーして相談先へ共有できます。
                現在の広告設定の情報を表示し、アカウント・チームの切り替えや再起動で履歴はリセットされます。
                広告IDや個人情報は含みません。
              </Text>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={copyAdDiagnostics}
                accessibilityRole="button"
              >
                <Text style={styles.saveBtnText}>診断情報をコピー</Text>
              </TouchableOpacity>
              <Text selectable style={styles.adDiagnosticsText}>
                {adDiagnosticsText}
              </Text>
            </SectionCard>
          )}

          <View style={styles.legalContainer}>
            <Text style={styles.legalTitle}>法務・サポート</Text>
            {privacyOptionsRequired && (
              <TouchableOpacity
                style={styles.legalButton}
                onPress={() => {
                  void showPrivacyOptions().catch(() => {
                    Alert.alert("広告のプライバシー設定", "設定を開けませんでした。時間をおいてもう一度お試しください。");
                  });
                }}
                accessibilityRole="button"
              >
                <Text style={styles.legalButtonText}>広告のプライバシー設定</Text>
                <Text style={styles.legalButtonArrow}>›</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.legalButton}
              onPress={() => setIsSupportModalVisible(true)}
            >
              <Text style={styles.legalButtonText}>運営への相談窓口</Text>
              <Text style={styles.legalButtonArrow}>›</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.legalButton}
              onPress={() =>
                openExternalPage(SMARTBUKATSU_TERMS_URL, "利用規約")
              }
            >
              <Text style={styles.legalButtonText}>利用規約</Text>
              <Text style={styles.legalButtonArrow}>›</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.legalButton}
              onPress={() =>
                openExternalPage(
                  SMARTBUKATSU_PRIVACY_URL,
                  "プライバシーポリシー",
                )
              }
            >
              <Text style={styles.legalButtonText}>プライバシーポリシー</Text>
              <Text style={styles.legalButtonArrow}>›</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.legalButton, styles.legalButtonLast]}
              onPress={() =>
                openExternalPage(SMARTBUKATSU_SUPPORT_URL, "お問い合わせ")
              }
            >
              <Text style={styles.legalButtonText}>Webお問い合わせ</Text>
              <Text style={styles.legalButtonArrow}>›</Text>
            </TouchableOpacity>
          </View>

          <LoginMethods key={user?.uid} user={user} />
          <View style={styles.logoutContainer}>
            <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
              <Text style={styles.logoutBtnText}>🚪 ログアウト</Text>
            </TouchableOpacity>
          </View>

          <View style={{ height: 100 }} />
        </ScrollView>
      </KeyboardAvoidingView>

      {/* ========================================== */}
      {/* ▼ モーダル群 */}
      {/* ========================================== */}
      <Modal
        visible={Boolean(selectedGradeMemberUid)}
        transparent
        animationType="fade"
        onRequestClose={() => { if (!isSavingMemberGrade) setSelectedGradeMemberUid(null); }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContent, { maxHeight: "85%" }]}>
            <Text style={styles.modalTitle}>
              {getMemberProfileByUid(selectedGradeMemberUid).name || "部員"} の学年・グループを設定（複数選択可）
            </Text>
            <ScrollView>
              <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 15 }}>
                {[...new Set([...grades, ...editingMemberGrades])].map((grade) => {
                  const selected = editingMemberGrades.includes(grade);
                  return (
                    <TouchableOpacity key={grade}
                      style={[styles.optionBtn, selected && styles.optionBtnActive]}
                      accessibilityRole="checkbox" accessibilityState={{ checked: selected }}
                      disabled={isSavingMemberGrade}
                      onPress={() => setEditingMemberGrades((previous) => previous.includes(grade)
                        ? previous.filter((value) => value !== grade) : [...previous, grade])}>
                      <Text style={[styles.optionText, selected && styles.optionTextActive]}>
                        {grade}{grades.includes(grade) ? "" : "（削除済み）"}{selected ? " ✓" : ""}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              {grades.length === 0 && <Text style={styles.emptyText}>学年・グループ管理で学年・グループを登録してください。</Text>}
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditingMemberGrades([])} disabled={isSavingMemberGrade}>
                <Text style={styles.cancelBtnText}>学年・グループを未設定にする</Text>
              </TouchableOpacity>
            </ScrollView>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSaveMemberGrade} disabled={isSavingMemberGrade}>
              <Text style={styles.saveBtnText}>{isSavingMemberGrade ? "保存中..." : "学年・グループを保存"}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelBtn} onPress={() => setSelectedGradeMemberUid(null)} disabled={isSavingMemberGrade}>
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <Modal
        visible={isOwnershipTransferModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!isTransferringOwnership) {
            setIsOwnershipTransferModalVisible(false);
            setOwnershipTransferPassword("");
          }
        }}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>チーム所有権を移管</Text>
            <Text style={styles.ownershipModalDescription}>
              移管先：
              {getOwnershipTargetProfile(selectedOwnershipTargetUid).name ||
                "選択した管理者"}
            </Text>
            <AccountReauthenticationFields methods={ownershipMethods} method={ownershipMethod} setMethod={setOwnershipMethod}
              password={ownershipTransferPassword} setPassword={setOwnershipTransferPassword} busy={isTransferringOwnership} />
            <TouchableOpacity
              style={[
                styles.ownershipConfirmBtn,
                isTransferringOwnership && { opacity: 0.7 },
              ]}
              onPress={handleConfirmOwnershipTransfer}
              disabled={isTransferringOwnership || !ownershipMethods.includes(ownershipMethod)}
            >
              {isTransferringOwnership ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.ownershipConfirmBtnText}>
                  本人確認して移管手続きへ
                </Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => {
                setIsOwnershipTransferModalVisible(false);
                setOwnershipTransferPassword("");
              }}
              disabled={isTransferringOwnership}
            >
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {isStaffOrAbove && membershipEditor && <MembershipManagementModal key={`${activeTeamId}:${membershipEditor.group || membershipEditor.memberUid}`} teamId={activeTeamId} {...membershipEditor} profiles={userProfiles} menuStyles={styles} onClose={() => setMembershipEditor(null)} />}
      {isStaffOrAbove && showAlumniArchive && <AlumniArchiveModal key={activeTeamId} teamId={activeTeamId} menuStyles={styles} onClose={() => setShowAlumniArchive(false)} />}

      <Modal
        visible={isRoleModalVisible}
        transparent={true}
        animationType="fade"
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>
              {selectedMemberName} の権限を変更
            </Text>

            {canPromoteSelectedMemberToSupervisor &&
              !["owner", "admin"].includes(
                selectedMemberProfile.role,
              ) && (
                <TouchableOpacity
                  style={styles.roleSelectBtn}
                  onPress={() => handleChangeRole("admin")}
                  disabled={isChangingMemberRole}
                >
                  <Text style={styles.roleSelectTitle}>
                    🛡️ 監督（管理者）
                  </Text>
                  <Text style={styles.roleSelectDesc}>
                    チーム作成者は移管先となる管理者を追加できます。他に監督がいない場合は、スタッフ本人も選択できます。
                  </Text>
                </TouchableOpacity>
              )}

            {isStaffOrAbove && (
              <TouchableOpacity
                style={[
                  styles.roleSelectBtn,
                  selectedMemberProfile.role === "staff" &&
                    styles.roleSelectBtnActive,
                ]}
                onPress={() => handleChangeRole("staff")}
              >
                <Text style={styles.roleSelectTitle}>🎓 スタッフ</Text>
                <Text style={styles.roleSelectDesc}>
                  監督と同等の権限を持ちます。メディカル管理やプロジェクトの消去が可能です。
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={[
                styles.roleSelectBtn,
                selectedMemberProfile.role === "captain" &&
                  styles.roleSelectBtnActive,
              ]}
              onPress={() => handleChangeRole("captain")}
            >
              <Text style={styles.roleSelectTitle}>⭐ キャプテン</Text>
              <Text style={styles.roleSelectDesc}>
                プロジェクトの作成や消去、全体への連絡が可能です。他メンバーのメディカルは見られません。
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.roleSelectBtn,
                selectedMemberProfile.role === "guardian" &&
                  styles.roleSelectBtnActive,
              ]}
              onPress={() => handleChangeRole("guardian")}
            >
              <Text style={styles.roleSelectTitle}>保護者</Text>
              <Text style={styles.roleSelectDesc}>
                18歳以上の保護者に付与してください。
                カレンダー・動画の閲覧と、設定された子供の不参加連絡ができます。個別許可時だけ動画追加・タグ編集ができます。
              </Text>
            </TouchableOpacity>

            {["member", "captain"].includes(selectedMemberProfile.role) && <TouchableOpacity style={styles.roleSelectBtn} onPress={() => handleChangeRole("alumni")}><Text style={styles.roleSelectTitle}>OB・OG</Text><Text style={styles.roleSelectDesc}>卒業年度・保護者の扱いを確認し、卒業生アーカイブへ移します。</Text></TouchableOpacity>}

            <TouchableOpacity
              style={[
                styles.roleSelectBtn,
                (selectedMemberProfile.role === "member" ||
                  !selectedMemberProfile.role) &&
                  styles.roleSelectBtnActive,
              ]}
              onPress={() => handleChangeRole("member")}
            >
              <Text style={styles.roleSelectTitle}>👤 一般部員</Text>
              <Text style={styles.roleSelectDesc}>
                プロジェクトの閲覧やタグ付け、自身のメディカル入力のみが可能です。
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => {
                setIsRoleModalVisible(false);
                setSelectedMemberForRole(null);
              }}
              disabled={isChangingMemberRole}
            >
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={selectedGuardianUid !== null} transparent animationType="fade"
        onRequestClose={() => { if (!isSavingGuardianChildren) setSelectedGuardianUid(null); }}>
        <View style={styles.modalOverlay}>
          <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={[styles.modalContent, { maxHeight: "90%" }]}>
            <Text style={styles.modalTitle}>{getMemberProfileByUid(selectedGuardianUid).name || "保護者"} の子供を設定</Text>
            <Text style={styles.hintText}>登録済みの部員と、手入力した未登録の子供から複数選択できます。父母には同じ子供を選択してください。すべて外して保存すると紐づけを解除します。</Text>
            <ScrollView style={{ maxHeight: 350, marginVertical: 15 }} keyboardShouldPersistTaps="handled">
              <Text style={styles.label}>登録済みの部員</Text>
              {childCandidates.length === 0 ? <Text style={styles.emptyText}>選択できるメンバーがいません</Text> : childCandidates.map((child) => {
                const checked = guardianChildrenDraft.includes(child.uid);
                return <TouchableOpacity key={child.uid}
                  style={[styles.optionBtnFull, checked && styles.roleSelectBtnActive]}
                  accessibilityRole="checkbox" accessibilityState={{ checked, disabled: isSavingGuardianChildren }}
                  accessibilityLabel={`${child.name}を子供に設定`}
                  disabled={isSavingGuardianChildren}
                  onPress={() => setGuardianChildrenDraft((previous) => previous.includes(child.uid) ? previous.filter((uid) => uid !== child.uid) : [...previous, child.uid])}>
                  <Text style={styles.optionTextFull}>{checked ? "☑" : "☐"} {child.name}（{roleConfig[child.role].label}）</Text>
                </TouchableOpacity>;
              })}
              <Text style={styles.label}>未登録の子供</Text>
              {!manualChildCatalogReady && <Text style={styles.hintText}>{manualChildCatalogError ? "候補を読み込めませんでした。画面を開き直してください。" : "候補を読み込み中…"}</Text>}
              {manualChildOptions.map((child) => {
                const checked = manualChildIdsDraft.includes(child.id);
                return <TouchableOpacity key={child.id}
                  style={[styles.optionBtnFull, checked && styles.roleSelectBtnActive]}
                  accessibilityRole="checkbox" accessibilityState={{ checked, disabled: isSavingGuardianChildren }}
                  accessibilityLabel={`${child.name}（未登録）を子供に設定`}
                  disabled={isSavingGuardianChildren || !manualChildCatalogReady}
                  onPress={() => setManualChildIdsDraft((previous) => previous.includes(child.id) ? previous.filter((id) => id !== child.id) : [...previous, child.id])}>
                  <Text style={styles.optionTextFull}>{checked ? "☑" : "☐"} {child.name}（{newManualChildrenDraft.some((draft) => draft.id === child.id) ? "新規・未保存" : "未登録"}）</Text>
                </TouchableOpacity>;
              })}
              <Text style={styles.label}>未登録の子供を追加</Text>
              <Text style={styles.hintText}>部員一覧・人数には追加されず、欠席連絡の対象として使用します。名前の追加と選択内容は、下の「子供の設定を保存」で確定します。</Text>
              <TextInput style={styles.input} placeholder="子供の名前" accessibilityLabel="未登録の子供の名前"
                value={manualChildName} onChangeText={setManualChildName} maxLength={100}
                editable={!isSavingGuardianChildren && manualChildCatalogReady} />
              {manualChildName.trim() && manualChildOptions.some((child) => child.name === manualChildName.trim()) ?
                <Text style={styles.hintText}>同じ名前の登録があります。同じ子供なら一覧から選択してください。別の子供なら追加できます。</Text> : null}
              <TouchableOpacity style={styles.optionBtnFull} onPress={addManualChild}
                disabled={isSavingGuardianChildren || !manualChildCatalogReady || !manualChildName.trim()}>
                <Text style={styles.optionTextFull}>名前を追加</Text>
              </TouchableOpacity>
            </ScrollView>
            <TouchableOpacity style={styles.optionBtnFull} onPress={saveGuardianChildren} disabled={isSavingGuardianChildren || !manualChildCatalogReady}>
              <Text style={styles.optionTextFull}>{isSavingGuardianChildren ? "保存中…" : "子供の設定を保存"}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelBtn} onPress={() => setSelectedGuardianUid(null)} disabled={isSavingGuardianChildren}>
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      <Modal
        visible={isAssignStaffModalVisible}
        transparent
        animationType="fade"
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>
              {selectedMemberForAssignProfile.name || "対象メンバー"} の担当スタッフを設定
            </Text>
            <ScrollView style={{ maxHeight: 200, marginBottom: 15 }}>
              <TouchableOpacity
                style={styles.optionBtnFull}
                onPress={() => handleAssignStaff(null)}
              >
                <Text style={styles.optionTextFull}>未設定にする</Text>
              </TouchableOpacity>
              {staffList.length === 0 ? (
                <Text style={styles.emptyText}>
                  スタッフ権限のメンバーがいません
                </Text>
              ) : (
                staffList.map((staff) => (
                  <TouchableOpacity
                    key={userProfiles[staff]?.uid || staff}
                    style={styles.optionBtnFull}
                    onPress={() => handleAssignStaff(userProfiles[staff]?.uid)}
                  >
                    <Text style={styles.optionTextFull}>
                      {userProfiles[staff]?.name || staff}
                    </Text>
                  </TouchableOpacity>
                ))
              )}
            </ScrollView>
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => setIsAssignStaffModalVisible(false)}
            >
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={isStaffScopeModalVisible}
        transparent
        animationType="fade"
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>
              {selectedStaffForScopeProfile.name || "対象スタッフ"} の閲覧範囲を設定
            </Text>
            <Text style={styles.settingHint}>
              日記やメディカル情報をどこまで閲覧できるか設定します。
            </Text>

            <TouchableOpacity
              style={[
                styles.roleSelectBtn,
                (selectedStaffForScopeProfile.staffScope === "all" ||
                  !selectedStaffForScopeProfile.staffScope) &&
                  styles.roleSelectBtnActive,
              ]}
              onPress={() => handleStaffScope("all")}
            >
              <Text style={styles.roleSelectTitle}>
                👀 全体閲覧 (Head Coach)
              </Text>
              <Text style={styles.roleSelectDesc}>
                すべての部員の記録を閲覧できます。
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.roleSelectBtn,
                selectedStaffForScopeProfile.staffScope ===
                  "assigned" && styles.roleSelectBtnActive,
              ]}
              onPress={() => handleStaffScope("assigned")}
            >
              <Text style={styles.roleSelectTitle}>
                👤 担当のみ (Assistant)
              </Text>
              <Text style={styles.roleSelectDesc}>
                自分が担当に設定されている部員の記録のみ閲覧できます。
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => setIsStaffScopeModalVisible(false)}
            >
              <Text style={styles.cancelBtnText}>キャンセル</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={isSupportModalVisible}
        transparent
        animationType="fade"
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <View style={[styles.modalContent, { maxHeight: "90%" }]}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>運営への相談窓口</Text>
              <Text style={styles.supportHelpText}>
                相談内容は運営だけが確認する非公開の受付領域へ送信されます。
              </Text>

              <Text style={styles.supportLabel}>相談種別</Text>
              {SUPPORT_REQUEST_CATEGORIES.map((category) => (
                <TouchableOpacity
                  key={category.value}
                  style={[
                    styles.supportCategoryBtn,
                    supportCategory === category.value &&
                      styles.supportCategoryBtnActive,
                  ]}
                  onPress={() => setSupportCategory(category.value)}
                  disabled={isSubmittingSupport}
                >
                  <Text style={styles.supportCategoryText}>
                    {category.label}
                  </Text>
                </TouchableOpacity>
              ))}

              <Text style={styles.supportLabel}>内容</Text>
              <TextInput
                style={styles.supportDetailsInput}
                value={supportDetails}
                onChangeText={setSupportDetails}
                placeholder="発生した状況や運営に伝えたいことを入力してください"
                multiline
                maxLength={2000}
                editable={!isSubmittingSupport}
              />
              <Text style={styles.supportCharacterCount}>
                {supportDetails.length}/2000
              </Text>

              <TouchableOpacity
                style={[
                  styles.supportSubmitBtn,
                  (!supportCategory || !supportDetails.trim() ||
                    isSubmittingSupport) &&
                    styles.supportButtonDisabled,
                ]}
                onPress={handleSubmitSupportRequest}
                disabled={
                  !supportCategory ||
                  !supportDetails.trim() ||
                  isSubmittingSupport
                }
              >
                {isSubmittingSupport ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.supportSubmitText}>相談を送信</Text>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={closeSupportModal}
                disabled={isSubmittingSupport}
              >
                <Text style={styles.cancelBtnText}>キャンセル</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f0f2f5" },
  header: {
    height: 60,
    backgroundColor: "#f39c12",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 15,
  },
  backBtn: { width: 60 },
  backBtnText: { color: "#fff", fontSize: 16, fontWeight: "bold" },
  headerTitle: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "bold",
    flex: 1,
    textAlign: "center",
  },
  content: { padding: 15 },
  sectionDescription: {
    color: "#666",
    fontSize: 13,
    marginBottom: 15,
    textAlign: "center",
  },

  card: {
    backgroundColor: "#fff",
    borderRadius: 12,
    marginBottom: 15,
    elevation: 2,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 3,
    overflow: "hidden",
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 20,
    backgroundColor: "#fff",
  },
  cardHeaderExpanded: { borderBottomWidth: 1, borderBottomColor: "#eee" },
  cardTitle: { fontSize: 16, fontWeight: "bold", color: "#333" },
  chevron: { fontSize: 16, color: "#888", fontWeight: "bold" },
  cardContent: { padding: 20, paddingTop: 15 },

  subText: { fontSize: 12, color: "#666", marginBottom: 15 },
  adDiagnosticsText: { fontSize: 12, lineHeight: 19, color: "#333", marginTop: 15 },
  label: { fontSize: 14, fontWeight: "bold", color: "#555", marginBottom: 5 },
  input: {
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    padding: 12,
    borderRadius: 8,
    fontSize: 16,
  },
  inputFlex: {
    flex: 1,
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    padding: 12,
    borderRadius: 8,
    fontSize: 16,
  },
  hintText: { fontSize: 11, color: "#888", marginTop: 4 },
  legalContainer: {
    marginTop: 20,
    borderWidth: 1,
    borderColor: "#e5e5e5",
    borderRadius: 10,
    backgroundColor: "#fff",
    overflow: "hidden",
  },
  legalTitle: {
    paddingHorizontal: 15,
    paddingVertical: 12,
    color: "#555",
    fontSize: 13,
    fontWeight: "bold",
    backgroundColor: "#f7f7f7",
  },
  legalButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 15,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
  },
  legalButtonLast: { borderBottomWidth: 0 },
  legalButtonText: { color: "#1677c8", fontSize: 14, fontWeight: "bold" },
  legalButtonArrow: { color: "#999", fontSize: 22 },

  optionBtn: {
    backgroundColor: "#f0f0f0",
    paddingHorizontal: 15,
    paddingVertical: 8,
    borderRadius: 20,
    marginRight: 10,
    marginBottom: 10,
  },
  optionBtnActive: {
    backgroundColor: "#e2f0d9",
    borderWidth: 1,
    borderColor: "#27ae60",
  },
  optionText: { fontSize: 13, color: "#555" },
  optionTextActive: { color: "#27ae60", fontWeight: "bold" },
  optionGroup: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  optionButton: { borderWidth: 1, borderColor: "#ddd", borderRadius: 16, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: "#fff" },
  optionButtonActive: { borderColor: "#27ae60", backgroundColor: "#ecfdf3" },

  thresholdRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 15,
    backgroundColor: "#f9f9f9",
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#eee",
  },
  thresholdLabel: { fontSize: 14, fontWeight: "bold", color: "#333", flex: 1 },
  thresholdControl: { flexDirection: "row", alignItems: "center" },
  thresholdBtn: {
    backgroundColor: "#ddd",
    width: 30,
    height: 30,
    borderRadius: 15,
    justifyContent: "center",
    alignItems: "center",
  },
  thresholdBtnText: { fontSize: 18, fontWeight: "bold", color: "#333" },
  thresholdValue: {
    fontSize: 16,
    fontWeight: "bold",
    width: 40,
    textAlign: "center",
  },
  switchRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#eee",
    paddingTop: 15,
  },
  switchSubLabel: {
    fontSize: 11,
    color: "#888",
    marginTop: 4,
    marginRight: 10,
  },

  passwordRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    marginBottom: 15,
  },
  passwordInput: { flex: 1, padding: 12, fontSize: 16 },
  toggleBtn: {
    paddingHorizontal: 15,
    paddingVertical: 12,
    justifyContent: "center",
  },
  toggleBtnText: { color: "#0077cc", fontWeight: "bold", fontSize: 14 },
  saveBtn: {
    backgroundColor: "#2ecc71",
    paddingVertical: 15,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 15,
  },
  teamSportBox: { borderTopWidth: 1, borderTopColor: "#eee", marginTop: 15, paddingTop: 15 },
  teamSportValue: { color: "#344054", fontSize: 15, marginBottom: 14 },
  teamSportEditBtn: { alignSelf: "flex-start", borderWidth: 1, borderColor: "#1677c8", borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10 },
  teamSportEditBtnText: { color: "#1677c8", fontSize: 14, fontWeight: "bold" },
  saveBtnText: { color: "#fff", fontSize: 16, fontWeight: "bold" },
  addMemberRow: { flexDirection: "row", marginBottom: 15 },
  addMemberBtn: {
    backgroundColor: "#0077cc",
    paddingHorizontal: 20,
    justifyContent: "center",
    borderRadius: 8,
    marginLeft: 10,
  },
  addMemberBtnText: { color: "#fff", fontWeight: "bold", fontSize: 14 },
  memberList: { borderWidth: 1, borderColor: "#eee", borderRadius: 8 },
  memberItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
    backgroundColor: "#fafafa",
  },
  memberName: {
    fontSize: 16,
    color: "#333",
    fontWeight: "bold",
    marginBottom: 4,
  },
  deleteText: { color: "#e74c3c", fontWeight: "bold", fontSize: 12 },
  emptyText: { padding: 15, textAlign: "center", color: "#888" },

  roleBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 15,
    borderWidth: 1,
  },
  roleBadgeText: { fontSize: 12, fontWeight: "bold" },

  subSettingBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#ccc",
    marginTop: 6,
  },
  subSettingBadgeActive: {
    backgroundColor: "#0077cc",
    borderColor: "#0077cc",
  },
  subSettingText: {
    fontSize: 10,
    color: "#666",
    fontWeight: "bold",
  },
  subSettingTextActive: {
    color: "#fff",
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContent: {
    width: "90%",
    backgroundColor: "#fff",
    padding: 20,
    borderRadius: 12,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "bold",
    marginBottom: 20,
    color: "#333",
    textAlign: "center",
  },
  roleSelectBtn: {
    padding: 15,
    backgroundColor: "#f9f9f9",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    marginBottom: 10,
  },
  roleSelectBtnActive: {
    backgroundColor: "#ebf5fb",
    borderColor: "#3498db",
  },
  roleSelectTitle: {
    fontSize: 15,
    fontWeight: "bold",
    color: "#333",
    marginBottom: 6,
  },
  roleSelectDesc: {
    fontSize: 12,
    color: "#666",
    lineHeight: 18,
  },

  optionBtnFull: {
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
  },
  optionTextFull: {
    fontSize: 16,
    color: "#333",
    textAlign: "center",
    fontWeight: "bold",
  },
  settingHint: {
    fontSize: 13,
    color: "#888",
    marginBottom: 15,
    textAlign: "center",
  },

  cancelBtn: {
    marginTop: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  cancelBtnText: {
    fontSize: 15,
    fontWeight: "bold",
    color: "#888",
  },
  supportHelpText: {
    color: "#666",
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 16,
  },
  supportLabel: {
    color: "#333",
    fontSize: 14,
    fontWeight: "bold",
    marginBottom: 8,
  },
  supportCategoryBtn: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    backgroundColor: "#f9f9f9",
  },
  supportCategoryBtnActive: {
    borderColor: "#e74c3c",
    backgroundColor: "#fff1f0",
  },
  supportCategoryText: { color: "#333", fontSize: 14, fontWeight: "bold" },
  supportDetailsInput: {
    minHeight: 120,
    padding: 12,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    backgroundColor: "#fff",
    color: "#333",
    textAlignVertical: "top",
  },
  supportCharacterCount: {
    color: "#888",
    fontSize: 11,
    textAlign: "right",
    marginTop: 4,
    marginBottom: 12,
  },
  supportSubmitBtn: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 8,
    backgroundColor: "#e74c3c",
  },
  supportSubmitText: { color: "#fff", fontSize: 15, fontWeight: "bold" },
  supportButtonDisabled: { opacity: 0.45 },

  idInfoBox: { alignItems: "center", paddingVertical: 10 },
  idLabel: { fontSize: 12, color: "#888", fontWeight: "bold", marginBottom: 5 },
  idValueHighlight: {
    fontSize: 32,
    fontWeight: "bold",
    color: "#0077cc",
    letterSpacing: 3,
    marginBottom: 10,
  },
  idValueSmall: { fontSize: 12, color: "#aaa", fontFamily: "monospace" },
  copySubBtn: {
    backgroundColor: "#e6f2ff",
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
  copySubBtnText: { color: "#0077cc", fontSize: 13, fontWeight: "bold" },
  ownershipTransferBox: {
    marginTop: 20,
    paddingTop: 15,
    borderTopWidth: 1,
    borderTopColor: "#f5cba7",
    width: "100%",
  },
  ownershipTransferTitle: {
    color: "#a04000",
    fontSize: 15,
    fontWeight: "bold",
    textAlign: "center",
    marginBottom: 8,
  },
  ownershipTransferDescription: {
    color: "#666",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginBottom: 12,
  },
  ownershipTransferWarning: {
    color: "#a04000",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginBottom: 10,
  },
  ownershipCandidateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#e67e22",
    borderRadius: 8,
    backgroundColor: "#fff8f0",
  },
  ownershipCandidateName: {
    flex: 1,
    color: "#333",
    fontSize: 14,
    fontWeight: "bold",
    marginRight: 10,
  },
  ownershipCandidateAction: {
    color: "#d35400",
    fontSize: 12,
    fontWeight: "bold",
  },
  ownershipAddAdminBtn: {
    paddingVertical: 12,
    alignItems: "center",
    borderRadius: 8,
    backgroundColor: "#e67e22",
  },
  ownershipAddAdminBtnText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "bold",
  },
  ownershipModalDescription: {
    color: "#666",
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 15,
    textAlign: "center",
  },
  ownershipConfirmBtn: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 8,
    backgroundColor: "#e67e22",
  },
  ownershipConfirmBtnText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "bold",
  },
  teamDeleteBox: {
    marginTop: 20,
    paddingTop: 15,
    borderTopWidth: 1,
    borderTopColor: "#f5b7b1",
    width: "100%",
  },
  teamDeleteWarning: {
    color: "#c0392b",
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginBottom: 10,
  },
  teamDeleteBtn: {
    backgroundColor: "#c0392b",
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
  },
  teamDeleteBtnText: { color: "#fff", fontSize: 14, fontWeight: "bold" },

  safetyListItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#eee",
  },
  safetyListTitle: {
    flex: 1,
    color: "#333",
    fontSize: 14,
    fontWeight: "bold",
  },
  safetyActionButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#e74c3c",
  },
  safetyActionButtonText: {
    color: "#e74c3c",
    fontSize: 13,
    fontWeight: "bold",
  },
  moderatedContentItem: {
    marginBottom: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "#f5b7b1",
    borderRadius: 8,
    backgroundColor: "#fff8f7",
  },
  moderatedContentText: {
    color: "#555",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  moderatedContentReason: {
    color: "#888",
    fontSize: 11,
    lineHeight: 17,
    marginTop: 8,
  },
  restoreContentButton: {
    alignSelf: "flex-end",
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: "#3498db",
  },
  restoreContentButtonText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "bold",
  },

  logoutContainer: {
    marginTop: 20,
    marginBottom: 20,
    alignItems: "center",
  },
  logoutBtn: {
    backgroundColor: "#e74c3c",
    paddingVertical: 15,
    paddingHorizontal: 40,
    borderRadius: 8,
    width: "100%",
    alignItems: "center",
  },
  logoutBtnText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
  },
});

export default SettingsScreen;
