import React, { useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  APPLE, GOOGLE, PASSWORD, authMethodLabels, availableSocialMethods, hasAuthMethod, linkSocialMethod,
  reauthenticationMethods, socialAuthErrorMessage,
} from "../services/socialAuth";
import AccountReauthenticationFields from "./AccountReauthenticationFields";

export default function LoginMethods({ user }) {
  const [target, setTarget] = useState(null);
  const [method, setMethod] = useState(null);
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const methods = reauthenticationMethods(user);
  const social = availableSocialMethods();
  if (!user || (!social.length && !hasAuthMethod(user, GOOGLE) && !hasAuthMethod(user, APPLE))) return null;
  const needsConsent = target === APPLE || hasAuthMethod(user, APPLE);
  const close = () => { setTarget(null); setPassword(""); setConsent(false); };
  const open = provider => { setTarget(provider); setMethod(methods[0]); };
  const submit = async () => {
    if (busyRef.current || !methods.includes(method)) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (await linkSocialMethod(user, target, method, password, consent)) {
        close();
        Alert.alert("ログイン方法を追加しました", "別の端末でも、追加したアカウントでログインできます。");
      }
    } catch (error) {
      Alert.alert("ログイン方法を追加できませんでした", socialAuthErrorMessage(error));
    } finally {
      setPassword("");
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <View style={styles.section}>
      <Text style={styles.title}>ログイン方法</Text>
      {[PASSWORD, GOOGLE, APPLE].map(provider => {
        const linked = hasAuthMethod(user, provider);
        return (
          <View key={provider} style={styles.row}>
            <Text>{authMethodLabels[provider]}　{linked ? "連携済み" : "未連携"}</Text>
            {!linked && social.includes(provider) && (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${authMethodLabels[provider]}を追加`} onPress={() => open(provider)}>
                <Text style={styles.link}>追加</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      })}
      <Text style={styles.hint}>機種変更後は、連携済みの方法と同じアカウントでログインしてください。チームが表示されない場合は以前と同じログイン方法・アカウントをお試しください。</Text>
      <Modal visible={Boolean(target)} transparent animationType="fade" onRequestClose={() => { if (!busyRef.current) close(); }}>
        <View style={styles.overlay}>
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.center}>
            <View style={styles.modal}>
              <Text style={styles.title}>{authMethodLabels[target]}を追加</Text>
              <AccountReauthenticationFields {...{ methods, method, setMethod, password, setPassword, busy }} />
              {needsConsent && (
                <TouchableOpacity disabled={busy} accessibilityRole="checkbox" accessibilityState={{ checked: consent }} onPress={() => setConsent(!consent)}>
                  <Text style={styles.hint}>{consent ? "☑" : "☐"} Apple の非公開メールを使用している場合も、このアカウントのログイン情報と関連付けることに同意します。</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity accessibilityRole="button" disabled={busy || !methods.includes(method) || (method === PASSWORD && !password) || (needsConsent && !consent)}
                onPress={submit} style={styles.action}>
                {busy ? <ActivityIndicator /> : <Text style={styles.link}>本人確認して追加</Text>}
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={close} style={styles.action}><Text>キャンセル</Text></TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { backgroundColor: "#fff", borderRadius: 12, padding: 16, marginVertical: 12 },
  title: { fontSize: 16, fontWeight: "bold", marginBottom: 10 },
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  hint: { fontSize: 13, color: "#444", lineHeight: 19, marginVertical: 6 },
  link: { color: "#217842", fontWeight: "bold", padding: 6 },
  overlay: { backgroundColor: "#0007", flex: 1 },
  center: { flexGrow: 1, justifyContent: "center", padding: 24 },
  modal: { backgroundColor: "#fff", padding: 20, borderRadius: 12 },
  action: { alignItems: "center", padding: 10, marginTop: 6 },
});
