import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useIsFocused, usePreventRemove } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import { randomUUID } from "expo-crypto";
import TacticalClipPlayer from "../components/TacticalClipPlayer";
import { canReadNotes, noteClipKey } from "../utils/tacticalNotes";
import { completeTacticalConversation, createTacticalConversation, listTacticalConversations, markTacticalConversationRead,
  readInitialConversationHistory, readTacticalConversationReplies, replyTacticalConversation,
  subscribeConversationSources, subscribeTacticalConversation } from "../services/tacticalConversationService";

const isTeacher = (role) => ["owner", "admin"].includes(role);
const isPlayer = (role) => ["member", "captain"].includes(role);
const displayName = (profile) => profile?.name || "メンバー";
const dateText = (value) => {
  const millis = typeof value === "number" ? value : value?.toMillis?.();
  return Number.isFinite(millis) ? new Date(millis).toLocaleString("ja-JP") : "";
};
const clipTitle = (clip) => [clip.projectTitle, clip.label].filter(Boolean).join(" · ");
const requestIdFor = (attempt, payload) => {
  const key = JSON.stringify(payload);
  if (attempt.current?.key !== key) attempt.current = { key, id: randomUUID() };
  return attempt.current.id;
};

function Button({ title, onPress, disabled = false, primary = false, selected }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled, selected }}
    disabled={disabled} onPress={onPress} style={[s.button, primary && s.primary, selected && s.selected, disabled && s.disabled]}>
    <Text style={[s.buttonText, primary && s.primaryText]}>{title}</Text>
  </TouchableOpacity>;
}

function confirmLeave(action) {
  Alert.alert("入力を破棄しますか？", "送信していない内容は保存されません。", [
    { text: "編集を続ける", style: "cancel" }, { text: "破棄する", style: "destructive", onPress: action },
  ]);
}

