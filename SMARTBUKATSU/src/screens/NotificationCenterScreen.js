import React, { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import {
  Alert,
  BackHandler,
  Platform,
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNotifications } from "../NotificationContext";
import { getNotificationCategory } from "../notifications/notificationConfig";

function formatNotificationTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export default function NotificationCenterScreen({ navigation }) {
  const {
    notifications,
    unreadTotal,
    openNotification,
    readNotifications,
    dismissNotification,
    startNotificationList,
    notificationListLoading,
    notificationListError,
    notificationListHasMore,
    preferences,
    preferencesReady,
    notificationSummaryError,
    refreshNotificationSummary,
  } = useNotifications();
  const [count, setCount] = useState(100);
  const [selection, setSelection] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const session = useRef(0);
  const selecting = selection !== null;
  const unread = notifications.filter(item => !item.readAt);
  const selected = unread.filter(item => selection?.has(item.id));
  const allSelected = unread.length > 0 && selected.length === unread.length;
  const disabled = busy || !preferencesReady || !preferences?.masterEnabled ||
    !!notificationSummaryError || unreadTotal === 0;
  useFocusEffect(useCallback(() => startNotificationList(count), [startNotificationList, count]));
  useFocusEffect(useCallback(() => {
    setSelection(null);
    setMessage("");
    setBusy(false);
    pending.current = false;
    return () => { session.current += 1; };
  }, [readNotifications]));
  useFocusEffect(useCallback(() => {
    if (!selecting || Platform.OS !== "android") return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!pending.current) setSelection(null);
      return true;
    });
    return () => handler.remove();
  }, [selecting]));
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 3500);
    return () => clearTimeout(timer);
  }, [message]);

  const toggle = (id) => setSelection(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const runRead = async (ids, generation) => {
    if (pending.current || generation !== session.current || disabled) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const updated = await readNotifications(ids);
      if (generation !== session.current) return;
      setSelection(null);
      setMessage(updated ? updated + "件の通知を既読にしました" : "対象の未読通知はありません");
    } catch {
      if (generation !== session.current) return;
      const error = "既読処理の完了を確認できませんでした。通信状態と残りの未読を確認して再度お試しください。";
      if (Platform.OS === "web") window.alert(error);
      else Alert.alert("通知の更新", error);
    } finally {
      if (generation === session.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  };
  const confirmAll = () => {
    const generation = session.current;
    const title = "すべて既読にしますか？";
    const body = "未読の通知" + unreadTotal + "件をすべて既読にします。未読み込みの通知も含みます。通知の履歴は残ります。";
    if (Platform.OS === "web") {
      if (window.confirm(title + "\n" + body)) runRead(null, generation);
      return;
    }
    Alert.alert(title, body, [
      { text: "キャンセル", style: "cancel" },
      { text: "既読にする", onPress: () => runRead(null, generation) },
    ]);
  };

  const confirmDismiss = (notification) => {
    Alert.alert("通知を削除", "この通知を通知センターから削除しますか？", [
      { text: "キャンセル", style: "cancel" },
      {
        text: "削除",
        style: "destructive",
        onPress: () =>
          dismissNotification(notification.id).catch((error) => {
            Alert.alert(
              "削除できませんでした",
              error?.message || "通信状態を確認してください。",
            );
          }),
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        {selecting ? <>
          <TouchableOpacity disabled={busy} style={styles.choice} onPress={() => setSelection(null)}>
            <Text style={styles.openButtonText}>キャンセル</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>{notificationListLoading ? selection.size : selected.length}件選択中</Text>
          <TouchableOpacity style={styles.choice} disabled={busy || !unread.length}
            onPress={() => setSelection(new Set(allSelected ? [] : unread.map(item => item.id)))}>
            <Text style={styles.openButtonText}>{allSelected ? "全解除" : "全選択"}</Text>
          </TouchableOpacity>
        </> : <>
        <TouchableOpacity style={styles.backButton} onPress={navigation.goBack}>
          <Text style={styles.backButtonText}>‹ 戻る</Text>
        </TouchableOpacity>
        <View style={styles.headerTitleBox}>
          <Text style={styles.headerTitle}>通知センター</Text>
          <Text style={styles.headerSubtitle}>未読 {unreadTotal}件</Text>
        </View>
        <TouchableOpacity
          style={styles.settingsButton}
          onPress={() => navigation.navigate("NotificationSettings")}
        >
          <Text style={styles.settingsButtonText}>設定</Text>
        </TouchableOpacity>
        </>}
      </View>
      {!selecting && <View style={styles.toolbar}>
        <TouchableOpacity disabled={disabled} onPress={confirmAll}
          style={[styles.choice, styles.outline, disabled && styles.inactive]}>
          <Text style={styles.settingsButtonText}>{busy ? "既読にしています…" : "すべて既読"}</Text>
        </TouchableOpacity>
        <TouchableOpacity disabled={disabled} onPress={() => setSelection(new Set())}
          style={[styles.choice, styles.primary, disabled && styles.inactive]}>
          <Text style={styles.primaryText}>選択</Text>
        </TouchableOpacity>
      </View>}

      <ScrollView contentContainerStyle={styles.content}>
        {!!notificationSummaryError && (
          <TouchableOpacity onPress={refreshNotificationSummary}>
            <Text style={{ color: "#b42318", padding: 12 }}>{notificationSummaryError}</Text>
          </TouchableOpacity>
        )}
        {notificationListLoading && <ActivityIndicator color="#0077cc" />}
        {!!notificationListError && <TouchableOpacity onPress={() => setCount((value) => value + 1)}><Text style={{ color: "#b42318", padding: 12 }}>{notificationListError} タップして再試行</Text></TouchableOpacity>}
        {!notificationListLoading && !notificationListError && notifications.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyIcon}>🔔</Text>
            <Text style={styles.emptyTitle}>通知はありません</Text>
            <Text style={styles.emptyText}>
              {preferencesReady === false ? "通知設定を確認しています。通信状態を確認してください。" : preferences?.masterEnabled === false
                ? "通知設定がOFFのため、通知は表示されません。設定をONにすると履歴を再表示できます。"
                : "通知設定がONのお知らせ、予定、返信などがここに表示されます。"}
            </Text>
          </View>
        ) : (
          notifications.map((notification) => {
            const category = getNotificationCategory(notification.category);
            const isUnread = !notification.readAt;
            const checked = isUnread && !!selection?.has(notification.id);
            return (
              <View
                key={notification.id}
                style={[styles.card, isUnread && styles.cardUnread, checked && styles.checked,
                  selecting && !isUnread && styles.inactive]}
              >
                <TouchableOpacity
                  style={styles.cardMain}
                  activeOpacity={0.75}
                  accessibilityRole={selecting ? "checkbox" : "button"}
                  accessibilityState={selecting ? { checked, disabled: !isUnread || busy } : undefined}
                  disabled={busy || (selecting && !isUnread)}
                  onPress={() => selecting ? toggle(notification.id) : openNotification(notification)}
                >
                  {selecting && <Text style={styles.check}>{!isUnread ? "−" : checked ? "☑" : "☐"}</Text>}
                  <View style={styles.iconBox}>
                    <Text style={styles.iconText}>{category.icon}</Text>
                    {isUnread && <View style={styles.unreadDot} />}
                  </View>
                  <View style={styles.cardTextBox}>
                    <View style={styles.metaRow}>
                      <Text style={styles.categoryText}>{category.label}</Text>
                      <Text style={styles.timeText}>
                        {formatNotificationTime(notification.createdAt)}
                      </Text>
                    </View>
                    <Text style={styles.titleText}>{notification.title}</Text>
                    <Text style={styles.bodyText} numberOfLines={2}>
                      {notification.body}
                    </Text>
                    {!!notification.teamName && (
                      <Text style={styles.teamText}>🏢 {notification.teamName}</Text>
                    )}
                  </View>
                </TouchableOpacity>
                {!selecting && !busy && <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.openButton}
                    onPress={() => openNotification(notification)}
                  >
                    <Text style={styles.openButtonText}>{notification.target?.params?.supportCaseId ? "相談を見る" : notification.category === "operatorGuidance" ? "案内・やり取りを見る" : "対象を開く"}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.deleteButton}
                    onPress={() => confirmDismiss(notification)}
                  >
                    <Text style={styles.deleteButtonText}>削除</Text>
                  </TouchableOpacity>
                </View>}
              </View>
            );
          })
        )}
        {notificationListHasMore && <TouchableOpacity disabled={notificationListLoading} onPress={() => setCount((value) => value + 100)}><Text style={{ color: "#0077cc", padding: 15, textAlign: "center" }}>過去の通知を追加読み込み</Text></TouchableOpacity>}
      </ScrollView>
      {!!message && <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>}
      {selecting && <View style={styles.toolbar}>
        <TouchableOpacity disabled={disabled || !selected.length || notificationListLoading}
          style={[styles.choice, styles.primary, (disabled || !selected.length || notificationListLoading) && styles.inactive]}
          onPress={() => runRead(selected.map(item => item.id), session.current)}>
          <Text style={styles.primaryText}>{busy ? "既読にしています…" : "選択した" + selected.length + "件を既読"}</Text>
        </TouchableOpacity>
      </View>}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: "row", gap: 10, padding: 12, backgroundColor: "#fff" },
  choice: { flex: 1, minHeight: 46, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  outline: { borderWidth: 1, borderColor: "#0077cc" },
  primary: { backgroundColor: "#0077cc" },
  primaryText: { color: "#fff", fontWeight: "bold", fontSize: 15 },
  inactive: { opacity: 0.45 },
  checked: { borderColor: "#0077cc", backgroundColor: "#dbeeff" },
  check: { color: "#0077cc", fontSize: 24, marginRight: 4 },
  message: { padding: 14, backgroundColor: "#19384f", color: "#fff", textAlign: "center" },
  container: { flex: 1, backgroundColor: "#f4f7f6" },
  header: {
    minHeight: 64,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  backButton: { width: 72, paddingVertical: 10 },
  backButtonText: { color: "#0077cc", fontWeight: "bold", fontSize: 15 },
  headerTitleBox: { flex: 1, alignItems: "center" },
  headerTitle: { fontSize: 18, fontWeight: "bold", color: "#222" },
  headerSubtitle: { marginTop: 2, fontSize: 11, color: "#777" },
  settingsButton: { width: 72, alignItems: "flex-end", paddingVertical: 10 },
  settingsButtonText: { color: "#0077cc", fontWeight: "bold", fontSize: 14 },
  content: { padding: 14, paddingBottom: 40 },
  emptyCard: {
    marginTop: 60,
    padding: 28,
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 14,
  },
  emptyIcon: { fontSize: 38 },
  emptyTitle: { marginTop: 12, fontSize: 17, fontWeight: "bold", color: "#333" },
  emptyText: { marginTop: 8, color: "#777", textAlign: "center", lineHeight: 20 },
  card: {
    marginBottom: 12,
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    overflow: "hidden",
  },
  cardUnread: { borderColor: "#8ecdf2", backgroundColor: "#f4fbff" },
  cardMain: { padding: 14, flexDirection: "row" },
  iconBox: { width: 42, alignItems: "center" },
  iconText: { fontSize: 24 },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#e74c3c",
    marginTop: 7,
  },
  cardTextBox: { flex: 1, marginLeft: 8 },
  metaRow: { flexDirection: "row", alignItems: "center" },
  categoryText: { flex: 1, color: "#0077cc", fontSize: 11, fontWeight: "bold" },
  timeText: { color: "#999", fontSize: 10 },
  titleText: { marginTop: 5, color: "#222", fontSize: 15, fontWeight: "bold" },
  bodyText: { marginTop: 5, color: "#555", fontSize: 13, lineHeight: 19 },
  teamText: { marginTop: 7, color: "#777", fontSize: 11 },
  actionRow: {
    borderTopWidth: 1,
    borderTopColor: "#edf1f4",
    flexDirection: "row",
  },
  openButton: { flex: 1, padding: 11, alignItems: "center" },
  openButtonText: { color: "#0077cc", fontWeight: "bold", fontSize: 13 },
  deleteButton: { paddingHorizontal: 20, paddingVertical: 11 },
  deleteButtonText: { color: "#999", fontSize: 13 },
});
