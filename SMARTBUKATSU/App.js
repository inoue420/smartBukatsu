import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  NavigationContainer,
  StackActions,
  useNavigationContainerRef,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { Alert, AppState, LogBox, ActivityIndicator, View, Text, Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import NetInfo from "@react-native-community/netinfo";

// On iOS, measure screen insets above the banner instead of reusing its bottom inset.
const NavigationArea = Platform.OS === "ios" ? SafeAreaProvider : View;

import { AdsProvider, useAds } from "./src/ads/AdManager";
import AppBannerAd from "./src/ads/AppBannerAd";
import AppUpdateGate from "./src/components/AppUpdateGate";
import { createNavigationTransitionGate } from "./src/ads/navigationTransitionGate";
import { DEFAULT_ALERT_THRESHOLDS } from "./src/utils/medicalScale";
import { mergeReadState, monthWindow } from "./src/utils/historyLoading";
import { dailyReportScope } from "./src/utils/dailyReportScope";
import { createMemberProfiles, mergeMemberIdentity } from "./src/utils/memberProfiles";
import { subscribeUnreviewedReports, subscribeRosterLatestReports } from "./src/services/dailyReportReadService";
import { useDailyReportHistory } from "./src/hooks/useDailyReportHistory";
import { useAppReview } from "./src/hooks/useAppReview";
import { useTeamInvitation } from "./src/hooks/useTeamInvitation";
import { useHistoryData } from "./src/hooks/useHistoryData";
import { subscribeLoadingState, subscribeLoadingSummary, subscribeLatestReports, subscribePostReadStates, subscribePinnedPosts } from "./src/services/historyDataService";

// コンテキストとサービス
import { AuthProvider, useAuth } from "./src/AuthContext";
import {
  NotificationProvider,
  useNotifications,
} from "./src/NotificationContext";
import {
  subscribeProjects,
  subscribeHighlightProjects,
  subscribeNotices,
  subscribeWorkspacePosts,
  subscribePersonalEvents,
  subscribeTeamData,
  subscribeTeamMembers,
  subscribeClubEvents, // ★ 追加
  subscribeTagGroups,
} from "./src/services/firestoreService";

// 画面
import LoginScreen from "./src/screens/LoginScreen";
import EmailVerificationScreen from "./src/screens/EmailVerificationScreen";
import RegistrationProfileScreen from "./src/screens/RegistrationProfileScreen";
import TeamSelectScreen from "./src/screens/TeamSelectScreen";
import WorkspaceHomeScreen from "./src/screens/WorkspaceHomeScreen";
import NoticeBoardScreen from "./src/screens/NoticeBoardScreen";
import SettingsScreen from "./src/screens/SettingsScreen";
import DiaryScreen from "./src/screens/DiaryScreen";
import ProjectListScreen from "./src/screens/ProjectListScreen";
import TacticalNotesScreen from "./src/screens/TacticalNotesScreen";
import TacticalConversationsScreen from "./src/screens/TacticalConversationsScreen";
import ProjectDetailScreen from "./src/screens/ProjectDetailScreen";
import TagGroupEditScreen from "./src/screens/TagGroupEditScreen";
import CalendarScreen from "./src/screens/CalendarScreen";
import RosterScreen from "./src/screens/RosterScreen";
import NotificationCenterScreen from "./src/screens/NotificationCenterScreen";
import NotificationSettingsScreen from "./src/screens/NotificationSettingsScreen";
import OperatorGuidanceScreen from "./src/screens/OperatorGuidanceScreen";
import OperatorGuidanceInboxScreen from "./src/screens/OperatorGuidanceInboxScreen";
import OperatorGuidanceConversationScreen from "./src/screens/OperatorGuidanceConversationScreen";
import { guidanceConversationTarget } from "./src/services/operatorGuidanceService";
import { tacticalConversationNotificationTarget } from "./src/notifications/notificationConfig";

LogBox.ignoreLogs(["[expo-av]"]);
const Stack = createNativeStackNavigator();
const DEFAULT_ABSENCE_DEADLINE_DAYS_BEFORE = 3;
const DEFAULT_ABSENCE_DETAILS_VISIBLE = true;
const REVIEW_COMPLETION_SCREENS = new Set(["Calendar", "Roster", "ProjectList", "TacticalNotes", "NoticeBoard"]);

function AppContent() {
  const { pendingInvitation, invitationReady } = useTeamInvitation();
  const navigationRef = useNavigationContainerRef();
  const currentRouteNameRef = useRef();
  const currentRouteKeyRef = useRef();
  const navigationBlockKey = useRef(Symbol("navigation-transition"));
  const navigationTransitions = useRef(null);
  const routeVisitRef = useRef({ at: Date.now(), version: 0 });
  const notificationNavigationRef = useRef(false);
  const tacticalNotificationContext = useRef(null);
  const [pendingTacticalNotification, setPendingTacticalNotification] = useState(null);
  const { cancelInterstitial, setInterstitialBlocked, recordScreenTransition, showAfterDiarySubmission } =
    useAds();
  if (!navigationTransitions.current) navigationTransitions.current = createNavigationTransitionGate(
    active => setInterstitialBlocked?.(navigationBlockKey.current, active));
  const {
    user,
    userName,
    currentMemberProfile,
    activeTeamId,
    activeTeamMembershipPending,
    emailVerificationPending,
    registrationProfile,
    teamSelectionRequired,
    isAdmin: authIsAdmin,
    loading: authLoading,
    selectTeam,
    isTeamSwitching,
  } = useAuth();
  const { setNavigationHandler } = useNotifications();
  useEffect(() => {
    navigationTransitions.current.reset();
    return () => navigationTransitions.current.reset();
  }, [user?.uid, activeTeamId]);

  const [projects, setProjects] = useState([]);
  const [highlightProjects, setHighlightProjects] = useState([]);
  const [tagGroups, setTagGroups] = useState([]);
  const [notices, setNotices] = useState([]);
  const [dailyReports, setDailyReports] = useState([]);
  const [alertReports, setAlertReports] = useState([]);
  const [membersResolved, setMembersResolved] = useState(null);
  const [foreground, setForeground] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  const [personalEvents, setPersonalEvents] = useState([]);
  const [clubEvents, setClubEvents] = useState([]); // ★ 追加：カレンダー用の部活予定
  const [teamName, setTeamName] = useState("ロード中...");

  const [clubMembers, setClubMembers] = useState([]);
  const [userProfiles, setUserProfiles] = useState({});
  const memberRowsRef = useRef(null);
  const memberIdentityRef = useRef(null);
  memberIdentityRef.current = { teamId: activeTeamId, uid: user?.uid, profile: currentMemberProfile
    ? { ...currentMemberProfile, name: currentMemberProfile.name || userName || "名称未設定" } : null };

  const [grades, setGrades] = useState(["1年生", "2年生", "3年生"]);
  const [positions, setPositions] = useState(["GK", "CP", "マネージャー"]);

  const [alertThresholds, setAlertThresholds] = useState({
    ...DEFAULT_ALERT_THRESHOLDS,
  });
  const [absenceDeadlineSettings, setAbsenceDeadlineSettings] = useState(null);
  const absenceDeadlineReady = Boolean(absenceDeadlineSettings &&
    absenceDeadlineSettings.teamId === activeTeamId && absenceDeadlineSettings.uid === user?.uid);
  const absenceDeadlineDaysBefore = absenceDeadlineReady
    ? absenceDeadlineSettings.daysBefore : DEFAULT_ABSENCE_DEADLINE_DAYS_BEFORE;
  const absenceDeadlineHoursBeforeStart = absenceDeadlineReady
    ? absenceDeadlineSettings.hoursBeforeStart : 0;
  const [absenceDetailsVisible, setAbsenceDetailsVisible] = useState(
    DEFAULT_ABSENCE_DETAILS_VISIBLE,
  );
  const [dailyReportCommentSettings, setDailyReportCommentSettings] = useState(null);
  const [tacticalPlayerSettings, setTacticalPlayerSettings] = useState(null);
  const [calendarSettings, setCalendarSettings] = useState(null);
  const [videoLinkSettings, setVideoLinkSettings] = useState(null);
  const [isOffline, setIsOffline] = useState(false);
  const [posts, setPosts] = useState([]);
  const [currentScreen, setCurrentScreen] = useState("WorkspaceHome");
  const [currentParams, setCurrentParams] = useState({});
  const [calendarMonth, setCalendarMonth] = useState(undefined);
  const [membershipBatchPending, setMembershipBatchPending] = useState(false);
  const [loadingState, setLoadingState] = useState(null);
  const [loadingSummary, setLoadingSummary] = useState({});
  const [latestReports, setLatestReports] = useState([]);
  const [postReads, setPostReads] = useState({});
  const [workspaceSelection, setWorkspaceSelection] = useState(null);
  const [legacyWorkspaceReady, setLegacyWorkspaceReady] = useState(null);
  const [pinnedPosts, setPinnedPosts] = useState([]);
  const [teamScope, setTeamScope] = useState(null);
  const loadingStateResolved = loadingState?._teamId === activeTeamId;
  const optimize = Boolean(loadingStateResolved && loadingState.ready && loadingState.enabled && loadingState.schemaVersion === 1);
  const separateReads = Boolean(optimize && loadingState?.separateReads);
  const readStateAvailable = Boolean(loadingStateResolved && loadingState.schemaVersion === 1);
  const authorized = Boolean(user && activeTeamId && !emailVerificationPending && !activeTeamMembershipPending);
  tacticalNotificationContext.current = {
    uid: user?.uid, teamId: activeTeamId, authorized, selectTeam, isTeamSwitching, cancelInterstitial,
    canSelectTeam: invitationReady && !pendingInvitation && !emailVerificationPending && !registrationProfile && !activeTeamMembershipPending,
  };
  // A selection belongs to one team/account visit. Do not clear a child's
  // selection in a parent effect, which runs after the child's mount effects.
  const workspaceScope = useMemo(() => ({}), [activeTeamId, user?.uid, authorized]);
  const workspaceScopeRef = useRef(workspaceScope);
  workspaceScopeRef.current = workspaceScope;
  const workspaceChannel = workspaceSelection?.scope === workspaceScope ? workspaceSelection.name : "";
  const handleWorkspaceChannelChange = useCallback((name) => {
    if (workspaceScopeRef.current !== workspaceScope) return;
    setWorkspaceSelection((current) => current?.scope === workspaceScope && current.name === name
      ? current : { scope: workspaceScope, name });
  }, [workspaceScope]);
  const workspaceMembersReady = Boolean(authorized && membersResolved?.teamId === activeTeamId &&
    membersResolved?.uid === user?.uid && Object.values(userProfiles).some((profile) => profile.uid === user.uid));
  const { cancelReview, completeInteraction, reviewNavigationChanged } = useAppReview({
    uid: user?.uid,
    enabled: Boolean(authorized && !authLoading && !isOffline && !teamSelectionRequired && !isTeamSwitching &&
      loadingStateResolved && teamScope?.teamId === activeTeamId && teamScope?.uid === user?.uid),
    screen: currentScreen,
  });
  const dailyReportCommentSettingsReady = Boolean(authorized &&
    dailyReportCommentSettings?.teamId === activeTeamId &&
    dailyReportCommentSettings?.uid === user?.uid);
  const dailyReportCommentsEnabled = dailyReportCommentSettingsReady &&
    dailyReportCommentSettings.enabled === true;
  const tacticalPlayerSettingsReady = Boolean(authorized && tacticalPlayerSettings?.teamId === activeTeamId &&
    tacticalPlayerSettings?.uid === user?.uid);
  const tacticalPlayerConversationsEnabled = tacticalPlayerSettingsReady && tacticalPlayerSettings.enabled;
  const calendarSettingsReady = Boolean(authorized &&
    calendarSettings?.teamId === activeTeamId && calendarSettings?.uid === user?.uid);
  const calendarWeekStartsOnMonday = calendarSettingsReady && calendarSettings.mondayStart === true;
  const calendarFirstDay = calendarWeekStartsOnMonday ? 1 : 0;
  const videoLinkReady = Boolean(authorized && videoLinkSettings?.teamId === activeTeamId &&
    videoLinkSettings?.uid === user?.uid);
  const videoLinkVisible = videoLinkReady && videoLinkSettings.enabled === true;
  const calendarWindow = useMemo(() => monthWindow(calendarMonth, calendarFirstDay),
    [calendarMonth, calendarFirstDay]);
  const reportScope = useMemo(() => dailyReportScope(
    authorized && membersResolved?.teamId === activeTeamId && membersResolved?.uid === user?.uid ? user.uid : "", userProfiles),
  [activeTeamId, user?.uid, authorized, membersResolved, userProfiles]);
  const reportScopeKey = JSON.stringify(reportScope);
  const reportManager = ["owner", "admin", "staff"].includes(reportScope.role);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      routeVisitRef.current = { at: Date.now(), version: routeVisitRef.current.version + 1 };
      setForeground(state === "active");
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    let active = true;
    setLoadingState(null); setLoadingSummary({}); setLatestReports([]); setPostReads({}); setAlertReports([]);
    setProjects([]); setHighlightProjects([]); setPosts([]); setNotices([]); setDailyReports([]); setClubEvents([]); setPersonalEvents([]); setTagGroups([]); setCurrentParams({});
    setCalendarMonth(undefined);
    setPinnedPosts([]);
    if (!authorized) return undefined;
    const stop = subscribeLoadingState(activeTeamId, (value) => { if (active) setLoadingState({ ...value, _teamId: activeTeamId }); }, () => { if (active) setLoadingState({ _teamId: activeTeamId }); });
    return () => { active = false; stop(); };
  }, [activeTeamId, user?.uid, authorized]);
  useEffect(() => {
    if (!optimize || !authorized) return undefined;
    let active = true;
    const stop = subscribeLoadingSummary(activeTeamId, user.uid, (value) => { if (active) setLoadingSummary(value); }, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, user?.uid, authorized, optimize]);
  useEffect(() => {
    if (!authorized || !reportScope.ready || !foreground || currentScreen !== "Roster") { setLatestReports([]); return undefined; }
    let active = true;
    const receive = (value) => { if (active) setLatestReports(value); };
    const stop = optimize ? subscribeLatestReports(activeTeamId, receive, () => {})
      : subscribeRosterLatestReports(activeTeamId, userProfiles, receive, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, authorized, optimize, currentScreen, reportScopeKey, foreground, userProfiles]);
  useEffect(() => {
    setAlertReports([]);
    if (!authorized || optimize || !reportScope.ready || !reportManager || !foreground || currentScreen !== "WorkspaceHome") return undefined;
    let active = true;
    const stop = subscribeUnreviewedReports(activeTeamId, reportScope, (value) => { if (active) setAlertReports(value); }, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, authorized, optimize, currentScreen, reportScopeKey, foreground]);
  useEffect(() => {
    if (!optimize || !authorized || currentScreen !== "WorkspaceHome" || !workspaceChannel) { setPinnedPosts([]); return undefined; }
    let active = true;
    const stop = subscribePinnedPosts(activeTeamId, user.uid, workspaceChannel, (items) => { if (active) setPinnedPosts(items); }, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, user?.uid, optimize, authorized, currentScreen, workspaceChannel]);
  const basePosts = useMemo(() => [...new Map([...posts, ...pinnedPosts].map((post) => [post.id, post])).values()], [posts, pinnedPosts]);
  const postIds = basePosts.map((post) => post.id).sort().join("|");
  useEffect(() => {
    if (!readStateAvailable || !authorized || currentScreen !== "WorkspaceHome") { setPostReads({}); return undefined; }
    let active = true;
    const stop = subscribePostReadStates(activeTeamId, postIds ? postIds.split("|") : [], (value) => { if (active) setPostReads(value); }, () => {});
    return () => { active = false; stop(); };
  }, [activeTeamId, readStateAvailable, authorized, currentScreen, postIds]);
  const displayedPosts = useMemo(() => readStateAvailable ? basePosts.map((post) => mergeReadState(post, postReads[post.id], userProfiles)) : basePosts, [basePosts, postReads, userProfiles, readStateAvailable]);
  const historiesActive = optimize && authorized;
  const postHistory = useHistoryData(activeTeamId, "workspacePosts", historiesActive && currentScreen === "WorkspaceHome" && Boolean(workspaceChannel), { uid: user?.uid, channel: workspaceChannel }, setPosts);
  const noticeHistory = useHistoryData(activeTeamId, "notices", historiesActive && currentScreen === "NoticeBoard", {}, setNotices);
  const reportHistory = useDailyReportHistory(activeTeamId, authorized && currentScreen === "Diary", setDailyReports, reportScope);
  const clubHistory = useHistoryData(activeTeamId, "clubEvents", historiesActive && calendarSettingsReady && currentScreen === "Calendar", calendarWindow, setClubEvents);
  const personalHistory = useHistoryData(activeTeamId, "personalEvents", historiesActive && calendarSettingsReady && currentScreen === "Calendar", { ...calendarWindow, uid: user?.uid }, setPersonalEvents);
  const videoScreen = ["ProjectList", "ProjectDetail", "TacticalNotes"].includes(currentScreen);
  const projectHistory = useHistoryData(activeTeamId, "projects", historiesActive && videoScreen, {}, setProjects);
  const highlightHistory = useHistoryData(activeTeamId, "highlightProjects", historiesActive && videoScreen, {}, setHighlightProjects);
  useHistoryData(activeTeamId, "tagGroups", historiesActive && (videoScreen || currentScreen === "TagGroupEdit"), {}, setTagGroups);
  useEffect(() => {
    if (currentScreen === "Diary") reportHistory.include(currentParams.reportId);
    if (!optimize) return;
    if (currentScreen === "WorkspaceHome") postHistory.include(currentParams.postId);
    if (currentScreen === "NoticeBoard") noticeHistory.include(currentParams.noticeId);
  }, [optimize, currentScreen, workspaceChannel, currentParams.postId, currentParams.reportId, currentParams.noticeId, postHistory.include, reportHistory.include, noticeHistory.include]);

  const [isResolvingTeam, setIsResolvingTeam] = useState(false);

  useEffect(() => {
    if (user && !emailVerificationPending && !activeTeamId) {
      setIsResolvingTeam(true);
      const timer = setTimeout(() => setIsResolvingTeam(false), 1500);
      return () => clearTimeout(timer);
    } else {
      setIsResolvingTeam(false);
    }
  }, [user, activeTeamId, emailVerificationPending]);

  useEffect(() => {
    const allowedScreens = new Set([
      "WorkspaceHome",
      "NoticeBoard",
      "Calendar",
      "Diary",
      "NotificationCenter",
    ]);
    let active = true, guidanceTimer;
    const removeHandler = setNavigationHandler(async (notification) => {
      if (notification?.category === "operatorGuidance") {
        const target = guidanceConversationTarget(notification);
        let attempts = 0;
        const openConversation = () => {
          if (!active) return;
          const routes = navigationRef.getRootState()?.routeNames || [];
          if (navigationRef.isReady() && routes.includes(target.screen)) { navigationRef.navigate(target.screen, target.params); return; }
          if (++attempts < 20) guidanceTimer = setTimeout(openConversation, 100);
          else Alert.alert("ご案内を開けませんでした", "設定の「運営とのやり取り」から確認してください。");
        };
        openConversation();
        return;
      }
      if (notification?.category === "tacticalConversation") {
        const target = tacticalConversationNotificationTarget(notification);
        if (target) setPendingTacticalNotification({ target, uid: user?.uid });
        return;
      }
      notificationNavigationRef.current = true;
      cancelInterstitial?.();
      const requestedScreen = notification?.target?.screen || "WorkspaceHome";
      const screen = allowedScreens.has(requestedScreen)
        ? requestedScreen
        : "WorkspaceHome";
      const params = notification?.target?.params || {};
      try {
        if (notification?.teamId && notification.teamId !== activeTeamId) {
          await selectTeam(notification.teamId);
        }
        let attempts = 0;
        const navigateToTarget = () => {
          const routeNames = navigationRef.getRootState()?.routeNames || [];
          if (navigationRef.isReady() && routeNames.includes(screen)) {
            navigationRef.navigate(screen, params);
            return;
          }
          attempts += 1;
          if (attempts < 20) setTimeout(navigateToTarget, 100);
        };
        setTimeout(navigateToTarget, notification?.teamId !== activeTeamId ? 300 : 0);
      } catch (error) {
        Alert.alert(
          "通知を開けませんでした",
          error?.message || "対象チームへの切り替えを確認してください。",
        );
      }
    });
    return () => { active = false; clearTimeout(guidanceTimer); removeHandler(); };
  }, [activeTeamId, navigationRef, selectTeam, setNavigationHandler, user?.uid]);

  useEffect(() => {
    if (!pendingTacticalNotification || !user?.uid || authLoading) return undefined;
    const { target, uid: queuedUid } = pendingTacticalNotification;
    const uid = user.uid;
    const finish = () => setPendingTacticalNotification((pending) => pending === pendingTacticalNotification ? null : pending);
    if (queuedUid && queuedUid !== uid) { finish(); return undefined; }
    let active = true, timer, attempts = 0, requestedTeam = false;
    const current = () => active && tacticalNotificationContext.current.uid === uid;
    const open = async () => {
      if (!current()) return;
      try {
        const context = tacticalNotificationContext.current;
        if (context.canSelectTeam && !context.isTeamSwitching && context.teamId !== target.params.teamId && !requestedTeam) {
          requestedTeam = true;
          await context.selectTeam(target.params.teamId);
          if (!current()) return;
        }
        const next = tacticalNotificationContext.current;
        if (next.authorized && !next.isTeamSwitching && next.teamId === target.params.teamId && navigationRef.isReady() &&
            navigationRef.getRootState()?.routeNames?.includes(target.screen)) {
          notificationNavigationRef.current = true;
          next.cancelInterstitial?.();
          navigationRef.dispatch(StackActions.push(target.screen, target.params));
          finish();
        } else if (++attempts < 50) {
          timer = setTimeout(open, 100);
        } else {
          throw new Error("対象のチームや会話を確認してください。");
        }
      } catch (error) {
        if (current()) {
          finish();
          Alert.alert("通知を開けませんでした", error?.message || "対象チームへの切り替えを確認してください。");
        }
      }
    };
    open();
    return () => { active = false; clearTimeout(timer); };
  }, [pendingTacticalNotification, navigationRef, user?.uid, authLoading]);

  // Basic team information does not depend on the history optimization gate.
  useEffect(() => {
    setTeamScope({ teamId: activeTeamId, uid: user?.uid });
    setTeamName("チーム情報を読み込み中...");
    setClubMembers([]);
    setUserProfiles({});
    memberRowsRef.current = null;
    setMembersResolved(null);
    setMembershipBatchPending(false);
    setGrades(["1年生", "2年生", "3年生"]);
    setPositions(["GK", "CP", "マネージャー"]);
    setAbsenceDeadlineSettings(null);
    setAbsenceDetailsVisible(DEFAULT_ABSENCE_DETAILS_VISIBLE);
    setDailyReportCommentSettings(null);
    setTacticalPlayerSettings(null);
    setCalendarSettings(null);
    setVideoLinkSettings(null);
    if (authorized) {
      let active = true;
      const unsubTeam = subscribeTeamData(activeTeamId, (data) => {
        if (!active) return;
        setDailyReportCommentSettings({ teamId: activeTeamId, uid: user.uid,
          enabled: data?.dailyReportCommentsEnabled === true });
        setTacticalPlayerSettings({ teamId: activeTeamId, uid: user.uid,
          enabled: data?.tacticalPlayerConversationsEnabled === true });
        setCalendarSettings({ teamId: activeTeamId, uid: user.uid,
          mondayStart: data?.calendarWeekStartsOnMonday === true });
        setVideoLinkSettings({ teamId: activeTeamId, uid: user.uid,
          enabled: data?.videoLinkVisible === true });
        if (data) {
          setMembershipBatchPending(data.membershipBatchPending === true);
          setTeamName(data.name || "名称未設定のチーム");
          setGrades(data.grades ?? ["1年生", "2年生", "3年生"]);
          setPositions(data.positions ?? ["GK", "CP", "マネージャー"]);
          const days = Number(data.absenceDeadlineDaysBefore);
          const hours = data.absenceDeadlineHoursBeforeStart;
          setAbsenceDeadlineSettings({
            teamId: activeTeamId,
            uid: user.uid,
            daysBefore: Number.isInteger(days) && days >= 0 && days <= 365
              ? days : DEFAULT_ABSENCE_DEADLINE_DAYS_BEFORE,
            hoursBeforeStart: Number.isInteger(hours) && hours >= 0 && hours <= 6 ? hours : 0,
          });
          setAbsenceDetailsVisible(data.absenceDetailsVisible !== false);
        }
      });

      const receiveMembers = (membersData) => {
        if (!active) return;
        memberRowsRef.current = { teamId: activeTeamId, uid: user.uid, rows: membersData, receive: receiveMembers };
        const own = memberIdentityRef.current;
        const rows = own?.teamId === activeTeamId && own?.uid === user.uid ? mergeMemberIdentity(membersData, own.profile) : membersData;
        const { names, profiles } = createMemberProfiles(rows);
        setClubMembers(names);
        setUserProfiles(profiles);
        setMembersResolved({ teamId: activeTeamId, uid: user.uid });
      };
      const unsubMembers = subscribeTeamMembers(activeTeamId, receiveMembers, user.uid);

      return () => {
        active = false;
        unsubTeam();
        unsubMembers();
      };
    }
  }, [user?.uid, activeTeamId, authorized]);

  // Reuse authMembership's existing document watch for the caller's archived
  // identity. No extra query, subscription or read is introduced here.
  useEffect(() => {
    const current = memberRowsRef.current;
    if (authorized && current?.teamId === activeTeamId && current?.uid === user?.uid) current.receive(current.rows);
  }, [currentMemberProfile, userName, activeTeamId, user?.uid, authorized]);

  // Preserve legacy history loading until preparation and explicit activation.
  useEffect(() => {
    if (!authorized || !loadingStateResolved || optimize) return undefined;
    let active = true;
    setLegacyWorkspaceReady(null);
    const receive = (setter) => (value) => { if (active) setter(value); };
    const stops = [
      subscribeProjects(activeTeamId, receive(setProjects)),
      subscribeHighlightProjects(activeTeamId, receive(setHighlightProjects)),
      subscribeNotices(activeTeamId, receive(setNotices)),
      subscribeWorkspacePosts(activeTeamId, user.uid, (value) => {
        if (!active) return;
        setPosts(value); setLegacyWorkspaceReady(workspaceScope);
      }),
      subscribePersonalEvents(user.uid, receive(setPersonalEvents)),
      subscribeClubEvents(activeTeamId, receive(setClubEvents)),
      subscribeTagGroups(activeTeamId, receive(setTagGroups)),
    ];
    return () => { active = false; stops.forEach((stop) => stop()); };
  }, [user?.uid, activeTeamId, authorized, optimize, loadingStateResolved, workspaceScope]);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      setIsOffline(!state.isConnected);
    });
    return () => unsubscribe();
  }, []);

  if (authLoading || !invitationReady) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          backgroundColor: "#f0f2f5",
        }}
      >
        <ActivityIndicator size="large" color="#0077cc" />
      </View>
    );
  }

  const safeUserName = userName || user?.email || "ユーザー";
  const currentUserUid = user?.uid || "";

  const handleNavigationReady = () => {
    currentRouteKeyRef.current = navigationRef.getCurrentRoute()?.key;
    currentRouteNameRef.current = navigationRef.getCurrentRoute()?.name;
    reviewNavigationChanged(currentRouteNameRef.current);
    setCurrentScreen(currentRouteNameRef.current);
    setCurrentParams(navigationRef.getCurrentRoute()?.params || {});
  };

  const handleNavigationStateChange = () => {
    const previousRouteName = currentRouteNameRef.current;
    const currentRouteName = navigationRef.getCurrentRoute()?.name;
    const completedFeature = currentRouteName === "WorkspaceHome" &&
      REVIEW_COMPLETION_SCREENS.has(previousRouteName) && Date.now() - routeVisitRef.current.at >= 30000;
    const version = routeVisitRef.current.version + 1;
    routeVisitRef.current = { at: Date.now(), version };
    reviewNavigationChanged(currentRouteName);
    const waitForTransition = navigationTransitions.current.begin(currentRouteKeyRef.current, navigationRef.getCurrentRoute()?.key);

    if (
      previousRouteName &&
      currentRouteName &&
      previousRouteName !== currentRouteName &&
      user &&
      activeTeamId &&
      !emailVerificationPending
    ) {
      void Promise.resolve(recordScreenTransition({
        from: previousRouteName, to: currentRouteName,
        fromNotification: notificationNavigationRef.current,
        opensPlayback: Boolean(navigationRef.getCurrentRoute()?.params?.viewingProjectId),
        waitForTransition,
        navigationBlockKey: navigationBlockKey.current,
        isCurrent: () => routeVisitRef.current.version === version &&
          navigationRef.getCurrentRoute()?.name === currentRouteName,
      })).then(adShown => {
        if (!adShown && completedFeature && routeVisitRef.current.version === version) {
          void completeInteraction("WorkspaceHome");
        }
      });
    }
    notificationNavigationRef.current = false;
    currentRouteNameRef.current = currentRouteName;
    currentRouteKeyRef.current = navigationRef.getCurrentRoute()?.key;
    setCurrentScreen(currentRouteName);
    setCurrentParams(navigationRef.getCurrentRoute()?.params || {});
  };

  return (
    <SafeAreaProvider>
      <NavigationArea style={{ flex: 1 }} onTouchStart={() => { cancelReview(); cancelInterstitial?.(); }}>
      <NavigationContainer
        ref={navigationRef}
        onReady={handleNavigationReady}
        onStateChange={handleNavigationStateChange}
      >
        <Stack.Navigator key={user?.uid || "signed-out"} screenOptions={{ headerShown: false }} screenListeners={{
          transitionStart: event => navigationTransitions.current.start(event),
          transitionEnd: event => navigationTransitions.current.end(event),
          gestureCancel: event => {
            const routes = navigationRef.getRootState()?.routes || [];
            const index = routes.findIndex(route => route.key === event.target);
            navigationTransitions.current.cancel(event, routes[index - 1]?.key);
          },
        }}>
        {!user ? (
          <Stack.Screen name="Login" component={LoginScreen} />
        ) : registrationProfile ? (
          <Stack.Screen name="RegistrationProfile" component={RegistrationProfileScreen} />
        ) : emailVerificationPending ? (
          <Stack.Screen name="EmailVerification" component={EmailVerificationScreen} />
        ) : teamSelectionRequired || pendingInvitation ? (
          <Stack.Screen name="TeamSelect" component={TeamSelectScreen} />
        ) : activeTeamMembershipPending || (!activeTeamId && isResolvingTeam) ? (
          <Stack.Screen name="LoadingTeam">
            {() => (
              <View
                style={{
                  flex: 1,
                  justifyContent: "center",
                  alignItems: "center",
                  backgroundColor: "#27ae60",
                }}
              >
                <ActivityIndicator size="large" color="#fff" />
                <Text
                  style={{ color: "#fff", marginTop: 15, fontWeight: "bold" }}
                >
                  {activeTeamMembershipPending ? "チームへの所属を確認しています…" : "アカウントを設定中..."}
                </Text>
              </View>
            )}
          </Stack.Screen>
        ) : !activeTeamId ? (
          <Stack.Screen name="TeamSelect" component={TeamSelectScreen} />
        ) : (
          <>
            <Stack.Screen name="WorkspaceHome">
              {(props) => (
                <WorkspaceHomeScreen
                  {...props}
                  key={`${user.uid}:${activeTeamId}`}
                  history={optimize ? postHistory : null}
                  loadingSummary={optimize ? loadingSummary : null}
                  optimize={optimize}
                  membershipBatchPending={membershipBatchPending}
                  separateReads={separateReads}
                  onChannelChange={handleWorkspaceChannelChange}
                  membersReady={workspaceMembersReady}
                  postsLoading={!loadingStateResolved || (optimize
                    ? !workspaceChannel || postHistory.busy : legacyWorkspaceReady !== workspaceScope)}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  teamName={teamName}
                  notices={notices}
                  setNotices={setNotices}
                  posts={displayedPosts}
                  setPosts={setPosts}
                  isOffline={isOffline}
                  clubMembers={clubMembers}
                  alertThresholds={alertThresholds}
                  userProfiles={userProfiles}
                  dailyReports={alertReports}
                  grades={grades}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="TeamSelect" component={TeamSelectScreen} />

            <Stack.Screen name="NoticeBoard">
              {(props) => (
                <NoticeBoardScreen
                  {...props}
                  key={activeTeamId}
                  history={optimize ? noticeHistory : null}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  notices={notices}
                  setNotices={setNotices}
                  isOffline={isOffline}
                  userProfiles={userProfiles}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Diary">
              {(props) => (
                <DiaryScreen
                  dailyReportCommentsEnabled={dailyReportCommentsEnabled}
                  {...props}
                  key={activeTeamId}
                  history={reportHistory}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  isOffline={isOffline}
                  grades={grades}
                  positions={positions}
                  posts={posts}
                  setPosts={setPosts}
                  userProfiles={userProfiles}
                  dailyReports={dailyReports}
                  setDailyReports={setDailyReports}
                  alertThresholds={alertThresholds}
                  clubMembers={clubMembers}
                  onDiarySubmitted={async (isCurrent) => {
                    const version = routeVisitRef.current.version;
                    const adShown = await showAfterDiarySubmission(() =>
                      routeVisitRef.current.version === version && navigationRef.getCurrentRoute()?.name === "Diary" && (!isCurrent || isCurrent()));
                    if (!adShown && routeVisitRef.current.version === version) {
                      void completeInteraction("Diary");
                    }
                  }}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Calendar">
              {(props) => (
                <CalendarScreen
                  {...props}
                  key={activeTeamId}
                  optimize={optimize}
                  reportReadsReady={authorized && reportScope.ready && calendarSettingsReady}
                  calendarFirstDay={calendarFirstDay}
                  eventHistory={optimize ? { busy: clubHistory.busy || personalHistory.busy, error: clubHistory.error || personalHistory.error, retry: () => { clubHistory.retry(); personalHistory.retry(); } } : null}
                  onVisibleMonthChange={optimize ? setCalendarMonth : undefined}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  clubEvents={clubEvents} // ★ 修正：projects ではなく clubEvents を渡す
                  dailyReports={dailyReports}
                  userProfiles={userProfiles}
                  personalEvents={personalEvents}
                  setPersonalEvents={setPersonalEvents}
                  absenceDeadlineDaysBefore={absenceDeadlineDaysBefore}
                  absenceDeadlineHoursBeforeStart={absenceDeadlineHoursBeforeStart}
                  absenceDetailsVisible={absenceDetailsVisible}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="ProjectList">
              {(props) => (
                <ProjectListScreen
                  {...props}
                  videoLinkVisible={videoLinkVisible}
                  key={activeTeamId}
                  history={optimize ? projectHistory : null}
                  highlightHistory={optimize ? highlightHistory : null}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  projects={projects}
                  setProjects={setProjects}
                  highlightProjects={highlightProjects}
                  setHighlightProjects={setHighlightProjects}
                  tagGroups={tagGroups}
                  setTagGroups={setTagGroups}
                  userProfiles={userProfiles}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="TacticalNotes">
              {(props) => <TacticalNotesScreen {...props} key={activeTeamId}
                currentUser={safeUserName} currentUserUid={currentUserUid}
                projects={projects} highlightProjects={highlightProjects} userProfiles={userProfiles} />}
            </Stack.Screen>

            <Stack.Screen name="TacticalConversations">
              {(props) => <TacticalConversationsScreen {...props} key={JSON.stringify([activeTeamId, currentUserUid])}
                teamId={activeTeamId} currentUser={safeUserName} currentUserUid={currentUserUid}
                userProfiles={userProfiles} membersReady={workspaceMembersReady} offline={isOffline}
                playerConversationsEnabled={tacticalPlayerConversationsEnabled}
                settingsReady={tacticalPlayerSettingsReady} />}
            </Stack.Screen>

            <Stack.Screen name="ProjectDetail">
              {(props) => (
                <ProjectDetailScreen
                  {...props}
                  key={activeTeamId}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  clubMembers={clubMembers}
                  userProfiles={userProfiles}
                  projects={projects}
                  setProjects={setProjects}
                  tagGroups={tagGroups}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="TagGroupEdit">
              {(props) => (
                <TagGroupEditScreen
                  {...props}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  userProfiles={userProfiles}
                  tagGroups={tagGroups}
                  setTagGroups={setTagGroups}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Roster">
              {(props) => (
                <RosterScreen
                  {...props}
                  key={activeTeamId}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  activeTeamId={activeTeamId}
                  clubMembers={clubMembers}
                  userProfiles={userProfiles}
                  dailyReports={latestReports}
                  grades={grades}
                  positions={positions}
                  alertThresholds={alertThresholds}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Settings">
              {(props) => (
                <SettingsScreen
                  membershipBatchPending={membershipBatchPending}
                  calendarWeekStartsOnMonday={calendarWeekStartsOnMonday}
                  calendarSettingsReady={calendarSettingsReady}
                  videoLinkReady={videoLinkReady}
                  videoLinkVisible={videoLinkVisible}
                  dailyReportCommentsEnabled={dailyReportCommentsEnabled}
                  dailyReportCommentSettingsReady={dailyReportCommentSettingsReady}
                  tacticalPlayerConversationsEnabled={tacticalPlayerConversationsEnabled}
                  tacticalPlayerSettingsReady={tacticalPlayerSettingsReady}
                  {...props}
                  isAdmin={authIsAdmin}
                  currentUser={safeUserName}
                  currentUserUid={currentUserUid}
                  clubMembers={clubMembers}
                  setClubMembers={setClubMembers}
                  grades={grades}
                  setGrades={setGrades}
                  positions={positions}
                  setPositions={setPositions}
                  alertThresholds={alertThresholds}
                  setAlertThresholds={setAlertThresholds}
                  userProfiles={userProfiles}
                  absenceDeadlineDaysBefore={absenceDeadlineDaysBefore}
                  absenceDeadlineHoursBeforeStart={absenceDeadlineHoursBeforeStart}
                  absenceDeadlineReady={absenceDeadlineReady}
                  absenceDetailsVisible={absenceDetailsVisible}
                  setAbsenceDetailsVisible={setAbsenceDetailsVisible}
                  setUserProfiles={setUserProfiles}
                  posts={posts}
                  setPosts={setPosts}
                />
              )}
            </Stack.Screen>

            <Stack.Screen
              name="NotificationCenter"
              component={NotificationCenterScreen}
            />
            <Stack.Screen
              name="NotificationSettings"
              component={NotificationSettingsScreen}
            />
            <Stack.Screen name="OperatorGuidance" component={OperatorGuidanceScreen} />
          </>
        )}
        {user && !emailVerificationPending && <>
          <Stack.Screen name="OperatorGuidanceInbox" component={OperatorGuidanceInboxScreen} />
          <Stack.Screen name="OperatorGuidanceConversation" component={OperatorGuidanceConversationScreen} />
        </>}
        </Stack.Navigator>
      </NavigationContainer>
      {authorized && !teamSelectionRequired && !pendingInvitation && (
        isTeamSwitching || !loadingStateResolved ||
        teamScope?.teamId !== activeTeamId || teamScope?.uid !== user?.uid
      ) && (
        <View accessibilityRole="progressbar" accessibilityLabel="チームを切り替え中"
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
            zIndex: 10, backgroundColor: "#fff", justifyContent: "center", alignItems: "center" }}>
          <ActivityIndicator size="large" color="#0077cc" />
          <Text style={{ marginTop: 15 }}>チーム情報を読み込み中...</Text>
        </View>
      )}
      </NavigationArea>
      <AppBannerAd />
    </SafeAreaProvider>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AuthProvider>
        <AdsProvider>
          <NotificationProvider>
            <AppContent />
          </NotificationProvider>
        </AdsProvider>
      </AuthProvider>
      <AppUpdateGate />
    </GestureHandlerRootView>
  );
}
