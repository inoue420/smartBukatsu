import React, { useEffect, useRef, useState } from "react";
import { Alert, AppState, Linking, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import Constants from "expo-constants";
import * as ImagePicker from "expo-image-picker";
import { ResizeMode, Video } from "expo-av";
import { openBrowserAsync } from "expo-web-browser";
import { checkVideo, connectYoutube, describeConnection, discardUploadRegistration, disconnectYoutube,
  getBackgroundUploadModule,
  getUploadedVideoUrl, inspectVideo, loadUpload, loadUploadRegistration, runUploadOperation, sendUpload,
  startUpload } from "../services/youtubeUploadService";

const activeOperations = new Set();
const MOBILE_DATA_WARNING_BYTES = 1_000_000_000;
const LONG_UPLOAD_DURATION_MS = 15 * 60 * 1000;
const YOUTUBE_PHONE_VERIFICATION_URL = "https://www.youtube.com/verify";
const YOUTUBE_FEATURE_ELIGIBILITY_URL = "https://www.youtube.com/account_features";
const YOUTUBE_CHANNEL_CREATION_URL = "https://m.youtube.com/create_channel?chromeless=1&next=/channel_creation_done";
const YOUTUBE_CHANNEL_HELP_URL = "https://support.google.com/youtube/answer/1646861?hl=ja";
const missingTitleMessage = "動画名を入力してください。";
const privacyLabels = { unlisted: "限定公開", public: "公開", private: "非公開" };
const phases = { processing: "YouTubeで処理中", uploaded: "YouTubeで処理中", succeeded: "YouTubeの処理が完了",
  processed: "YouTubeの処理が完了", failed: "YouTubeの処理に失敗", rejected: "YouTubeが投稿を拒否",
  terminated: "YouTubeの処理が停止", deleted: "削除済み", unavailable: "削除またはアクセス制限" };

async function confirmUploadConnection(size) {
  const network = await NetInfo.refresh().catch(() => null);
  const reachable = network?.isInternetReachable;
  if (reachable === false || (reachable !== true && (network?.isConnected === false || network?.type === "none"))) {
    throw new Error("インターネットに接続してから、もう一度お試しください。");
  }
  if (!(size > MOBILE_DATA_WARNING_BYTES) || (network?.type === "wifi" && network.isConnected === true)) return true;
  const title = network?.isConnected === true && network.type !== "unknown" && network.type !== "wifi"
    ? "Wi-Fiに接続されていません" : "Wi-Fi接続を確認できません";
  return new Promise(resolve => {
    Alert.alert(title, `動画の容量は約 ${(size / MOBILE_DATA_WARNING_BYTES).toFixed(2)} GB（1 GB超）です。アップロードには大量のデータ通信を使用する場合があります。このまま続けますか？`,
      [{ text: "戻る", style: "cancel", onPress: () => resolve(false) },
        { text: "アップロードする", onPress: () => resolve(true) }],
      { cancelable: true, onDismiss: () => resolve(false) });
  });
}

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

export default function YoutubeUploadPanel({ owner, draft, job, interrupted, allowed, hasVideoUrl = false, locked = false, isCurrentForm,
  onOperationStart, onJobLoaded, onJobLoadError, onApplyResult, onSelectionChange }) {
  const key = JSON.stringify([owner.uid, owner.teamId]);
  const live = useRef(false);
  const abort = useRef(null);
  const backgroundTransfer = useRef(false);
  const recheckOnReturn = useRef(false);
  const callbacks = useRef({});
  const [connectionLoad, setConnectionLoad] = useState("loading");
  const ready = connectionLoad !== "loading";
  const [expanded, setExpanded] = useState(false);
  const [working, setWorking] = useState(false);
  const busy = working || locked;
  const [grant, setGrant] = useState(null);
  const [connectionCheckFailed, setConnectionCheckFailed] = useState(false);
  const complete = !!getUploadedVideoUrl(job);
  const canResume = !!job?.session && !job.videoId;
  const linkedToJobChannel = !!grant?.channelId && grant.channelId === job?.channelId;
  const needsOriginalChannel = !complete && !!job?.channelId && !linkedToJobChannel;
  const showPanel = expanded || !!job || interrupted;
  const canCreateChannel = allowed && showPanel && connectionLoad === "loaded" &&
    !grant && !job && !interrupted && !hasVideoUrl;
  const [channelGuide, setChannelGuide] = useState(null);
  const [source, setSource] = useState(null);
  const title = draft.title?.trim() ?? "";
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState("unlisted");
  const [kids, setKids] = useState(null);
  const [accepted, setAccepted] = useState(false);
  const [review, setReview] = useState(false);
  const [showVerificationPreview, setShowVerificationPreview] = useState(false);
  const canPreviewVerification = __DEV__ || Constants.expoConfig?.scheme === "smartbukatsu-dev";
  const verificationPreview = canPreviewVerification && showVerificationPreview;
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState(null);
  const [confirmedBytes, setConfirmedBytes] = useState(null);
  const longUploadsStatus = grant?.longUploadsStatus;
  const requiresEligibility = source?.duration > LONG_UPLOAD_DURATION_MS;
  const canPost = allowed && !!grant?.channelId && !!source && !!title && kids !== null && accepted &&
    (!requiresEligibility || longUploadsStatus === "allowed");
  callbacks.current = { onOperationStart, onJobLoaded, onJobLoadError, onApplyResult, onSelectionChange, refreshEligibility,
    canPost, title, allowed, canCreateChannel, requiredChannelId: job?.channelId };
  let recordMessage;
  if (complete) recordMessage = "YouTube投稿済み。アプリへの登録は下の作成ボタンで確定します。";
  else if (!allowed) recordMessage = "投稿権限を確認できません。投稿記録を閉じるとURL入力に戻れます。";
  else if (needsOriginalChannel) recordMessage = "「元のチャンネルに再連携」から、投稿記録を残したまま元のYouTubeチャンネルに連携できます。";
  else if (canResume && linkedToJobChannel) recordMessage = "送信を続けるには「同じ投稿を再開」を押してください。";
  else recordMessage = "投稿開始を確認できません。動画を確認して再試行するか、投稿記録を閉じてURL入力に戻れます。";

  useEffect(() => {
    live.current = true;
    let current = true;
    loadUpload(owner, "connection").then(connection => {
      if (current) {
        setGrant(connection);
        setConnectionLoad("loaded");
      }
    }).catch(() => {
      if (current) {
        setConnectionLoad("failed");
        setMessage("端末のGoogle連携情報を確認できません。");
      }
    });
    const subscription = AppState.addEventListener("change", state => {
      if (state === "background" && !backgroundTransfer.current) abort.current?.abort();
      if (state === "active" && recheckOnReturn.current) {
        recheckOnReturn.current = false;
        void callbacks.current.refreshEligibility();
      }
    });
    const native = getBackgroundUploadModule?.();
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
    if (!allowed || !showPanel || !grant?.connection || grant.channelId || grant.requiresReconnect) return undefined;
    let current = true;
    setConnectionCheckFailed(false);
    describeConnection(owner, grant).then(info => { if (current) setGrant(info); })
      .catch(error => {
        if (!current) return;
        if (error.details?.reconnect) reportError(error);
        else {
          setConnectionCheckFailed(true);
          setMessage("投稿先チャンネルの情報を取得できませんでした。通信環境を確認して「投稿資格を再確認」を押してください。");
        }
      });
    return () => { current = false; };
  }, [key, allowed, showPanel, grant]);

  function isCurrent() {
    return live.current && (isCurrentForm?.() ?? true);
  }
  function check() {
    if (!isCurrent()) throw new Error("利用画面が変わりました。");
  }
  function reportError(error) {
    if (!isCurrent()) return;
    if (error.details?.reconnect && grant) setGrant({ connection: grant.connection, requiresReconnect: true });
    setMessage(error.message || "操作に失敗しました。");
  }

  async function run(task, operation) {
    if (!isCurrent() || locked) return;
    if (activeOperations.has(key)) { setMessage("前の操作の終了後にもう一度お試しください。"); return; }
    activeOperations.add(key);
    setWorking(true);
    setMessage("");
    let result;
    let started = false;
    try {
      if (operation === "upload") {
        if (!canResume && !canPost) return;
        if (!await confirmUploadConnection((canResume ? job.source : source)?.size)) return;
        if (AppState.currentState === "background" ||
            (!canResume && (!callbacks.current.canPost || callbacks.current.title !== title))) return;
      }
      check();
      if (operation) {
        if (!callbacks.current.onOperationStart(operation)) return;
        started = true;
      }
      result = await (operation ? runUploadOperation(owner, task) : task());
    }
    catch (error) { reportError(error); }
    finally {
      if (started && isCurrent()) {
        try {
          const saved = await loadUploadRegistration(owner);
          if (isCurrent()) callbacks.current.onJobLoaded(saved, operation);
        } catch {
          if (isCurrent()) callbacks.current.onJobLoadError();
        }
      }
      if (operation === "upload" && result?.videoId && isCurrent()) {
        try { await status(result); }
        catch (error) { reportError(error); }
      }
      activeOperations.delete(key);
      if (isCurrent()) setWorking(false);
    }
  }
  function selectSource(video) {
    callbacks.current.onSelectionChange?.(!!video);
    setSource(video);
    setReview(false);
    setShowVerificationPreview(false);
  }
  function refreshEligibility() {
    if (!allowed || !grant?.connection || grant.requiresReconnect) return;
    return run(async () => {
      const info = await describeConnection(owner, grant);
      check();
      setGrant(info);
    });
  }
  async function openEligibilityPage(url, recheck = true) {
    recheckOnReturn.current = recheck;
    try { await Linking.openURL(url); }
    catch {
      recheckOnReturn.current = false;
      if (live.current) setMessage("YouTubeの確認画面を開けませんでした。もう一度お試しください。");
    }
  }
  function connect() {
    const requiredChannelId = job?.channelId;
    const checkConnection = () => {
      check();
      if (!callbacks.current.allowed || callbacks.current.requiredChannelId !== requiredChannelId) {
        throw new Error("投稿権限または投稿記録が変わりました。");
      }
    };
    return run(async () => {
      try {
        checkConnection();
        const connected = await connectYoutube(owner, checkConnection, requiredChannelId);
        checkConnection();
        if (connected) {
          setGrant(connected);
          setChannelGuide(null);
        }
      } catch (error) {
        checkConnection();
        const reason = error.details?.reason;
        if (callbacks.current.canCreateChannel &&
            (reason === "youtube-signup-required" || reason === "youtube-channel-not-found")) {
          setChannelGuide(current => current === "instructions" ? current : "offer");
        } else {
          setChannelGuide(current => current === "offer" ? null : current);
        }
        throw error;
      }
    });
  }
  function openChannelPage(url) {
    return run(async () => {
      if (!callbacks.current.canCreateChannel) return;
      const result = await openBrowserAsync(url, { createTask: false }).catch(() => null);
      if (!result || result.type === "locked") {
        throw new Error("YouTubeのページを開けませんでした。もう一度お試しください。");
      }
    });
  }
  async function pick() {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["videos"], allowsEditing: false,
      videoExportPreset: ImagePicker.VideoExportPreset.Passthrough });
    check();
    if (result.canceled) return;
    selectSource(inspectVideo(result.assets[0]));
    setAccepted(false);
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
      if (!canResume && !canPost) throw new Error("動画名・投稿設定・投稿資格を確認してください。");
      const saved = canResume ? await loadUpload(owner, "job") : await startUpload(owner, grant, source,
        { title, description, privacy, kids, accepted, publicConfirmed }, draft, job);
      check();
      if (canResume && (saved?.projectId !== job.projectId || saved.channelId !== grant.channelId)) {
        throw new Error("端末の投稿記録が変わりました。内容を確認してから続けてください。");
      }
      if (getUploadedVideoUrl(saved)) return saved;
      const native = getBackgroundUploadModule?.();
      backgroundTransfer.current = !!native;
      setConfirmedBytes(null);
      setProgress(0);
      return await sendUpload(owner, grant, saved, controller.signal,
        (ratio, received) => {
          if (!live.current) return;
          setProgress(Math.floor(ratio * 100));
          if (received != null) setConfirmedBytes(received);
        }, check, native);
    } finally {
      abort.current = null;
      backgroundTransfer.current = false;
      if (live.current) setProgress(null);
    }
  }
  function discard() {
    Alert.alert("端末の投稿記録を閉じますか？", "送信結果が不明な場合は先にYouTube Studioを確認してください。投稿済みの動画はYouTubeに残ります。",
      [{ text: "戻る", style: "cancel" }, { text: "確認して閉じる", onPress: () => run(async () => {
        await discardUploadRegistration(owner); check(); selectSource(null); setAccepted(false);
      }, "clear") }]);
  }
  if (!ready && !showPanel) return message ? <Text>{message}</Text> : null;
  const featureEligibilityLink = <Button title="YouTubeの機能の利用資格を開く" disabled={busy}
    onPress={() => openEligibilityPage(YOUTUBE_FEATURE_ELIGIBILITY_URL, !verificationPreview)} />;
  const verificationNotice = <>
    <Text>15分を超える動画を投稿するには、投稿先のYouTubeチャンネルで長時間投稿を有効にする必要があります。このチャンネルは、所有者が電話番号を確認すると有効にできます。</Text>
    <Text>1. 下のボタンを押すと、YouTube公式の電話番号確認画面が開きます。投稿先と同じチャンネルを選んでください。</Text>
    <Button title="YouTubeで電話番号を確認" disabled={busy}
      onPress={() => openEligibilityPage(YOUTUBE_PHONE_VERIFICATION_URL, !verificationPreview)} />
    <Text>2. SMSまたは音声通話で受け取った確認コードを、YouTubeの画面に入力してください。</Text>
    <Text>3. 確認が終わったらSMARTBUKATSUに戻ってください。長時間投稿の資格を自動で確認します。案内が残る場合は「投稿資格を再確認」を押してください。</Text>
    <Text>有効になったかは「機能の利用資格」で確認できます。パソコンでは、YouTube Studioの「設定」→「チャンネル」→「機能の利用資格」→「中級者向け機能」でも確認できます。</Text>
    {featureEligibilityLink}
  </>;
  return <View style={s.panel}>
    {!showPanel ? <Button title="YouTubeへアップロード" disabled={busy} onPress={() => setExpanded(true)} /> : <>
      <Text style={s.heading}>YouTubeへアップロード</Text>
      {!needsOriginalChannel && grant?.title && <Text>投稿先　{grant.title}</Text>}
      {ready && allowed && grant?.connection && !grant.channelId && !grant.requiresReconnect && connectionCheckFailed &&
        <Button title="投稿資格を再確認" disabled={busy} onPress={refreshEligibility} />}
      {ready && allowed && (!grant?.channelId || needsOriginalChannel) && (!canCreateChannel || !channelGuide) &&
        <Button title={job?.channelId ? "元のチャンネルに再連携" : grant ? "チャンネルに再連携" : "自分のYouTubeチャンネルを連携"}
          disabled={busy} onPress={connect} />}
      {canCreateChannel && (channelGuide === "instructions" ? <>
        <Text>今お使いのGoogleアカウントで作成できます。動画の投稿に使うアカウントを選び、チャンネル名とハンドル（@から始まる名前）を設定してください。作成したらこの画面に戻ってください。</Text>
        <Button title="YouTubeでチャンネルを作成" disabled={busy} onPress={() => openChannelPage(YOUTUBE_CHANNEL_CREATION_URL)} />
        <Text>連携するときは、チャンネルを作成したGoogleアカウントを選んでください。</Text>
        <Button title="作成したチャンネルを連携" disabled={busy} onPress={connect} />
        <Button title="別のアカウントで連携" disabled={busy} onPress={connect} />
        <Button title="YouTube公式ヘルプ" disabled={busy} onPress={() => openChannelPage(YOUTUBE_CHANNEL_HELP_URL)} />
        <Button title="チャンネル作成の案内を閉じる" disabled={busy} onPress={() => { setChannelGuide(null); setMessage(""); }} />
      </> : <>
        <Button title={channelGuide === "offer" ? "チャンネルを作成" : "初めての方：YouTubeチャンネルを作成"}
          disabled={busy} onPress={() => setChannelGuide("instructions")} />
        {channelGuide === "offer" && <Button title="別のアカウントで連携" disabled={busy} onPress={connect} />}
      </>)}
      {allowed && grant?.channelId && !needsOriginalChannel && !complete && !canResume && <>
        {!review && <Button title={source ? "動画を選び直す" : "端末の動画を選ぶ"} disabled={busy} onPress={() => run(pick)} />}
        {source && <>
          <Text>{source.name}（{Math.ceil(source.duration / 60000)}分・{Math.ceil(source.size / 1048576)} MiB）</Text>
          <Video source={{ uri: source.uri }} useNativeControls shouldPlay={false} resizeMode={ResizeMode.CONTAIN}
            style={{ width: "100%", height: 180 }} />
          {!job && !interrupted && <Button title="端末の動画選択を取り消す" disabled={busy} onPress={() => selectSource(null)} />}
          {!verificationPreview && requiresEligibility && longUploadsStatus !== "allowed" && <>
            {longUploadsStatus === "eligible" ? verificationNotice : longUploadsStatus === "disallowed" ? <>
              <Text>このチャンネルではYouTubeが長時間投稿を制限しています。電話番号の確認だけでは解除できません。投稿先と同じチャンネルで「機能の利用資格」を開き、表示される制限や手続きを確認してください。</Text>
              {featureEligibilityLink}
              <Text>電話番号を確認済みの場合は、YouTube Studioに著作権の申し立てや違反警告が表示されていないか確認してください。制限が解除されたら、アプリに戻って「投稿資格を再確認」を押してください。</Text>
            </> : <>
              <Text>投稿先チャンネルの長時間投稿資格を確認できません。チャンネル所有者のアカウントで連携しているか確認し、同じチャンネルの「機能の利用資格」を開いてください。</Text>
              {featureEligibilityLink}
            </>}
            <Button title="投稿資格を再確認" disabled={busy} onPress={refreshEligibility} />
          </>}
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
          <Button title="投稿内容を確認" disabled={busy || !canPost} onPress={() => setReview(true)} />
          </> : verificationPreview ? <>
          <Text style={s.heading}>YouTubeで電話番号を確認（開発版の表示確認）</Text>
          {verificationNotice}
          <Button title="投稿確認に戻る" onPress={() => setShowVerificationPreview(false)} />
          </> : <>
          <Text style={s.heading}>{privacy === "public" ? "全世界に公開しますか？" : "YouTubeへの投稿確認"}</Text>
          <Text>{title}</Text>
          {!!description && <Text>{description}</Text>}
          <Text>{privacyLabels[privacy]} · {kids ? "子ども向け" : "子ども向けではない"}</Text>
          {privacy === "public" && <Text>誰でも検索・視聴・再共有できます。</Text>}
          <Text>投稿すると、コンテンツがYouTube利用規約（コミュニティ ガイドラインを含む）に準拠していることを表明します。他者の著作権・プライバシーを侵害しないでください。</Text>
          <Text accessibilityRole="link" style={s.link} onPress={() => Linking.openURL("https://m.youtube.com/terms")}>YouTube利用規約</Text>
          <Button title={privacy === "public" ? "公開で投稿する" : "この内容で投稿する"} disabled={busy || !canPost}
            onPress={() => run(() => upload(privacy === "public"), "upload")} />
          {canPreviewVerification && <Button title="案内を表示する" disabled={busy}
            onPress={() => setShowVerificationPreview(true)} />}
          <Button title="編集に戻る" disabled={busy} onPress={() => setReview(false)} />
          </>}
        </>}
      </>}
      {(job || interrupted) && <>{job?.title && <Text>{job.title} · {privacyLabels[job.privacy]}</Text>}
        {progress === null && <Text accessibilityLiveRegion="polite">{recordMessage}</Text>}
        {complete ? <>
          <Button title="取得済みURLを入力欄に反映" disabled={locked} onPress={() => callbacks.current.onApplyResult(job)} />
          {allowed && grant?.channelId && <Button title="YouTubeの処理状況を確認" disabled={busy} onPress={() => run(() => status(job))} />}
        </> : canResume && allowed && linkedToJobChannel && <Button title="同じ投稿を再開" disabled={busy} onPress={() => run(() => upload(false), "upload")} />}
        <Button title="端末の投稿記録を閉じる" disabled={busy} onPress={discard} />
      </>}
      {grant && <Button title="Google連携を解除" disabled={busy} onPress={() => Alert.alert("Google連携を解除しますか？",
        "端末の再開情報と投稿記録を削除します。YouTube上の動画を削除する場合はYouTubeで操作してください。",
        [{ text: "戻る", style: "cancel" }, { text: "連携を解除", onPress: () => run(async () => {
          await disconnectYoutube(owner, grant); check(); setGrant(null); selectSource(null);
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