function Panel({ children, keyboard = false }) {
  return <SafeAreaView style={s.page}>
    <KeyboardAvoidingView style={s.body} enabled={keyboard} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      {children}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

function Composer({ kind, teamId, uid, profiles, playerConversationsEnabled, settingsReady, offline, route, navigation, onExit, onSent }) {
  const [selectedUid, setSelectedUid] = useState(null);
  const [description, setDescription] = useState("");
  const [clips, setClips] = useState([]);
  const [sourceId, setSourceId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef(null), sending = useRef(false), mounted = useRef(true), lastResult = useRef(null);
  const recipients = Object.values(profiles).filter((profile) => profile.uid !== uid &&
    (kind === "teacher" ? isTeacher(profile.role) : isPlayer(profile.role)));
  const recipient = recipients.find((profile) => profile.uid === selectedUid) || (recipients.length === 1 ? recipients[0] : null);
  const dirty = Boolean(description.trim() || clips.length);
  const canSend = isPlayer(profiles[uid]?.role) && !offline && (kind === "teacher" || (settingsReady && playerConversationsEnabled));
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  usePreventRemove(busy || dirty, ({ data }) => {
    if (!sending.current) confirmLeave(() => navigation.dispatch(data.action));
  });
  const attachmentResult = route.params?.noteAttachmentResult;
  useEffect(() => {
    if (!attachmentResult || attachmentResult === lastResult.current) return;
    lastResult.current = attachmentResult;
    navigation.setParams({ noteAttachmentResult: undefined });
    if (attachmentResult.teamId !== teamId || attachmentResult.purpose !== "conversation") return;
    setClips((current) => {
      const existing = new Map(current.map((clip) => [noteClipKey(clip), clip]));
      for (const clip of attachmentResult.clips) {
        const key = noteClipKey(clip);
        if (!existing.has(key)) existing.set(key, clip);
      }
      return [...existing.values()].slice(0, 100);
    });
    setSourceId(attachmentResult.sourceId || null);
  }, [attachmentResult, navigation, teamId]);

  const pick = () => navigation.push("ProjectList", { notePicker: {
    purpose: "conversation", returnKey: route.key, teamId, sourceId, existingKeys: clips.map(noteClipKey),
  } });
  const move = (index, offset) => setClips((current) => {
    const next = [...current];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    return next;
  });
  const send = async () => {
    if (sending.current || !canSend || !recipient || !clips.length || !(description.trim() || clips.some((clip) => clip.comment.trim()))) return;
    const payload = { kind, recipientUid: recipient.uid, description, clips };
    const requestId = requestIdFor(attempt, payload);
    sending.current = true;
    setBusy(true);
    setError("");
    Keyboard.dismiss();
    try {
      const result = await createTacticalConversation(teamId, { ...payload, requestId });
      if (mounted.current) onSent(result.conversationId);
    } catch (failure) {
      if (mounted.current) setError(failure?.message || "質問を送信できませんでした。入力を確認して再試行してください。");
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return <Panel keyboard><ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
    <Button title="‹ 会話一覧" disabled={busy} onPress={() => dirty ? confirmLeave(onExit) : onExit()} />
    <Text style={s.heading}>{kind === "teacher" ? "先生に質問する" : "選手に送る"}</Text>
    <Text style={s.label}>宛先</Text>
    {recipients.length > 1 && <View style={s.row}>{recipients.map((profile) => <Button key={profile.uid}
      title={displayName(profile)} selected={profile.uid === recipient?.uid} disabled={busy} onPress={() => setSelectedUid(profile.uid)} />)}</View>}
    {recipient ? <Text style={s.info}>{displayName(recipient)} さんとあなたの2人だけがこの会話を閲覧できます。</Text>
      : <Text style={s.info}>{recipients.length ? "送信する相手を1人選んでください。" : "送信できる相手が見つかりません。"}</Text>}
    {kind === "player" && !canSend && !offline && <Text style={s.info}>チーム設定で許可されている間だけ、選手に送信できます。</Text>}
    {offline && <Text style={s.info}>オフラインです。接続が戻ってから送信してください。</Text>}
    <Text style={s.label}>全体コメント</Text>
    <TextInput accessibilityLabel="全体コメント" style={s.input} multiline maxLength={5000}
      placeholder="動画全体について聞きたいこと" value={description} onChangeText={setDescription} editable={!busy} />
    <Button title="動画閲覧から場面を選ぶ" onPress={pick} disabled={busy || clips.length >= 100} />
    <Text style={s.info}>場面を1件以上選び、場面コメントか全体コメントに質問を入力してください。</Text>
    {clips.map((clip, index) => <View key={noteClipKey(clip)} style={s.card}>
      <Text style={s.label}>{index + 1}. {clipTitle(clip)}</Text>
      <Text style={s.info}>{clip.start}〜{clip.end}秒</Text>
      <TextInput accessibilityLabel={`場面${index + 1}のコメント`} style={s.input} multiline maxLength={2000}
        value={clip.comment} placeholder="この場面について聞きたいこと" editable={!busy}
        onChangeText={(comment) => setClips((current) => current.map((item, position) => position === index ? { ...item, comment } : item))} />
      <View style={s.row}>
        <Button title="上へ" disabled={busy || index === 0} onPress={() => move(index, -1)} />
        <Button title="下へ" disabled={busy || index === clips.length - 1} onPress={() => move(index, 1)} />
        <Button title="取り外す" disabled={busy} onPress={() => setClips((current) => current.filter((_, position) => position !== index))} />
      </View>
    </View>)}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    <Button primary title={busy ? "送信中…" : recipient ? `${displayName(recipient)}${kind === "teacher" ? "先生" : "さん"}に送る` : "送る"}
      disabled={busy || !canSend || !recipient || !clips.length || !(description.trim() || clips.some((clip) => clip.comment.trim()))} onPress={send} />
  </ScrollView></Panel>;
}

function ConversationList({ teamId, profiles, role, playerConversationsEnabled, offline, navigation, onOpen, onCompose }) {
  const focused = useIsFocused();
  const [filter, setFilter] = useState("all");
  const [state, setState] = useState({ items: [], cursor: null, busy: true, error: "" });
  const revision = useRef(0), inFlight = useRef(false);
  const teacher = isTeacher(role);
  const onlyUnanswered = teacher && filter === "unanswered";
  const onlyCompleted = teacher && filter === "completed";
  const visibleItems = state.items.filter((item) => canReadNotes(profiles[item.peerUid]) &&
    (!onlyUnanswered || item.awaitingTeacherReply) && (!onlyCompleted || item.completed));
  async function load(cursor = null) {
    if (cursor && inFlight.current) return;
    const request = ++revision.current;
    inFlight.current = true;
    setState((current) => ({ ...current, busy: true, error: "" }));
    try {
      const page = await listTacticalConversations(teamId, { cursor, unansweredOnly: onlyUnanswered, completedOnly: onlyCompleted });
      if (request !== revision.current) return;
      setState((current) => ({ items: cursor ? [...new Map([...current.items, ...page.items].map((item) => [item.id, item])).values()]
        : page.items, cursor: page.nextCursor, busy: false, error: "" }));
    } catch {
      if (request === revision.current) setState((current) => ({ ...current, busy: false, error: "会話一覧を読み込めませんでした。" }));
    } finally {
      if (request === revision.current) inFlight.current = false;
    }
  }
  useEffect(() => {
    if (focused && !offline) {
      setState({ items: [], cursor: null, busy: true, error: "" });
      load();
    }
    return () => { revision.current += 1; inFlight.current = false; };
  }, [focused, teamId, onlyUnanswered, onlyCompleted, offline]);

  return <Panel><ScrollView contentContainerStyle={s.content}>
    <View style={s.row}>
      <Button title="チームノート" onPress={() => {
        const previous = navigation.getState().routes.at(-2);
        if (previous?.name === "TacticalNotes") navigation.goBack();
        else navigation.replace("TacticalNotes");
      }} />
      <Button title="動画で質問" selected onPress={() => {}} />
    </View>
    <Text style={s.heading}>自分の会話</Text>
    <View style={s.row}>
      {isPlayer(role) && <Button primary title="先生に質問する" onPress={() => onCompose("teacher")} />}
      {isPlayer(role) && playerConversationsEnabled && <Button title="選手に送る" onPress={() => onCompose("player")} />}
      <Button title="更新" disabled={offline || state.busy} onPress={() => load()} />
    </View>
    {teacher && <View style={s.row}>
      <Button title="すべて" selected={filter === "all"} onPress={() => setFilter("all")} />
      <Button title="未返信" selected={onlyUnanswered} onPress={() => setFilter("unanswered")} />
      <Button title="対応完了" selected={onlyCompleted} onPress={() => setFilter("completed")} />
    </View>}
    {offline && <Text style={s.info}>オフラインです。接続が戻ると一覧を更新します。</Text>}
    {!!state.error && <Text accessibilityRole="alert" style={s.error}>{state.error}</Text>}
    {!offline && state.busy && <Text style={s.info}>会話を読み込み中…</Text>}
    {!offline && !state.busy && !visibleItems.length && !state.cursor && !state.error &&
      <Text style={s.info}>{onlyCompleted ? "対応完了の会話はありません。" : onlyUnanswered ? "未返信の会話はありません。" : "会話はまだありません。"}</Text>}
    {visibleItems.map((item) => <TouchableOpacity key={item.id} accessibilityRole="button" style={s.card} onPress={() => onOpen(item.id)}>
      <View style={s.row}>
        <Text style={s.label}>{displayName(profiles[item.peerUid])}</Text>
        {item.unread && <Text style={s.badge}>未読</Text>}
        {teacher && item.awaitingTeacherReply && <Text style={s.badge}>未返信</Text>}
        {teacher && item.completed && <Text style={s.badge}>対応完了</Text>}
      </View>
      <Text numberOfLines={2}>{item.heading}</Text>
      {!!item.latestReplyPreview && <Text style={s.info} numberOfLines={1}>最新返信　{item.latestReplyPreview}</Text>}
      <Text style={s.info}>{dateText(item.updatedAtMillis)}</Text>
    </TouchableOpacity>)}
    {state.cursor && <Button title="続きの会話を読み込む" disabled={state.busy || offline} onPress={() => load(state.cursor)} />}
  </ScrollView></Panel>;
}

function Conversation({ teamId, uid, profiles, opened, playerConversationsEnabled, settingsReady, offline, currentUser, navigation, onExit }) {
  const focused = useIsFocused();
  const [conversation, setConversation] = useState(null);
  const [window, setWindow] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [accessError, setAccessError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [paging, setPaging] = useState(false);
  const [player, setPlayer] = useState(null);
  const [value, setValue] = useState("");
  const [clipIndex, setClipIndex] = useState(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState("");
  const [observedThrough, setObservedThrough] = useState(0);
  const [markingRead, setMarkingRead] = useState(false);
  const [readFailure, setReadFailure] = useState(null);
  const input = useRef(null), scroll = useRef(null), position = useRef(0), viewport = useRef(0);
  const sceneReturn = useRef(null), anchor = useRef(null), layouts = useRef(new Map());
  const attempt = useRef(null), request = useRef(null), active = useRef(true), pageRequest = useRef(null);
  const completingRef = useRef(false);
  const initialized = useRef(false), followTail = useRef(false), readInFlight = useRef(false), lastRead = useRef(0);
  const isAuthor = conversation?.authorUid === uid;
  const through = conversation ? (isAuthor ? conversation.authorReadThrough : conversation.recipientReadThrough) : 0;
  const latest = conversation?.latestSequence ?? 1;
  const peerUid = conversation && (isAuthor ? conversation.recipientUid : conversation.authorUid);
  const peerAvailable = canReadNotes(profiles[peerUid]);
  const visibleReplies = window?.items || [];
  const firstSequence = visibleReplies[0]?.sequence ?? 2;
  const lastSequence = visibleReplies.at(-1)?.sequence ?? 1;
  const dirty = Boolean(value.trim() || clipIndex !== null);
  const peerMode = conversation?.kind === "player";
  const rolesMatch = conversation && isPlayer(profiles[conversation.authorUid]?.role) &&
    (peerMode ? isPlayer(profiles[conversation.recipientUid]?.role) : isTeacher(profiles[conversation.recipientUid]?.role));
  const readOnly = peerMode && (!settingsReady || !playerConversationsEnabled);
  const canSend = !!conversation && rolesMatch && !readOnly && !offline;
  const isAssignedTeacher = conversation?.kind === "teacher" && conversation.recipientUid === uid && isTeacher(profiles[uid]?.role);
  const completed = Boolean(conversation?.teacherCompletedAt);
  const readFailures = readFailure?.sequence === observedThrough ? readFailure.count : 0;

  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { if (!peerAvailable) setPlayer(null); }, [peerAvailable]);
  useEffect(() => {
    if (!focused) return undefined;
    setAccessError("");
    let listening = true;
    const stop = subscribeTacticalConversation(teamId, opened.id, (item) => {
      if (!listening) return;
      setConversation(item);
      setAccessError(item ? "" : "この会話は開けません。所属や宛先を確認してください。");
    }, () => {
      if (!listening) return;
      setConversation(null);
      setPlayer(null);
      setAccessError("会話を開けません。所属と通信状態を確認してください。");
    });
    return () => { listening = false; stop(); };
  }, [teamId, opened.id, focused, refresh]);

  useEffect(() => {
    if (!conversation || !peerAvailable || initialized.current || offline) return;
    initialized.current = true;
    readInitialConversationHistory(teamId, conversation, uid, opened).then((result) => {
      if (!active.current) return;
      anchor.current = result.anchor;
      followTail.current = (result.items.at(-1)?.sequence ?? 1) >= conversation.latestSequence;
      setWindow(result);
    }).catch(() => {
      if (active.current) setHistoryError("発言を読み込めませんでした。");
    });
  }, [conversation, teamId, uid, opened, offline, refresh, peerAvailable]);

  const loadPage = async (older) => {
    if (!window || !peerAvailable || pageRequest.current || offline) return;
    const token = {};
    pageRequest.current = token;
    setPaging(true);
    setHistoryError("");
    try {
      const items = await readTacticalConversationReplies(teamId, opened.id, { sequence: older ? firstSequence : lastSequence, older });
      if (!active.current || pageRequest.current !== token) return;
      if (older && items.length) anchor.current = items[0].sequence;
      if (!older) followTail.current = (items.at(-1)?.sequence ?? lastSequence) >= latest || (followTail.current && items.length > 0);
      setWindow((previous) => ({ ...previous, items: older ? [...items, ...previous.items] : [...previous.items, ...items] }));
    } catch {
      if (active.current && pageRequest.current === token) setHistoryError("発言を読み込めませんでした。接続を確認してください。");
    } finally {
      if (pageRequest.current === token) {
        pageRequest.current = null;
        if (active.current) setPaging(false);
      }
    }
  };
  useEffect(() => {
    if (focused && window && conversation && followTail.current && latest > lastSequence && !paging && !historyError) loadPage(false);
  }, [focused, window, latest, lastSequence, paging, historyError, offline, conversation, peerAvailable]);

  const updateReadPosition = () => {
    if (!focused || player || anchor.current !== null || !conversation || !window || !viewport.current) return;
    const top = position.current, bottom = top + viewport.current;
    let next = Math.max(through, lastRead.current);
    const originalY = layouts.current.get(1) ?? Infinity;
    if (next === 0 && originalY >= top - 12 && originalY < bottom) next = 1;
    for (const reply of visibleReplies) {
      if (reply.sequence <= next) continue;
      const y = layouts.current.get(reply.sequence);
      if (reply.sequence !== next + 1 || !Number.isFinite(y) || y >= bottom) break;
      // Never advance a read cursor over a reply skipped by a notification jump.
      if (y < top - 12 && reply.senderUid !== uid) break;
      next = reply.sequence;
    }
    if (next > through) setObservedThrough((seen) => Math.max(seen, next));
  };
  const settleScroll = () => {
    if (!active.current) return;
    const y = layouts.current.get(anchor.current);
    if (anchor.current !== null && window && Number.isFinite(y) && scroll.current) {
      anchor.current = null;
      position.current = Math.max(0, y - 8);
      scroll.current.scrollTo({ y: position.current, animated: false });
    }
    updateReadPosition();
  };
  useEffect(() => { settleScroll(); }, [window, conversation, player]);
  useEffect(() => {
    if (!focused || player || offline || !peerAvailable || !conversation || markingRead ||
        observedThrough <= Math.max(through, lastRead.current) || readFailures >= 3) return undefined;
    const timer = setTimeout(async () => {
      if (readInFlight.current) return;
      readInFlight.current = true;
      setMarkingRead(true);
      try {
        const result = await markTacticalConversationRead(teamId, opened.id, observedThrough);
        lastRead.current = result.readThrough;
        if (active.current) setReadFailure(null);
      } catch (error) {
        if (active.current) setReadFailure({ sequence: observedThrough,
          count: /(?:^|\/)(?:permission-denied|unauthenticated|not-found)$/.test(error?.code || "") ? 3 : readFailures + 1 });
      } finally {
        readInFlight.current = false;
        if (active.current) setMarkingRead(false);
      }
    }, readFailures ? 1000 * (2 ** (readFailures - 1)) : 300);
    return () => clearTimeout(timer);
  }, [focused, player, offline, peerAvailable, conversation, observedThrough, through, markingRead, readFailures, teamId, opened.id]);
  useEffect(() => {
    if (offline || !focused) setReadFailure(null);
  }, [offline, focused]);

  const closePlayer = () => { setPlayer(null); };
  const openPlayer = (index) => {
    const scene = conversation.clips[index];
    Keyboard.dismiss();
    sceneReturn.current = position.current;
    setPlayer({ clipKey: noteClipKey(scene), sourceUrl: scene.sourceUrl, start: scene.start, end: scene.end,
      positionSeconds: scene.start, isPlaying: true, playbackMode: "stop" });
  };
  useEffect(() => {
    if (player || sceneReturn.current === null) return undefined;
    const restore = () => {
      position.current = sceneReturn.current ?? position.current;
      scroll.current?.scrollTo({ y: position.current, animated: false });
    };
    const frame = requestAnimationFrame(restore);
    // The portrait layout can arrive after closing the landscape player.
    const timer = setTimeout(() => { restore(); sceneReturn.current = null; }, 450);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [player]);
  const leave = () => {
    if (player) closePlayer();
    else if (!sending) { if (dirty) confirmLeave(onExit); else onExit(); }
  };
  usePreventRemove(Boolean(player || dirty || sending), ({ data }) => {
    if (player) closePlayer();
    else if (!request.current) confirmLeave(() => navigation.dispatch(data.action));
  });
  const attachScene = (index) => { setClipIndex(index); input.current?.focus(); };
  const complete = async () => {
    if (!isAssignedTeacher || completed || offline || request.current || completingRef.current) return;
    completingRef.current = true;
    setCompleting(true);
    setCompletionError("");
    try {
      await completeTacticalConversation(teamId, opened.id, latest);
    } catch (error) {
      if (active.current) setCompletionError(error?.message || "対応完了にできませんでした。通信状態を確認してください。");
    } finally {
      completingRef.current = false;
      if (active.current) setCompleting(false);
    }
  };
  const send = async () => {
    if (request.current || !canSend || !value.trim()) return;
    const payload = { conversationId: opened.id, text: value, clipIndex };
    const requestId = requestIdFor(attempt, payload);
    request.current = requestId;
    setSending(true);
    setSendError("");
    try {
      const result = await replyTacticalConversation(teamId, { ...payload, requestId });
      if (!active.current) return;
      if (followTail.current) {
        anchor.current = result.sequence;
        requestAnimationFrame(settleScroll);
      }
      setValue("");
      setClipIndex(null);
      attempt.current = null;
    } catch (error) {
      if (active.current) setSendError(error?.message || "返信できませんでした。通信状態を確認してください。");
    } finally {
      request.current = null;
      if (active.current) setSending(false);
    }
  };

  if (!conversation || !peerAvailable) return <Panel><View style={s.content}>
    <Button title="‹ 会話一覧" onPress={leave} />
    <Text style={accessError ? s.error : s.info}>{conversation && !peerAvailable ? "相手のチーム在籍を確認できないため、会話を表示できません。"
      : accessError || (offline ? "接続が戻ると会話を読み込みます。" : "会話を読み込み中…")}</Text>
    {!!accessError && <Button title="再試行" onPress={() => setRefresh((count) => count + 1)} />}
  </View></Panel>;

  const firstUnread = window && (window.through === 0 && !isAuthor ? 1
    : visibleReplies.find((reply) => reply.sequence > window.through && reply.senderUid !== uid)?.sequence);
  const recordLayout = (sequence) => ({ nativeEvent: { layout } }) => {
    layouts.current.set(sequence, layout.y);
    if (anchor.current === sequence) requestAnimationFrame(settleScroll);
  };
  return <View style={s.page}>
    <View style={s.body} pointerEvents={player ? "none" : "auto"} accessibilityElementsHidden={Boolean(player)}
      importantForAccessibility={player ? "no-hide-descendants" : "auto"}>
      <Panel keyboard>
        <View style={s.toolbar}>
          <View style={s.row}>
            <Button title="‹ 会話一覧" disabled={sending} onPress={leave} />
            <Text style={s.label}>{displayName(profiles[peerUid])}との会話</Text>
          </View>
          <Button title="元の質問・動画" onPress={() => { anchor.current = 1; settleScroll(); }} />
        </View>
        <ScrollView ref={scroll} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
          onContentSizeChange={settleScroll} onLayout={({ nativeEvent: { layout } }) => { viewport.current = layout.height; updateReadPosition(); }}
          onScroll={({ nativeEvent }) => {
            if (player || sceneReturn.current !== null) return;
            position.current = nativeEvent.contentOffset.y;
            updateReadPosition();
          }}>
          <View style={s.card} onLayout={recordLayout(1)}>
            {firstUnread === 1 && <Text style={s.badge}>ここから未読</Text>}
            <View style={s.row}>
              <Text style={s.label}>{displayName(profiles[conversation.authorUid])}の質問</Text>
              {isAssignedTeacher && (completed ? <Text style={s.badge}>対応完了</Text> :
                <Button title={completing ? "更新中…" : "対応完了"} disabled={completing || sending || offline} onPress={complete} />)}
            </View>
            {isAssignedTeacher && !completed && !!completionError && <Text accessibilityRole="alert" style={s.error}>{completionError}</Text>}
            <Text style={s.info}>{dateText(conversation.createdAt)}</Text>
            {!!conversation.description && <Text style={s.message}>{conversation.description}</Text>}
            {conversation.clips.map((clip, index) => <View style={s.scene} key={noteClipKey(clip)}>
              <Text style={s.label}>{index + 1}. {clipTitle(clip)}</Text>
              {!!clip.comment && <Text style={s.message}>{clip.comment}</Text>}
              <View style={s.row}>
                <Button title="場面を再生" onPress={() => openPlayer(index)} />
                {canSend && <Button title="この場面に返信" onPress={() => attachScene(index)} />}
              </View>
            </View>)}
          </View>
          {window?.targetMissing && <Text style={s.info}>指定された発言を表示できなかったため、元の質問を表示しています。</Text>}
          {!window && !historyError && <Text style={s.info}>発言を読み込み中…</Text>}
          {!!historyError && <View style={s.row}><Text style={s.error}>{historyError}</Text>
            {!window && <Button title="再試行" onPress={() => { initialized.current = false; setHistoryError(""); setRefresh((count) => count + 1); }} />}
          </View>}
          {firstSequence > 2 && <Button title="前の返信を読み込む" disabled={paging || offline} onPress={() => loadPage(true)} />}
          {visibleReplies.map((reply) => <View key={reply.id} style={[s.card, reply.senderUid === uid && s.myReply]} onLayout={recordLayout(reply.sequence)}>
            {reply.sequence === firstUnread && <Text style={s.badge}>ここから未読</Text>}
            <Text style={s.label}>{displayName(profiles[reply.senderUid])}</Text>
            <Text style={s.info}>{dateText(reply.createdAt)}</Text>
            {!!conversation.clips[reply.clipIndex] && <Button title={`場面${reply.clipIndex + 1}を再生　${clipTitle(conversation.clips[reply.clipIndex])}`}
              onPress={() => openPlayer(reply.clipIndex)} />}
            <Text style={s.message}>{reply.text}</Text>
          </View>)}
          {window && latest > lastSequence && <Button title="続きの返信を読み込む" disabled={paging || offline} onPress={() => loadPage(false)} />}
        </ScrollView>
        <View style={s.toolbar}>
          {readFailures >= 3 && observedThrough > Math.max(through, lastRead.current) && !offline &&
            <Button title="既読の更新を再試行" onPress={() => setReadFailure(null)} />}
          {offline && <Text style={s.info}>オフラインです。接続が戻ってから返信してください。</Text>}
          {readOnly && <Text style={s.info}>{settingsReady ? "チーム設定により、選手同士の会話は閲覧のみです。" : "チーム設定を確認中です。"}</Text>}
          {!rolesMatch && <Text style={s.info}>現在の役割では返信できません。</Text>}
          {!!sendError && <Text accessibilityRole="alert" style={s.error}>{sendError}</Text>}
          {(canSend || dirty) && <>
            {clipIndex !== null && <View style={s.row}>
              <Text style={s.info}>場面{clipIndex + 1}への返信</Text>
              <Button title="場面リンクを外す" disabled={sending} onPress={() => setClipIndex(null)} />
            </View>}
            <TextInput ref={input} accessibilityLabel="返信" style={s.replyInput} placeholder="返信を入力" multiline maxLength={5000}
              value={value} onChangeText={setValue} editable={!sending && canSend} />
            <Button primary title={sending ? "送信中…" : "返信を送る"} disabled={sending || !canSend || !value.trim()} onPress={send} />
          </>}
        </View>
      </Panel>
    </View>
    {player && <View style={s.player}>
      <TacticalClipPlayer note={{ ...conversation, authorName: displayName(profiles[conversation.authorUid]) }}
        notePlaybackState={player} onClose={closePlayer} subscribePlaybackSources={subscribeConversationSources}
        userProfiles={profiles} currentUser={currentUser} currentUserUid={uid} navigation={navigation} />
    </View>}
  </View>;
}

export default function TacticalConversationsScreen({ teamId, currentUserUid, currentUser, userProfiles, membersReady,
  playerConversationsEnabled, settingsReady, offline, navigation, route }) {
  const [kind, setKind] = useState(null);
  const [opened, setOpened] = useState(null);
  const profiles = useMemo(() => Object.fromEntries(Object.values(userProfiles || {}).map((profile) => [profile.uid, profile])), [userProfiles]);
  const { teamId: routeTeam, conversationId, replyId, question } = route.params || {};
  const scopeMatches = !routeTeam || teamId === routeTeam;
  const readable = scopeMatches && membersReady && canReadNotes(profiles[currentUserUid]);
  useEffect(() => {
    if (!readable || !conversationId) return;
    setKind(null);
    setOpened({ id: conversationId, replyId, question });
  }, [readable, conversationId, replyId, question]);
  if (!readable) return <Panel><View style={s.content}><Button title="戻る" onPress={() => navigation.goBack()} />
    <Text style={s.info}>{scopeMatches && !membersReady ? "チームの所属を確認中です…" : "このチームの会話は閲覧できません。"}</Text>
  </View></Panel>;
  if (opened) return <Conversation key={JSON.stringify(opened)} teamId={teamId} uid={currentUserUid} profiles={profiles}
    opened={opened} playerConversationsEnabled={playerConversationsEnabled} settingsReady={settingsReady} offline={offline}
    navigation={navigation} currentUser={currentUser} onExit={() => setOpened(null)} />;
  if (kind) return <Composer kind={kind} teamId={teamId} uid={currentUserUid} profiles={profiles} offline={offline}
    playerConversationsEnabled={playerConversationsEnabled} settingsReady={settingsReady} navigation={navigation} route={route}
    onExit={() => setKind(null)} onSent={(id) => { setKind(null); setOpened({ id, question: true }); }} />;
  return <ConversationList teamId={teamId} role={profiles[currentUserUid].role} profiles={profiles} offline={offline}
    playerConversationsEnabled={playerConversationsEnabled} navigation={navigation}
    onOpen={(id) => setOpened({ id })} onCompose={setKind} />;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#f4f7fa" }, body: { flex: 1 },
  content: { padding: 14, gap: 12, paddingBottom: 22 }, toolbar: { padding: 10, gap: 6, backgroundColor: "#fff" },
  heading: { fontSize: 22, fontWeight: "700", color: "#182a3a" }, label: { fontWeight: "700", color: "#182a3a" },
  info: { color: "#476073", fontSize: 13 }, error: { color: "#a62a2a" }, message: { color: "#182a3a", lineHeight: 21 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  card: { padding: 12, gap: 6, borderRadius: 10, backgroundColor: "#fff", borderWidth: 1, borderColor: "#d5e0e8" },
  myReply: { backgroundColor: "#eaf4fc" }, scene: { gap: 6, borderTopWidth: 1, borderColor: "#d5e0e8", paddingTop: 10 },
  input: { minHeight: 76, borderWidth: 1, borderColor: "#aebfce", borderRadius: 8, backgroundColor: "#fff", padding: 10, textAlignVertical: "top", color: "#182a3a" },
  replyInput: { minHeight: 46, maxHeight: 120, borderWidth: 1, borderColor: "#aebfce", borderRadius: 8, padding: 8, color: "#182a3a" },
  button: { minHeight: 44, alignSelf: "flex-start", justifyContent: "center", paddingHorizontal: 12, paddingVertical: 6,
    borderRadius: 8, backgroundColor: "#fff", borderWidth: 1, borderColor: "#c1d3e1" },
  buttonText: { color: "#134c75", fontWeight: "600" }, primary: { backgroundColor: "#11639a", borderColor: "#11639a" },
  primaryText: { color: "#fff" }, selected: { backgroundColor: "#e3f0fb", borderColor: "#11639a" }, disabled: { opacity: 0.45 },
  badge: { alignSelf: "flex-start", color: "#124a72", backgroundColor: "#e3f0fb", paddingHorizontal: 6, fontWeight: "700" },
  player: { ...StyleSheet.absoluteFillObject, backgroundColor: "#fff" },
});
