import React, { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "../AuthContext";
import {
  listOperatorGuidanceInbox, listSupportConversations, SUPPORT_CASE_STATUS_LABELS,
} from "../services/operatorGuidanceService";

const date = (value) => value ? new Date(value).toLocaleString("ja-JP") : "日時不明";
export default function OperatorGuidanceInboxScreen({ navigation, route }) {
  const { user } = useAuth(), uid = user?.uid;
  const mode = route?.params?.mode || "guidance";
  const isSupport = mode === "mine" || mode === "operator";
  const asOperator = mode === "operator";
  const [data, setData] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [operatorUid, setOperatorUid] = useState(null);
  const [operatorAccessError, setOperatorAccessError] = useState(false);
  const epoch = useRef(0), locked = useRef(false);
  const fetchPage = useCallback((cursor = null) => isSupport
    ? listSupportConversations(uid, { asOperator, cursor })
    : listOperatorGuidanceInbox(uid, cursor), [uid, isSupport, asOperator]);
  const visible = data?.scope === fetchPage;
  const loadOperatorAccess = useCallback(async (token) => {
    setOperatorAccessError(false);
    try {
      const { canOperate } = await listSupportConversations(uid, { accessOnly: true });
      if (token === epoch.current) setOperatorUid(canOperate ? uid : null);
    } catch {
      if (token === epoch.current) {
        setOperatorUid(null);
        setOperatorAccessError(true);
      }
    }
  }, [uid]);

  useFocusEffect(useCallback(() => {
    const token = ++epoch.current;
    setData(null); setError(""); setBusy(true);
    const access = isSupport ? null : loadOperatorAccess(token);
    fetchPage().then((page) => {
      if (token !== epoch.current) return;
      setData({ scope: fetchPage, ...page });
      if (isSupport) setOperatorUid(page.canOperate ? uid : null);
    })
      .catch((e) => {
        if (token !== epoch.current) return;
        setError(e?.message || "取得できませんでした。");
        if (asOperator && String(e?.code).includes("permission-denied")) setOperatorUid(null);
      })
      .finally(async () => { await access; if (token === epoch.current) setBusy(false); });
    return () => { epoch.current += 1; };
  }, [fetchPage, isSupport, asOperator, uid, loadOperatorAccess]));
  async function load(refresh = false) {
    if (locked.current || busy) return;
    const token = epoch.current;
    locked.current = true; setBusy(true); setError("");
    const access = refresh && !isSupport ? loadOperatorAccess(token) : null;
    try {
      const page = await fetchPage(refresh ? null : data?.cursor);
      if (token !== epoch.current) return;
      setData((old) => ({ scope: fetchPage, ...page, items: refresh ? page.items : [...new Map([...(old?.items || []), ...page.items].map((item) => [item.id, item])).values()] }));
      if (isSupport) setOperatorUid(page.canOperate ? uid : null);
    } catch (e) {
      if (token !== epoch.current) return;
      setError(e?.message || "取得できませんでした。");
      if (String(e?.code).includes("permission-denied")) {
        setData(null);
        if (asOperator) setOperatorUid(null);
      }
    } finally {
      await access;
      locked.current = false;
      if (token === epoch.current) setBusy(false);
    }
  }
  const button = (label, onPress) => <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={onPress} style={styles.button}><Text style={styles.buttonText}>{label}</Text></TouchableOpacity>;
  const tab = (label, value) => <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: mode === value }}
    onPress={() => navigation.setParams({ mode: value })} style={[styles.tab, mode === value && styles.selectedTab]}>
    <Text style={styles.tabText}>{label}</Text>
  </TouchableOpacity>;
  return <SafeAreaView style={styles.container}>
    <View style={styles.header}><TouchableOpacity accessibilityRole="button" onPress={navigation.goBack}><Text style={styles.link}>‹ 戻る</Text></TouchableOpacity><Text style={styles.heading}>運営とのやり取り</Text></View>
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.tabs}>
        {tab("運営からのご案内", "guidance")}
        {tab("自分の相談", "mine")}
        {!!uid && operatorUid === uid && tab("相談対応", "operator")}
      </View>
      <Text style={styles.note}>通知をOFFにしていても、ここから内容を確認できます。</Text>
      {button("一覧を更新", () => load(true))}
      {!isSupport && operatorAccessError && <Text accessibilityRole="alert" style={styles.error}>
        相談対応の権限を確認できませんでした。「一覧を更新」で再試行できます。
      </Text>}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {visible && !data.items.length && <Text style={styles.note}>{isSupport ? (asOperator ? "未解決の相談はありません。" : "送信した相談はありません。") : "届いているご案内はありません。"}</Text>}
      {visible && data.items.map((item) => <TouchableOpacity key={item.id} accessibilityRole="button" style={styles.card}
        onPress={() => navigation.navigate("OperatorGuidanceConversation", isSupport
          ? { supportCaseId: item.id, asOperator }
          : { historyId: item.id })}>
        <Text style={styles.title}>{item.mode === "test" ? "【テスト】" : ""}{item.title}</Text>
        <Text style={styles.note}>{date(item.createdAt)}{isSupport ? ` / ${SUPPORT_CASE_STATUS_LABELS[item.status] || "受付済み"}` : item.teamName ? ` / ${item.teamName}` : ""}</Text>
        <Text style={styles.text} numberOfLines={2}>{item.body}</Text>
        <Text style={styles.link}>{item.status === "resolved" ? "内容を確認する" : "内容を確認・返信する"}</Text>
        {item.messageCount > 0 && <Text style={styles.note}>やり取り {item.messageCount}件 / 最終更新 {date(item.lastMessageAt)} / {item.lastMessageRole === "operator" ? "運営からの返信" : asOperator ? "相談者からの返信" : "あなたの返信"}</Text>}
      </TouchableOpacity>)}
      {visible && !!data.cursor && button(isSupport ? "相談をさらに読み込む" : "過去のご案内を20件読み込む", () => load())}
      {busy && <ActivityIndicator color="#0077cc" />}
    </ScrollView>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f4f7f6" }, header: { flexDirection: "row", alignItems: "center", padding: 16, backgroundColor: "#fff" },
  heading: { fontSize: 18, fontWeight: "bold", marginLeft: 20 }, content: { padding: 16, paddingBottom: 40 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  tab: { padding: 8, borderColor: "#94a3b8", borderWidth: 1, borderRadius: 8, backgroundColor: "#fff" },
  selectedTab: { borderColor: "#0077cc", backgroundColor: "#edf8ff" }, tabText: { color: "#18334b", fontWeight: "bold" },
  card: { padding: 16, marginVertical: 6, borderRadius: 12, backgroundColor: "#fff", borderWidth: 1, borderColor: "#dbe3eb" },
  title: { fontSize: 16, fontWeight: "bold", color: "#18334b" }, text: { fontSize: 14, lineHeight: 22, color: "#334155" },
  note: { fontSize: 12, lineHeight: 20, color: "#64748b", marginVertical: 8 }, link: { color: "#0077cc", marginVertical: 8 }, error: { color: "#b42318", marginVertical: 8 },
  button: { padding: 12, marginVertical: 6, borderRadius: 8, backgroundColor: "#0077cc" }, buttonText: { color: "#fff", fontWeight: "bold", textAlign: "center" },
});
