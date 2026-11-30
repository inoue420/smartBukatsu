import React, { useRef, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "../AuthContext";
import { auth } from "../firebase";
import { checkAccountDeletionEligibility, deleteCurrentUserAccount } from "../services/firestoreService";
import { APPLE, PASSWORD, hasAuthMethod, reauthenticateAccount, reauthenticationMethods, socialAuthErrorMessage } from "../services/socialAuth";
import AccountReauthenticationFields from "./AccountReauthenticationFields";

export default function AccountDeletionAction({ disabled, onBlockingTeam }) {
  const { user, teamIds, activeTeamId, signOut } = useAuth();
  const [visible, setVisible] = useState(false);
  const [method, setMethod] = useState(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(null);
  const busyRef = useRef(false);
  const appleLinked = hasAuthMethod(user, APPLE);
  const methods = reauthenticationMethods(user, appleLinked);
  const close = () => { setVisible(false); setPassword(""); };

  const showFailure = error => {
    const teams = error?.details?.blockingTeams || [];
    if (teams.length) {
      const names = teams.map(team => `・${team.teamName || team.teamId}`).join("\n");
      const actions = [{ text: "閉じる", style: "cancel" }];
      if (onBlockingTeam) actions.push({ text: "対象チームを選択", onPress: () => onBlockingTeam(teams[0]) });
      return Alert.alert("アカウントを削除できません", `作成者として残っているチームの削除または所有権移管を先に完了してください。\n\n${names}`, actions);
    }
    const reason = error?.details?.reason;
    if (reason === "apple-reauth-required" || reason === "apple-revoke-failed") {
      return Alert.alert("Apple の連携を失効できませんでした", "もう一度 Apple で本人確認してから、削除をお試しください。");
    }
    if (reason === "recent-auth-required") {
      return Alert.alert("再認証が必要です", "本人確認の有効時間が切れました。もう一度本人確認してください。");
    }
    const message = error?.code?.startsWith("auth/") ? socialAuthErrorMessage(error) : "通信状態を確認し、時間をおいて再度お試しください。";
    Alert.alert("アカウント削除手続きを完了できませんでした", message);
  };

  const run = async (action, operation) => {
    if (busyRef.current || !user || auth.currentUser !== user) return;
    busyRef.current = true;
    setBusy(action);
    try { await operation(); }
    catch (error) { if (auth.currentUser === user) showFailure(error); }
    finally { busyRef.current = false; setBusy(null); }
  };

  const open = () => run("check", async () => {
    const result = await checkAccountDeletionEligibility();
    if (auth.currentUser !== user) return;
    if (!result?.eligible) return showFailure({ details: result });
    setMethod(methods[0]);
    setVisible(true);
  });

  const removeAccount = proof => run("delete", async () => {
    await deleteCurrentUserAccount(user, proof);
    try {
      const keys = [...new Set([...(teamIds || []), activeTeamId].filter(Boolean))]
        .map(teamId => `diary_draft_v2_${teamId}_${user.uid}`);
      await AsyncStorage.multiRemove([...keys, `medical_draft_${user.uid}`]);
    } catch { console.log("削除完了後の端末下書き削除に失敗しました。"); }
    try {
      if (auth.currentUser === user) await signOut();
    } catch { console.log("削除完了後のログアウトに失敗しました。"); }
    Alert.alert("アカウント削除完了", "アカウントと個人データを削除しました。");
  });

  const confirm = () => run("reauthenticate", async () => {
    const proof = await reauthenticateAccount(user, method, password);
    setPassword("");
    if (!proof) return;
    close();
    Alert.alert("最終確認", "この操作は取り消せません。所属チームから退会し、プロフィール・個人予定・認証情報を削除します。", [
      { text: "キャンセル", style: "cancel" },
      { text: "完全に削除する", style: "destructive", onPress: () => removeAccount(proof) },
    ]);
  });

  return (
    <>
      <TouchableOpacity accessibilityRole="button" disabled={disabled || Boolean(busy)} onPress={open} style={styles.button}>
        {busy === "check" || busy === "delete" ? <ActivityIndicator color="#c0392b" /> : <Text style={styles.dangerText}>アカウントを削除</Text>}
      </TouchableOpacity>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { if (!busyRef.current) close(); }}>
        <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.content}>
            <Text style={styles.title}>アカウントを削除</Text>
            {appleLinked && <Text style={styles.description}>Apple で本人確認し、連携を失効してから削除します。</Text>}
            <AccountReauthenticationFields methods={methods} method={method} setMethod={setMethod}
              password={password} setPassword={setPassword} busy={Boolean(busy)} />
            {!methods.length && <TouchableOpacity accessibilityRole="link" style={styles.button} onPress={() => {
              Linking.openURL("https://sharprise.jp/smartbukatsu/account-deletion.html")
                .catch(() => Alert.alert("ページを開けません", "通信状態を確認してください。"));
            }}><Text>Web で削除を申請</Text></TouchableOpacity>}
            <TouchableOpacity accessibilityRole="button" onPress={confirm} style={[styles.button, styles.confirm]}
              disabled={Boolean(busy) || !methods.includes(method) || (method === PASSWORD && !password)}>
              {busy === "reauthenticate" ? <ActivityIndicator color="#c0392b" /> : <Text style={styles.dangerText}>本人確認して削除手続きへ</Text>}
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={close} disabled={Boolean(busy)}><Text>キャンセル</Text></TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  dangerText: { color: "#b42318", fontWeight: "bold" },
  overlay: { flex: 1, backgroundColor: "#0008", justifyContent: "center", padding: 24 },
  content: { width: "100%", maxWidth: 440, alignSelf: "center", backgroundColor: "#fff", borderRadius: 12, padding: 20 },
  title: { color: "#b42318", fontSize: 18, fontWeight: "bold", marginBottom: 12 },
  description: { color: "#444", lineHeight: 20, marginBottom: 12 },
  confirm: { borderWidth: 1, borderColor: "#b42318", borderRadius: 8 },
});
