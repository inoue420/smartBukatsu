import React, { useEffect, useRef, useState } from "react";
import { Alert, AppState, Linking, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { ResizeMode, Video } from "expo-av";
import { checkVideo, connectYoutube, describeConnection, discardUploadRegistration, disconnectYoutube,
  getBackgroundUploadPrototype,
  getUploadedVideoUrl, inspectVideo, loadUpload, loadUploadRegistration, runUploadOperation, sendUpload,
  startUpload } from "../services/youtubeUploadService";

const activeOperations = new Set();
const missingTitleMessage = "動画名を入力してください。";
const privacyLabels = { unlisted: "限定公開", public: "公開", private: "非公開" };
const phases = { processing: "YouTubeで処理中", uploaded: "YouTubeで処理中", succeeded: "YouTubeの処理が完了",
  processed: "YouTubeの処理が完了", failed: "YouTubeの処理に失敗", rejected: "YouTubeが投稿を拒否",
  terminated: "YouTubeの処理が停止", deleted: "削除済み", unavailable: "削除またはアクセス制限" };

function Button({ title, onPress, disabled, selected }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: !!disabled, selected: !!selected }}
    onPress={onPress} disabled={disabled} style={[s.button, selected && s.selected, disabled && s.disabled]}>
    <Text style={selected ? s.selectedText : s.buttonText}>{title}</Text>
  </TouchableOpacity>;
}

// Unlinking remains available to the original uploader after a role or team change.
export function YoutubeConnectionControl({ uid }) {
  const [grant, setGrant] = useState(null);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let current = true;
    if (uid) loadUpload({ uid }, "connection").then(value => { if (current) setGrant(value); }).catch(() => {});
    return () => { current = false; };
  }, [uid]);
  if (!grant) return null;
  return <Button title="YouTube連携を解除" disabled={working} onPress={() =>
    Alert.alert("Google連携を解除しますか？", "端末の投稿記録と再開情報を削除します。YouTube上の動画は引き続きご自身が管理します。",
      [{ text: "戻る", style: "cancel" }, { text: "解除する", onPress: async () => {
        setWorking(true);
        const owner = { uid, teamId: grant.teamId };
        try { await runUploadOperation(owner, () => disconnectYoutube(owner, grant)); setGrant(null); }
        catch { Alert.alert("連携解除を確認できません", "通信環境を確認して再試行してください。"); }
        finally { setWorking(false); }
      } }])} />;
}

