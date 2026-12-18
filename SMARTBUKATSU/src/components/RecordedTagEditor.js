import React, { useEffect, useRef, useState } from "react";
import {
  Alert, BackHandler, Button, InputAccessoryView, Keyboard, KeyboardAvoidingView,
  Modal, Platform, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { normalizeClipSeconds, splitTagLabel } from "../utils/recordedTagEditing";

export default function RecordedTagEditor({ tag, options, preSec, postSec, inline, onClose, onCommit, onDetachedError }) {
  const [labels, setLabels] = useState(() => splitTagLabel(tag.label));
  const [custom, setCustom] = useState(tag.useCustomClipDuration === true);
  const [before, setBefore] = useState(() => normalizeClipSeconds(tag.preSeconds, preSec));
  const [after, setAfter] = useState(() => normalizeClipSeconds(tag.postSeconds, postSec));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const closed = useRef(false);
  const accessoryId = inline ? "fullscreenRecordedTagDone" : "recordedTagDoneAccessory";

  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);

  const close = () => {
    closed.current = true;
    Keyboard.dismiss();
    onClose();
  };

  useEffect(() => {
    if (!inline || Platform.OS !== "android") return undefined;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (confirmDelete && !saving.current) {
        setConfirmDelete(false);
      } else {
        close();
      }
      return true;
    });
    return () => subscription.remove();
  }, [inline, confirmDelete, onClose]);

  const report = (title, detail) => {
    if (closed.current) onDetachedError?.(detail);
    else if (inline) setMessage(detail);
    else Alert.alert(title, detail);
  };

  const commit = async (edit) => {
    if (saving.current) return;
    Keyboard.dismiss();
    setMessage("");
    saving.current = true;
    setBusy(true);
    try {
      const status = await onCommit(edit);
      if (status === "conflict") {
        report("タグが変更されました", "編集中にタグが更新されました。編集を開き直して、最新の内容を確認してください。");
      } else if (status === "pending") {
        report("処理中", "この切り抜きの処理結果を確認中です。少し待ってから最新の内容を確認してください。");
      } else if (status === "unavailable") {
        report("編集できません", "対象のタグが削除されたか、編集権限がありません。");
      }
    } catch {
      if (edit) {
        report("保存エラー", "タグを更新できませんでした。通信状態を確認して、もう一度お試しください。");
      } else {
        report("削除エラー", "切り抜きを削除できませんでした。");
      }
    } finally {
      saving.current = false;
      if (!closed.current) setBusy(false);
    }
  };

  const save = () => {
    if (!labels.length) {
      report("未選択", "タグを1件以上選択してください。");
      return;
    }
    return commit({
      label: labels.join(" + "),
      useCustomClipDuration: custom,
      ...(custom ? { preSeconds: before, postSeconds: after } : {}),
    });
  };

  const requestDelete = () => {
    if (inline) {
      Keyboard.dismiss();
      setMessage("");
      setConfirmDelete(true);
      return;
    }
    Alert.alert("切り抜きの削除", "この切り抜きを削除しますか？この操作は元に戻せません。", [
      { text: "キャンセル", style: "cancel" },
      { text: "削除する", style: "destructive", onPress: () => commit(null) },
    ]);
  };

  const renderLabel = (label, unregistered = false) => {
    const selected = labels.includes(label);
    return (
      <TouchableOpacity key={label} accessibilityRole="checkbox" accessibilityState={{ checked: selected }}
        disabled={busy} style={[styles.option, selected && styles.selectedOption, unregistered && styles.warningOption]}
        onPress={() => setLabels((current) => current.includes(label)
          ? current.filter((item) => item !== label) : [...current, label])}>
        <Text style={[styles.optionText, selected && styles.selectedText, unregistered && styles.warningText]}>
          {unregistered ? `⚠ ${label}` : label}
        </Text>
      </TouchableOpacity>
    );
  };

  const content = (
    <KeyboardAvoidingView style={[styles.overlay, !inline && styles.scrim]} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <ScrollView style={styles.panel} contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <Text accessibilityRole="header" style={styles.title}>切り取りタグを編集</Text>
        <Text style={styles.description}>切り取り位置はそのまま、タグだけを付けなおします。</Text>
        <View style={styles.options}>
          {options.map((label) => renderLabel(label))}
          {labels.filter((label) => !options.includes(label)).map((label) => renderLabel(label, true))}
        </View>
        <View style={styles.customSection}>
          <View style={styles.customHeader}>
            <Text style={styles.customTitle}>個別の切り抜き時間</Text>
            <Switch accessibilityLabel="個別の切り抜き時間" value={custom} onValueChange={setCustom} disabled={busy}
              trackColor={{ false: "#ccc", true: "#80bfff" }} thumbColor={custom ? "#0077cc" : "#f4f3f4"} />
          </View>
          <Text style={styles.customDescription}>OFFの場合は全体設定（前{preSec}秒・後{postSec}秒）を使用します。</Text>
          {custom && (
            <View style={styles.inputs}>
              {[["前", before, setBefore], ["後", after, setAfter]].map(([label, value, setValue]) => (
                <View key={label} style={styles.field}>
                  <Text style={styles.fieldText}>{label}</Text>
                  <TextInput accessibilityLabel={`切り抜きの${label}の秒数`} style={styles.input}
                    editable={!busy} keyboardType="number-pad" value={String(value)}
                    onChangeText={(text) => setValue(normalizeClipSeconds(text))}
                    selectTextOnFocus inputAccessoryViewID={accessoryId} />
                  <Text style={styles.fieldText}>秒</Text>
                </View>
              ))}
            </View>
          )}
        </View>
        {busy ? (
          <>
            <Text accessibilityRole="alert" style={styles.description}>
              {confirmDelete ? "削除結果を確認中です。" : "保存結果を確認中です。"}画面を閉じても処理は続きます。
            </Text>
            <View style={styles.buttons}>
              <TouchableOpacity accessibilityRole="button" style={styles.cancel} onPress={close}>
                <Text style={styles.cancelText}>閉じる</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : confirmDelete ? (
          <>
            <Text style={styles.deleteText}>この切り抜きを削除しますか？この操作は元に戻せません。</Text>
            <View style={styles.buttons}>
              <TouchableOpacity style={styles.cancel} onPress={() => setConfirmDelete(false)}>
                <Text style={styles.cancelText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.deleteButton} onPress={() => commit(null)}>
                <Text style={styles.deleteText}>削除する</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <>
            <TouchableOpacity style={styles.deleteButton} onPress={requestDelete}>
              <Text style={styles.deleteText}>この切り抜きを削除</Text>
            </TouchableOpacity>
            <View style={styles.buttons}>
              <TouchableOpacity style={styles.cancel} onPress={close}>
                <Text style={styles.cancelText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.save} onPress={save}>
                <Text style={styles.saveText}>保存</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
        {message ? <Text accessibilityRole="alert" style={styles.deleteText}>{message}</Text> : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );

  const accessory = Platform.OS === "ios" && (
    <InputAccessoryView nativeID={accessoryId}>
      <View style={styles.accessory}>
        <Button onPress={() => Keyboard.dismiss()} title="完了" />
      </View>
    </InputAccessoryView>
  );

  if (inline) {
    return (
      <SafeAreaView testID="fullscreen-recorded-tag-editor" accessibilityViewIsModal style={styles.inline}>
        {content}
        {accessory}
      </SafeAreaView>
    );
  }

  return (
    <Modal transparent animationType="fade" onRequestClose={close}
      supportedOrientations={["portrait", "landscape", "landscape-left", "landscape-right"]}>
      {content}
      {accessory}
    </Modal>
  );
}

const styles = StyleSheet.create({
  inline: { ...StyleSheet.absoluteFillObject, zIndex: 200, elevation: 20, backgroundColor: "rgba(0,0,0,0.5)" },
  overlay: { flex: 1, justifyContent: "center", alignItems: "center" },
  scrim: { backgroundColor: "rgba(0,0,0,0.5)" },
  panel: { width: "85%", maxHeight: "80%", flexGrow: 0, backgroundColor: "#fff", borderRadius: 12 },
  body: { padding: 20 },
  title: { fontSize: 18, fontWeight: "bold", marginBottom: 15, color: "#333", textAlign: "center" },
  description: { color: "#666", fontSize: 12, lineHeight: 18, marginBottom: 12, textAlign: "center" },
  options: { flexDirection: "row", flexWrap: "wrap", marginBottom: 10 },
  option: {
    backgroundColor: "#f0f0f0", borderWidth: 1, borderColor: "#ddd", borderRadius: 18,
    paddingHorizontal: 12, paddingVertical: 8, marginRight: 8, marginBottom: 8,
  },
  selectedOption: { backgroundColor: "#0077cc", borderColor: "#0077cc" },
  optionText: { color: "#333", fontSize: 13, fontWeight: "bold" },
  selectedText: { color: "#fff" },
  warningOption: { backgroundColor: "#fff4d6", borderColor: "#f1c40f" },
  warningText: { color: "#9a6700" },
  customSection: { backgroundColor: "#f7f9fb", borderWidth: 1, borderColor: "#d9e2ec", borderRadius: 10, padding: 12, marginTop: 4 },
  customHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  customTitle: { fontSize: 14, color: "#333", fontWeight: "bold" },
  customDescription: { color: "#666", fontSize: 11, lineHeight: 16, marginTop: 6 },
  inputs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", marginTop: 12 },
  field: { flexDirection: "row", alignItems: "center", marginHorizontal: 6, marginBottom: 4 },
  fieldText: { fontSize: 13, color: "#555", marginHorizontal: 4 },
  input: {
    backgroundColor: "#f9f9f9", borderWidth: 1, borderColor: "#ddd", borderRadius: 6, minWidth: 40,
    textAlign: "center", paddingVertical: 6, fontSize: 14, color: "#0077cc", fontWeight: "bold",
  },
  deleteButton: { alignSelf: "flex-start", marginTop: 16, paddingVertical: 8, paddingHorizontal: 4 },
  deleteText: { color: "#c0392b", fontSize: 13, fontWeight: "bold" },
  buttons: { flexDirection: "row", justifyContent: "flex-end", marginTop: 20 },
  cancel: { paddingVertical: 10, paddingHorizontal: 15, marginRight: 10 },
  cancelText: { color: "#888", fontWeight: "bold", fontSize: 14 },
  save: { backgroundColor: "#0077cc", paddingVertical: 10, paddingHorizontal: 20, borderRadius: 8 },
  saveText: { color: "#fff", fontWeight: "bold", fontSize: 14 },
  accessory: { backgroundColor: "#e5e5ea", alignItems: "flex-end", paddingHorizontal: 10 },
});
