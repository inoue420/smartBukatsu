import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import { useAuth } from "../AuthContext";
import AccountDeletionAction from "../components/AccountDeletionAction";
import { completeTeamInvitation, useTeamInvitation } from "../hooks/useTeamInvitation";
import { useNotifications } from "../NotificationContext";
import { CUSTOM_SPORT_OPTIONS, SPORT_CATEGORIES, getSportsForCategory } from "../constants/sportsCategories";
import {
  getMaxTeamsForMemberships,
  getUserTeams,
  SHARP_RISE_MAX_TEAMS_PER_USER,
} from "../services/firestoreService";

const roleLabels = {
  owner: "監督",
  admin: "管理者",
  staff: "スタッフ",
  captain: "キャプテン",
  guardian: "保護者",
  alumni: "OB・OG",
  member: "部員",
};

const TeamSelectScreen = ({ navigation }) => {
  const { pendingInvitation, clearInvitation, storageError } = useTeamInvitation();
  const { user, userName, activeTeamId, teamIds, selectTeam, createAndSelectTeam,
    joinAndSelectTeam, signOut, isTeamSwitching, createdTeamAccess, retryCreatedTeam,
    teamAccessFailure } = useAuth();
  const { unreadByTeam } = useNotifications();
  const [teams, setTeams] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [teamListError, setTeamListError] = useState(false);
  const teamListRequestRef = useRef(null);
  const [busyTeamId, setBusyTeamId] = useState(null);
  const [teamName, setTeamName] = useState("");
  const [sportCategory, setSportCategory] = useState("");
  const [sportName, setSportName] = useState("");
  const [customSportName, setCustomSportName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  useEffect(() => {
    if (pendingInvitation) setInviteCode(pendingInvitation.code);
  }, [pendingInvitation?.id]);
  const [isCreating, setIsCreating] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [returnTeamId, setReturnTeamId] = useState(null);
  const teamActionRef = useRef(false);

  const teamCount = teamIds?.length || 0;
  const maxTeamsPerUser = getMaxTeamsForMemberships(teams);
  const joinTeamLimit = getMaxTeamsForMemberships(teams, inviteCode);
  const canCreateTeam = teamCount < maxTeamsPerUser && createdTeamAccess?.status !== "retry";
  const existingInviteTeam = teams.find(team => team.inviteCode === inviteCode.trim());
  const canJoinTeam = teamCount < joinTeamLimit || Boolean(existingInviteTeam);
  const canEnterInviteCode = teamCount < SHARP_RISE_MAX_TEAMS_PER_USER;
  const canGoBack = navigation.canGoBack();
  const teamActionsBusy = Boolean(busyTeamId || isCreating || isJoining ||
    isTeamSwitching || returnTeamId || isSigningOut);

  const loadTeams = useCallback(async () => {
    if (!user?.uid) return;
    const request = {};
    teamListRequestRef.current = request;
    setIsLoading(true);
    try {
      const userTeams = await getUserTeams(user.uid);
      if (teamListRequestRef.current === request) {
        setTeams(userTeams);
        setTeamListError(false);
      }
    } catch (error) {
      if (teamListRequestRef.current === request) {
        console.log("所属チーム取得エラー:", error);
        setTeamListError(true);
      }
    } finally {
      if (teamListRequestRef.current === request) setIsLoading(false);
    }
  }, [user?.uid]);

  useFocusEffect(
    useCallback(() => {
      void loadTeams();
      return () => { teamListRequestRef.current = null; };
    }, [loadTeams, teamIds?.length, activeTeamId]),
  );

  useEffect(() => {
    if (!returnTeamId) return undefined;
    const deadline = setTimeout(() => {
      setReturnTeamId(null);
      teamActionRef.current = false;
      Alert.alert("チームを開けませんでした", "もう一度チームを選択してください。");
    }, 3000);
    return () => clearTimeout(deadline);
  }, [returnTeamId]);

  useEffect(() => {
    if (!returnTeamId || activeTeamId !== returnTeamId || isTeamSwitching) return undefined;

    let timer;
    const returnToWorkspaceHome = () => {
      const routeNames = navigation.getState()?.routeNames || [];
      if (routeNames.includes("WorkspaceHome") && navigation.canGoBack()) {
        setReturnTeamId(null);
        teamActionRef.current = false;
        navigation.goBack();
        return;
      }

      if (routeNames.includes("WorkspaceHome")) {
        setReturnTeamId(null);
        teamActionRef.current = false;
        navigation.reset({
          index: 0,
          routes: [{ name: "WorkspaceHome" }],
        });
        return;
      }

      timer = setTimeout(returnToWorkspaceHome, 50);
    };

    timer = setTimeout(returnToWorkspaceHome, 50);

    return () => clearTimeout(timer);
  }, [activeTeamId, navigation, returnTeamId, isTeamSwitching]);

  const handleSelectTeam = async (teamId) => {
    if (teamActionRef.current || teamActionsBusy) return;
    teamActionRef.current = true;
    setBusyTeamId(teamId);
    let selected = false;
    try {
      if (teamId === createdTeamAccess?.teamId) {
        const result = await retryCreatedTeam();
        if (result.status !== "ready") return;
        teamId = result.selectedTeamId === undefined ? teamId : result.selectedTeamId;
      } else {
        await selectTeam(teamId);
      }
      if (!teamId) return;
      setReturnTeamId(teamId);
      selected = true;
    } catch (error) {
      console.log("チーム切替エラー:", error);
      Alert.alert("エラー", error.message || "チームの切替に失敗しました。");
    } finally {
      if (!selected) teamActionRef.current = false;
      setBusyTeamId(null);
    }
  };

  const handleCreateTeam = async () => {
    if (teamActionRef.current || teamActionsBusy) return;
    if (createdTeamAccess?.status === "retry") return;
    if (!canCreateTeam) {
      return Alert.alert(
        "上限に達しています",
        `所属できるチームは最大${maxTeamsPerUser}件までです。`,
      );
    }
    if (!teamName.trim()) {
      return Alert.alert("エラー", "チーム名を入力してください。");
    }
    if (!sportCategory || !sportName) {
      return Alert.alert("エラー", "スポーツの分類と競技を選択してください。");
    }
    if (CUSTOM_SPORT_OPTIONS.has(sportName) && !customSportName.trim()) {
      return Alert.alert("エラー", "競技名を入力してください。");
    }

    teamActionRef.current = true;
    setIsCreating(true);
    let selected = false;
    try {
      const result = await createAndSelectTeam(teamName, userName, {
        category: sportCategory,
        name: sportName,
        customName: customSportName,
      });
      setTeamName("");
      setSportCategory("");
      setSportName("");
      setCustomSportName("");
      if (result.status === "retry" || result.status === "denied") return;
      Alert.alert(
        "チームを作成しました",
        `招待コード: ${result.inviteCode}`,
      );
      const selection = result.selectedTeamId === undefined ? result.teamId : result.selectedTeamId;
      if (selection) {
        setReturnTeamId(selection);
        selected = true;
      }
    } catch (error) {
      console.log("チーム作成エラー:", error);
      Alert.alert("エラー", error.message || "チームの作成に失敗しました。");
    } finally {
      if (!selected) teamActionRef.current = false;
      setIsCreating(false);
    }
  };

  const handleJoinTeam = async () => {
    if (teamActionRef.current || teamActionsBusy || (pendingInvitation && isLoading)) return;
    if (!canJoinTeam) {
      return Alert.alert(
        "上限に達しています",
        `所属できるチームは最大${joinTeamLimit}件までです。`,
      );
    }
    const submittedInviteCode = inviteCode.trim();
    if (!submittedInviteCode) {
      return Alert.alert("エラー", "招待コードを入力してください。");
    }

    teamActionRef.current = true;
    setIsJoining(true);
    let selected = false;
    try {
      const result = existingInviteTeam
        ? await selectTeam(existingInviteTeam.id).then(() => ({ teamId: existingInviteTeam.id }))
        : await joinAndSelectTeam(submittedInviteCode, userName);
      void loadTeams();
      const remainingInvitation = completeTeamInvitation(pendingInvitation?.id, submittedInviteCode);
      setInviteCode(remainingInvitation?.code ?? "");
      Alert.alert("チームに参加しました", "選択中のチームを切り替えました。");
      if (!remainingInvitation) {
        setReturnTeamId(result.teamId);
        selected = true;
      }
    } catch (error) {
      console.log("チーム参加エラー:", error);
      Alert.alert("エラー", error.message || "チームへの参加に失敗しました。");
    } finally {
      if (!selected) teamActionRef.current = false;
      setIsJoining(false);
    }
  };

  const handleSignOut = () => {
    Alert.alert("ログアウト", "ログアウトしてよろしいですか？", [
      { text: "キャンセル", style: "cancel" },
      {
        text: "ログアウト",
        style: "destructive",
        onPress: async () => {
          setIsSigningOut(true);
          try {
            await signOut();
          } catch (error) {
            console.log("ログアウトエラー:", error);
            Alert.alert("エラー", "ログアウトに失敗しました。");
          } finally {
            setIsSigningOut(false);
          }
        },
      },
    ]);
  };

  const handleOpenBlockingTeamManagement = async (blockingTeam) => {
    if (!blockingTeam?.teamId || teamActionRef.current || teamActionsBusy) return;

    teamActionRef.current = true;
    setBusyTeamId(blockingTeam.teamId);
    let selected = false;
    try {
      await selectTeam(blockingTeam.teamId);
      setReturnTeamId(blockingTeam.teamId);
      selected = true;
      Alert.alert(
        "対象チームを選択しました",
        `${blockingTeam.teamName || "対象チーム"} のホーム画面から設定を開き、「チーム所有権の移管」を行ってください。`,
      );
    } catch (error) {
      console.log("所有チーム選択エラー:", error?.code || error?.message);
      Alert.alert(
        "エラー",
        "対象チームを選択できませんでした。通信状態を確認してください。",
      );
    } finally {
      if (!selected) teamActionRef.current = false;
      setBusyTeamId(null);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.header}>
            <View style={styles.titleBox}>
              <Text style={styles.title}>チーム管理</Text>
              <Text style={styles.subtitle}>所属 {teamListError && !teams.length ? "—" : teams.length} / {maxTeamsPerUser}</Text>
            </View>
            <View style={styles.headerActions}>
              {canGoBack && (
                <TouchableOpacity
                  style={styles.closeBtn}
                  onPress={() => navigation.goBack()}
                  disabled={teamActionsBusy}
                >
                  <Text style={styles.closeBtnText}>閉じる</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[
                  styles.signOutBtn,
                  isSigningOut && styles.signOutBtnDisabled,
                ]}
                onPress={handleSignOut}
                disabled={teamActionsBusy}
              >
                {isSigningOut ? (
                  <ActivityIndicator size="small" color="#b42318" />
                ) : (
                  <Text style={styles.signOutBtnText}>ログアウト</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>

          {createdTeamAccess && (
            <View style={styles.section} accessibilityLiveRegion="polite">
              {createdTeamAccess.status === "checking" ? (
                <>
                  <ActivityIndicator />
                  <Text style={styles.emptyText}>チームを開いています…</Text>
                </>
              ) : createdTeamAccess.status === "retry" ? (
                <>
                  <Text style={styles.emptyText}>チームは作成されました。通信状態を確認して、もう一度お試しください。</Text>
                  <TouchableOpacity style={styles.primaryBtn} disabled={teamActionsBusy}
                    onPress={() => handleSelectTeam(createdTeamAccess.teamId)}>
                    <Text style={styles.primaryBtnText}>もう一度試す</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <Text style={styles.emptyText}>チームは作成されましたが、このチームへの所属を確認できませんでした。</Text>
              )}
            </View>
          )}
          {teamAccessFailure && !createdTeamAccess && (
            <View style={styles.section} accessibilityLiveRegion="polite">
              <Text style={styles.emptyText}>
                {teamAccessFailure === "retry"
                  ? "所属を確認できませんでした。通信状態を確認して、もう一度チームを選択してください。"
                  : "選択したチームへの所属を確認できませんでした。"}
              </Text>
            </View>
          )}
          {teamListError && (
            <View style={styles.section} accessibilityLiveRegion="polite">
              <Text style={styles.emptyText}>所属チームの取得に失敗しました。</Text>
              <TouchableOpacity style={styles.primaryBtn} disabled={isLoading || teamActionsBusy} onPress={loadTeams}>
                <Text style={styles.primaryBtnText}>一覧を再取得</Text>
              </TouchableOpacity>
            </View>
          )}

          {!pendingInvitation && (isLoading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="large" color="#0077cc" />
            </View>
          ) : (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>所属チーム</Text>
              {teams.map((team) => {
                const isActive = team.id === activeTeamId;
                const unreadCount = Math.max(
                  0,
                  Number(unreadByTeam[team.id]) || 0,
                );
                return (
                  <TouchableOpacity
                    key={team.id}
                    style={[styles.teamItem, isActive && styles.teamItemActive]}
                    onPress={() => handleSelectTeam(team.id)}
                    disabled={teamActionsBusy}
                    activeOpacity={0.8}
                  >
                    <View style={styles.teamTextBox}>
                      <Text style={styles.teamName} numberOfLines={1}>
                        {team.name}
                      </Text>
                      <Text style={styles.teamRole} numberOfLines={1}>
                        {roleLabels[team.role] || "部員"}
                      </Text>
                      {unreadCount > 0 && (
                        <View style={styles.notificationBadge}>
                          <Text style={styles.notificationBadgeText}>
                            🔔 {unreadCount > 99 ? "99+" : unreadCount}件
                          </Text>
                        </View>
                      )}
                    </View>
                    {busyTeamId === team.id ? (
                      <ActivityIndicator color="#0077cc" />
                    ) : (
                      <Text style={[styles.statusText, isActive && styles.statusTextActive]}>
                        {isActive ? "選択中" : "選択"}
                      </Text>
                    )}
                  </TouchableOpacity>
                );
              })}

              {teams.length === 0 && !teamListError && (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>所属チームがありません。以前のチームが表示されない場合は、以前と同じログイン方法・アカウントでお試しください。</Text>
                </View>
              )}
            </View>
          ))}

          {!pendingInvitation && <View style={styles.section}>
            <Text style={styles.sectionTitle}>監督としてチームを作成</Text>
            <TextInput
              style={styles.input}
              placeholder="チーム名"
              value={teamName}
              onChangeText={setTeamName}
              editable={canCreateTeam && !teamActionsBusy}
            />
            <Text style={styles.fieldLabel}>スポーツ分類</Text>
            <View style={styles.choiceWrap}>
              {SPORT_CATEGORIES.map((category) => (
                <TouchableOpacity key={category.id} style={[styles.choiceBtn, sportCategory === category.id && styles.choiceBtnActive]} onPress={() => { setSportCategory(category.id); setSportName(""); setCustomSportName(""); }} disabled={!canCreateTeam || teamActionsBusy}>
                  <Text style={[styles.choiceText, sportCategory === category.id && styles.choiceTextActive]}>{category.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {sportCategory && <><Text style={styles.fieldLabel}>競技</Text><View style={styles.choiceWrap}>{getSportsForCategory(sportCategory).map((sport) => <TouchableOpacity key={sport} style={[styles.choiceBtn, sportName === sport && styles.choiceBtnActive]} onPress={() => { setSportName(sport); setCustomSportName(""); }} disabled={!canCreateTeam || teamActionsBusy}><Text style={[styles.choiceText, sportName === sport && styles.choiceTextActive]}>{sport}</Text></TouchableOpacity>)}</View></>}
            {CUSTOM_SPORT_OPTIONS.has(sportName) && <TextInput style={styles.input} placeholder="競技名を入力" value={customSportName} onChangeText={setCustomSportName} editable={canCreateTeam && !teamActionsBusy} />}
            <TouchableOpacity
              style={[styles.secondaryBtn, (!canCreateTeam || teamActionsBusy) && styles.btnDisabled]}
              onPress={handleCreateTeam}
              disabled={!canCreateTeam || teamActionsBusy}
            >
              {isCreating ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>作成する</Text>
              )}
            </TouchableOpacity>
          </View>}

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>招待コードで参加</Text>
            {pendingInvitation && (
              <View style={{ marginBottom: 12 }}>
                <Text>招待リンクからコードを入力しました。内容を確認して「参加する」を押してください。</Text>
                {storageError && <Text>端末へ保存できませんでした。アプリを閉じた場合は招待リンクをもう一度押してください。</Text>}
                <TouchableOpacity disabled={teamActionsBusy} onPress={() => {
                  if (clearInvitation(pendingInvitation.id)) setInviteCode("");
                }}>
                  <Text style={{ color: "#0077cc", marginTop: 10 }}>この招待を取り消す</Text>
                </TouchableOpacity>
              </View>
            )}
            {pendingInvitation && isLoading && <ActivityIndicator accessibilityLabel="所属チームを確認中" />}
            <TextInput
              style={styles.input}
              placeholder="例: aB3xY7（大文字・小文字を区別）"
              value={inviteCode}
              onChangeText={setInviteCode}
              autoCapitalize="none"
              autoCorrect={false}
              editable={(canEnterInviteCode || Boolean(existingInviteTeam)) && !teamActionsBusy}
            />
            <TouchableOpacity
              style={[styles.primaryBtn, (!canJoinTeam || teamActionsBusy) && styles.btnDisabled]}
              onPress={handleJoinTeam}
              disabled={!canJoinTeam || teamActionsBusy || Boolean(pendingInvitation && isLoading)}
            >
              {isJoining ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>参加する</Text>
              )}
            </TouchableOpacity>
          </View>

          <View style={styles.accountDeleteContainer}>
            <Text style={styles.accountDeleteTitle}>アカウントの削除</Text>
            <Text style={styles.accountDeleteDescription}>
              すべての所属チームから退会し、プロフィール・個人予定・ログイン情報を削除します。作成者として残っているチームがある場合は、対象チームの設定から所有権を移管できます。
            </Text>
            <AccountDeletionAction disabled={teamActionsBusy} onBlockingTeam={handleOpenBlockingTeamManagement} />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f0f2f5" },
  keyboardView: { flex: 1 },
  content: {
    flexGrow: 1,
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
    padding: 20,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  titleBox: { flex: 1, marginRight: 12 },
  title: { fontSize: 24, fontWeight: "bold", color: "#222" },
  subtitle: { fontSize: 13, fontWeight: "bold", color: "#0077cc", marginTop: 3 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  closeBtn: {
    borderWidth: 1,
    borderColor: "#dce2e8",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#fff",
  },
  closeBtnText: { color: "#333", fontSize: 13, fontWeight: "bold" },
  signOutBtn: {
    minWidth: 86,
    borderWidth: 1,
    borderColor: "#f0b4ae",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: "center",
    backgroundColor: "#fff5f4",
  },
  signOutBtnDisabled: { opacity: 0.6 },
  signOutBtnText: { color: "#b42318", fontSize: 13, fontWeight: "bold" },
  section: {
    backgroundColor: "#fff",
    borderRadius: 8,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#e4e8ee",
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "bold",
    color: "#333",
    marginBottom: 10,
  },
  loadingBox: {
    backgroundColor: "#fff",
    borderRadius: 8,
    paddingVertical: 30,
    marginBottom: 14,
    alignItems: "center",
  },
  teamItem: {
    minHeight: 62,
    borderWidth: 1,
    borderColor: "#dce2e8",
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
    backgroundColor: "#fff",
  },
  teamItemActive: {
    borderColor: "#0077cc",
    backgroundColor: "#eef7ff",
  },
  teamTextBox: { flex: 1, marginRight: 12 },
  teamName: { fontSize: 16, fontWeight: "bold", color: "#222" },
  teamRole: { fontSize: 12, color: "#667085", marginTop: 4 },
  notificationBadge: {
    alignSelf: "flex-start",
    marginTop: 7,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: "#e74c3c",
  },
  notificationBadgeText: { color: "#fff", fontSize: 10, fontWeight: "bold" },
  statusText: { fontSize: 13, fontWeight: "bold", color: "#0077cc" },
  statusTextActive: { color: "#1f7a3f" },
  emptyBox: { paddingVertical: 12 },
  emptyText: { color: "#667085", fontSize: 14 },
  input: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#dce2e8",
    borderRadius: 8,
    padding: 12,
    fontSize: 15,
    marginBottom: 12,
    color: "#222",
  },
  fieldLabel: { fontSize: 14, fontWeight: "bold", color: "#333", marginBottom: 8 },
  choiceWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  choiceBtn: { borderWidth: 1, borderColor: "#dce2e8", borderRadius: 16, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: "#fff" },
  choiceBtnActive: { borderColor: "#1f7a3f", backgroundColor: "#e9f7ef" },
  choiceText: { fontSize: 13, color: "#344054" },
  choiceTextActive: { color: "#166534", fontWeight: "bold" },
  primaryBtn: {
    backgroundColor: "#0077cc",
    borderRadius: 8,
    paddingVertical: 13,
    alignItems: "center",
  },
  secondaryBtn: {
    backgroundColor: "#1f7a3f",
    borderRadius: 8,
    paddingVertical: 13,
    alignItems: "center",
  },
  btnDisabled: { backgroundColor: "#9aa7b2" },
  primaryBtnText: { color: "#fff", fontSize: 15, fontWeight: "bold" },
  accountDeleteContainer: {
    marginBottom: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: "#f5b7b1",
    borderRadius: 10,
    backgroundColor: "#fff8f7",
  },
  accountDeleteTitle: {
    color: "#922b21",
    fontSize: 15,
    fontWeight: "bold",
    marginBottom: 8,
  },
  accountDeleteDescription: {
    color: "#7b241c",
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 12,
  },
});

export default TeamSelectScreen;