export default function YoutubeUploadPanel({ owner, draft, job, interrupted, allowed, locked = false,
  onOperationStart, onJobLoaded, onJobLoadError, onApplyResult }) {
  const key = JSON.stringify([owner.uid, owner.teamId]);
  const live = useRef(false);
  const abort = useRef(null);
  const backgroundTransfer = useRef(false);
  const callbacks = useRef({});
  callbacks.current = { onOperationStart, onJobLoaded, onJobLoadError, onApplyResult };
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [working, setWorking] = useState(false);
  const busy = working || locked;
  const [grant, setGrant] = useState(null);
  const complete = !!getUploadedVideoUrl(job);
  const canResume = !!job?.session && !job.videoId;
  const showPanel = expanded || !!job || interrupted;
  const [source, setSource] = useState(null);
  const title = draft.title?.trim() ?? "";
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState("unlisted");
  const [kids, setKids] = useState(null);
  const [accepted, setAccepted] = useState(false);
  const [review, setReview] = useState(false);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState(null);
  const [confirmedBytes, setConfirmedBytes] = useState(null);
  let recordMessage;
  if (complete) recordMessage = "YouTube投稿済み。アプリへの登録は下の作成ボタンで確定します。";
  else if (!allowed) recordMessage = "投稿権限を確認できません。投稿記録を閉じるとURL入力に戻れます。";
  else if (canResume) recordMessage = grant?.channelId ? "送信を続けるには「同じ投稿を再開」を押してください。" :
    "元のYouTubeチャンネルに連携すると送信を再開できます。";
  else recordMessage = "投稿開始を確認できません。動画を確認して再試行するか、投稿記録を閉じてURL入力に戻れます。";

  useEffect(() => {
    live.current = true;
    let current = true;
    loadUpload(owner, "connection").then(connection => {
      if (current) setGrant(connection);
    }).catch(() => { if (current) setMessage("端末のGoogle連携情報を確認できません。"); })
      .finally(() => { if (current) setReady(true); });
    const subscription = AppState.addEventListener("change", state => {
      if (state === "background" && !backgroundTransfer.current) abort.current?.abort();
    });
    const native = getBackgroundUploadPrototype?.();
    const completion = native?.getCompletedVideo ? native.addListener("onUploadResult", async ({ projectId }) => {
      try {
        const saved = await loadUploadRegistration(owner);
        if (current && saved?.projectId === projectId && getUploadedVideoUrl(saved)) {
          callbacks.current.onJobLoaded(saved);
        }
      } catch {
        if (current) callbacks.current.onJobLoadError();
      }
    }) : null;
    return () => {
      current = false;
      live.current = false;
      abort.current?.abort();
      subscription.remove();
      completion?.remove();
    };
  }, [key]);
  useEffect(() => {
    if (!allowed || !showPanel || !grant || grant.channelId) return undefined;
    let current = true;
    describeConnection(owner, grant).then(info => { if (current) setGrant(info); })
      .catch(() => { if (current) setMessage("Googleとの連携を確認できません。通信環境を確認し、必要に応じて再連携してください。"); });
    return () => { current = false; };
  }, [key, allowed, showPanel, grant]);

  function check() {
    if (!live.current) throw new Error("利用画面が変わりました。");
  }
  function reportError(error) {
    if (!live.current) return;
    if (error.details?.reconnect && grant) setGrant({ connection: grant.connection });
    setMessage(error.message || "操作に失敗しました。");
  }

  async function run(task, operation) {
    if (!live.current || locked) return;
    if (activeOperations.has(key)) { setMessage("前の操作の終了後にもう一度お試しください。"); return; }
    if (operation && !callbacks.current.onOperationStart(operation)) return;
    activeOperations.add(key);
    setWorking(true);
    setMessage("");
    let result;
    try { result = await (operation ? runUploadOperation(owner, task) : task()); }
    catch (error) { reportError(error); }
    finally {
      if (operation && live.current) {
        try {
          const saved = await loadUploadRegistration(owner);
          if (live.current) callbacks.current.onJobLoaded(saved, operation);
        } catch {
          if (live.current) callbacks.current.onJobLoadError();
        }
      }
      if (operation === "upload" && result?.videoId && live.current) {
        try { await status(result); }
        catch (error) { reportError(error); }
      }
      activeOperations.delete(key);
      if (live.current) setWorking(false);
    }
  }
  async function pick() {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["videos"], allowsEditing: false,
      videoExportPreset: ImagePicker.VideoExportPreset.Passthrough });
    check();
    if (result.canceled) return;
    setSource(inspectVideo(result.assets[0]));
    setAccepted(false);
    setReview(false);
    setKids(null);
    setPrivacy("unlisted");
    setDescription("");
  }
  async function status(saved) {
    const result = await checkVideo(owner, grant, saved.videoId);
    check();
    setMessage((phases[result.phase] || "YouTubeでの処理状況は未確認") +
      (result.privacy ? "（" + (privacyLabels[result.privacy] || result.privacy) + "）" : ""));
  }
  async function upload(publicConfirmed) {
    const controller = new AbortController();
    abort.current = controller;
    if (AppState.currentState === "background") controller.abort();
    try {
      check();
      if (job && job.channelId !== grant.channelId) throw new Error("元の投稿チャンネルに連携し直してください。");
      if (!canResume && !title) throw new Error(missingTitleMessage);
      const saved = canResume ? await loadUpload(owner, "job") : await startUpload(owner, grant, source,
        { title, description, privacy, kids, accepted, publicConfirmed }, draft, job);
      check();
      if (canResume && (saved?.projectId !== job.projectId || saved.channelId !== grant.channelId)) {
        throw new Error("端末の投稿記録が変わりました。内容を確認してから続けてください。");
      }
      if (getUploadedVideoUrl(saved)) return saved;
      const prototype = getBackgroundUploadPrototype?.();
      backgroundTransfer.current = !!prototype;
      setConfirmedBytes(null);
      setProgress(0);
      return await sendUpload(owner, grant, saved, controller.signal,
        (ratio, received) => {
          if (!live.current) return;
          setProgress(Math.floor(ratio * 100));
          if (received != null) setConfirmedBytes(received);
        }, check, prototype);
    } finally {
      abort.current = null;
      backgroundTransfer.current = false;
      if (live.current) setProgress(null);
    }
  }
  function discard() {
    Alert.alert("端末の投稿記録を閉じますか？", "送信結果が不明な場合は先にYouTube Studioを確認してください。投稿済みの動画はYouTubeに残ります。",
      [{ text: "戻る", style: "cancel" }, { text: "確認して閉じる", onPress: () => run(async () => {
        await discardUploadRegistration(owner); check(); setSource(null); setAccepted(false); setReview(false);
      }, "clear") }]);
  }
  if (!ready && !showPanel) return message ? <Text>{message}</Text> : null;
  return <View style={s.panel}>
    {!showPanel ? <Button title="YouTubeへアップロード" disabled={busy} onPress={() => setExpanded(true)} /> : <>
      <Text style={s.heading}>YouTubeへアップロード</Text>
      {grant?.title && <Text>投稿先　{grant.title}</Text>}
      {ready && allowed && !grant?.channelId && <Button title={grant ? "チャンネルに再連携" : "自分のYouTubeチャンネルを連携"} disabled={busy} onPress={() => run(async () => {
        const connected = await connectYoutube(owner, check, job?.channelId); check(); if (connected) setGrant(connected);
      })} />}
      {allowed && grant?.channelId && !complete && !canResume && <>
        {!review && <Button title={source ? "動画を選び直す" : "端末の動画を選ぶ"} disabled={busy} onPress={() => run(pick)} />}
        {source && <>
          <Text>{source.name}（{Math.ceil(source.size / 1048576)} MiB）</Text>
          <Video source={{ uri: source.uri }} useNativeControls shouldPlay={false} resizeMode={ResizeMode.CONTAIN}
            style={{ width: "100%", height: 180 }} />
          {!title && <Text accessibilityLiveRegion="polite">{missingTitleMessage}</Text>}
          {!review ? <>
          <Text>説明</Text>
          <TextInput accessibilityLabel="YouTube動画の説明" style={s.input} value={description} onChangeText={setDescription} editable={!busy} multiline />
          <Text>公開範囲</Text>
          <View style={s.row}>{Object.entries(privacyLabels).map(([value, label]) =>
            <Button key={value} title={label} selected={privacy === value} disabled={busy} onPress={() => setPrivacy(value)} />)}</View>
          <Text>{privacy === "unlisted" ? "リンクを知る人は視聴・再共有できます。" : privacy === "private" ?
            "YouTubeで許可された人のみ視聴でき、チーム内でも再生できない場合があります。" : "誰でも検索・視聴・再共有できます。"}</Text>
          <Text>この動画は子どもを主な視聴者として制作しましたか？</Text>
          <View style={s.row}>{[true, false].map(value => <Button key={String(value)} title={value ? "はい" : "いいえ"}
            selected={kids === value} disabled={busy} onPress={() => setKids(value)} />)}</View>
          <Button title={accepted ? "確認済み：撮影・掲載の許可" : "撮影・掲載の許可を確認"} selected={accepted}
            disabled={busy} onPress={() => setAccepted(!accepted)} />
          <Button title="投稿内容を確認" disabled={busy || !title || kids === null || !accepted} onPress={() => setReview(true)} />
          </> : <>
          <Text style={s.heading}>{privacy === "public" ? "全世界に公開しますか？" : "YouTubeへの投稿確認"}</Text>
          <Text>{title}</Text>
          {!!description && <Text>{description}</Text>}
          <Text>{privacyLabels[privacy]} · {kids ? "子ども向け" : "子ども向けではない"}</Text>
          {privacy === "public" && <Text>誰でも検索・視聴・再共有できます。</Text>}
          <Text>投稿すると、コンテンツがYouTube利用規約（コミュニティ ガイドラインを含む）に準拠していることを表明します。他者の著作権・プライバシーを侵害しないでください。</Text>
          <Text accessibilityRole="link" style={s.link} onPress={() => Linking.openURL("https://m.youtube.com/terms")}>YouTube利用規約</Text>
          <Button title={privacy === "public" ? "公開で投稿する" : "この内容で投稿する"} disabled={busy || !title}
            onPress={() => run(() => upload(privacy === "public"), "upload")} />
          <Button title="編集に戻る" disabled={busy} onPress={() => setReview(false)} />
          </>}
        </>}
      </>}
      {(job || interrupted) && <>{job?.title && <Text>{job.title} · {privacyLabels[job.privacy]}</Text>}
        {progress === null && <Text accessibilityLiveRegion="polite">{recordMessage}</Text>}
        {complete ? <>
          <Button title="取得済みURLを入力欄に反映" disabled={locked} onPress={() => callbacks.current.onApplyResult(job)} />
          {allowed && grant?.channelId && <Button title="YouTubeの処理状況を確認" disabled={busy} onPress={() => run(() => status(job))} />}
        </> : canResume && allowed && grant?.channelId && <Button title="同じ投稿を再開" disabled={busy} onPress={() => run(() => upload(false), "upload")} />}
        <Button title="端末の投稿記録を閉じる" disabled={busy} onPress={discard} />
      </>}
      {grant && <Button title="Google連携を解除" disabled={busy} onPress={() => Alert.alert("Google連携を解除しますか？",
        "端末の再開情報と投稿記録を削除します。YouTube上の動画を削除する場合はYouTubeで操作してください。",
        [{ text: "戻る", style: "cancel" }, { text: "連携を解除", onPress: () => run(async () => {
          await disconnectYoutube(owner, grant); check(); setGrant(null); setSource(null); setReview(false);
        }, "clear") }])} />}
      {progress !== null && <><Text>送信中　{progress}%</Text><Button title="一時停止" onPress={() => abort.current?.abort()} /></>}
    </>}
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {confirmedBytes !== null && <Text>転送開始時にYouTubeが受信済みのデータ　{confirmedBytes} B</Text>}
  </View>;
}

const s = StyleSheet.create({
  panel: { gap: 8, paddingVertical: 8 },
  heading: { fontSize: 16, fontWeight: "bold" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  button: { alignSelf: "flex-start", borderColor: "#17669a", borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6 },
  selected: { backgroundColor: "#17669a" }, selectedText: { color: "#fff" }, buttonText: { color: "#135581" },
  disabled: { opacity: 0.5 }, input: { backgroundColor: "#fff", padding: 8, borderWidth: 1, borderColor: "#777", borderRadius: 5 },
  link: { color: "#135581", textDecorationLine: "underline" },
});
