import React, { useRef, useState } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "../AuthContext";
import { useTeamInvitation } from "../hooks/useTeamInvitation";
import RegistrationConsentFields from "../components/RegistrationConsentFields";
import AccountDeletionAction from "../components/AccountDeletionAction";

export default function RegistrationProfileScreen() {
  const { user, suggestedName, registrationProfile, completeRegistrationProfile, retryRegistrationProfile, signOut } = useAuth();
  const { pendingInvitation } = useTeamInvitation();
  const existingName = registrationProfile?.name?.trim();
  const [editedName, setName] = useState(null);
  const name = existingName || (editedName ?? (suggestedName || user?.displayName || ""));
  const [eligibilityConfirmed, setEligibilityConfirmed] = useState(false);
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const failed = registrationProfile?.status === "failed";

  const run = async action => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await action(); }
    catch { Alert.alert("手続きを完了できませんでした", "通信状態を確認してもう一度お試しください。"); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const submit = () => run(failed ? retryRegistrationProfile : () => completeRegistrationProfile(existingName || name, {
    minimumAgeConfirmed: eligibilityConfirmed,
    minorConsentRequirementAcknowledged: eligibilityConfirmed,
    termsAccepted: legalAccepted,
    privacyPolicyAcknowledged: legalAccepted,
  }));
  const disabled = busy || (!failed && (!(existingName || name.trim()) || !eligibilityConfirmed || !legalAccepted));

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.card} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>初回登録</Text>
          {pendingInvitation && (
            <Text style={styles.invitationNotice}>招待コード {pendingInvitation.code} は、登録後のチーム参加画面に引き継がれます。</Text>
          )}
          {failed ? <Text>登録状況を取得できませんでした。通信状態を確認してください。</Text> : (
            <>
              <Text style={styles.label}>お名前(表示名)</Text>
              <TextInput style={styles.input} value={name} onChangeText={setName} editable={!existingName && !busy} />
              <RegistrationConsentFields {...{ eligibilityConfirmed, setEligibilityConfirmed, legalAccepted, setLegalAccepted }} />
            </>
          )}
          <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={submit} style={[styles.primary, disabled && styles.disabled]}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{failed ? "再読み込み" : "登録を続ける"}</Text>}
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => run(signOut)} style={styles.logout}>
            <Text style={styles.logoutText}>ログアウト</Text>
          </TouchableOpacity>
          <AccountDeletionAction disabled={busy} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f7fbf8" },
  card: { flexGrow: 1, justifyContent: "center", padding: 24 },
  title: { fontSize: 22, fontWeight: "bold", marginBottom: 18 },
  invitationNotice: { color: "#217842", marginBottom: 14 },
  label: { marginBottom: 8, fontWeight: "bold" },
  input: { backgroundColor: "#fff", borderColor: "#d6eadc", borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 14 },
  primary: { marginTop: 14, backgroundColor: "#217842", borderRadius: 10, padding: 14, alignItems: "center" },
  primaryText: { color: "#fff", fontWeight: "bold" },
  disabled: { opacity: 0.55 },
  logout: { alignItems: "center", marginTop: 10, padding: 12 },
  logoutText: { color: "#b42318", fontWeight: "bold" },
});
