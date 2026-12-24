import React, { useEffect, useState } from "react";
import { View, Image, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { loadWorkspaceImages } from "../services/workspacePostAttachmentService";
import WorkspaceImageViewer from "./WorkspaceImageViewer";

const tile = { width: "30%", aspectRatio: 1, justifyContent: "center", backgroundColor: "#edf2f7", borderRadius: 8 };

function VisibleImages({ uid, teamId, postId, idsKey, expires, onViewed }) {
  const ids = idsKey.split(",");
  const [thumbs, setThumbs] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [retry, setRetry] = useState(0);
  const [repair, setRepair] = useState(null);
  const scope = { uid, teamId, postId, expires };
  useEffect(() => {
    let active = true;
    setThumbs(null);
    loadWorkspaceImages({ uid, teamId, postId, expires, ids: idsKey.split(","), small: true })
      .then(result => { if (active) setThumbs(result); })
      .catch(() => { if (active) setThumbs({}); });
    return () => { active = false; };
  }, [uid, teamId, postId, expires, idsKey, retry]);

  const fullId = viewer?.id, refresh = viewer?.refresh;
  useEffect(() => {
    if (!fullId) return;
    let active = true;
    loadWorkspaceImages({ uid, teamId, postId, expires, ids: [fullId], small: false, refresh })
      .then(result => {
        if (!result[fullId]) throw new Error("missing");
        if (active) setViewer({ id: fullId, uri: result[fullId], refresh });
      })
      .catch(() => {
        if (active) {
          setViewer(null);
          setThumbs(current => ({ ...current, [fullId]: null }));
        }
      });
    return () => { active = false; };
  }, [uid, teamId, postId, expires, fullId, refresh]);

  const repairThumb = async id => {
    setThumbs(current => ({ ...current, [id]: null }));
    if (repair?.[id]) return;
    setRepair(current => ({ ...current, [id]: true }));
    try {
      const result = await loadWorkspaceImages({ ...scope, ids: [id], small: true, refresh: true });
      setThumbs(current => ({ ...current, ...result }));
    } catch { /* keep the manual retry button */ }
  };
  return <>
    {ids.map(id => <TouchableOpacity key={id} style={tile}
      accessibilityLabel={thumbs?.[id] ? "画像を拡大" : "画像を再読込"}
      onPress={event => {
        event.stopPropagation();
        if (thumbs?.[id]) setViewer({ id });
        else if (thumbs) { setRepair(null); setRetry(n => n + 1); }
      }}>
      {!thumbs ? <ActivityIndicator /> : thumbs[id] ?
        <Image source={{ uri: thumbs[id] }} onError={() => repairThumb(id)}
          style={{ width: "100%", height: "100%", borderRadius: 8 }} /> :
        <Text style={{ textAlign: "center" }}>再読込</Text>}
    </TouchableOpacity>)}
    {viewer && <WorkspaceImageViewer image={viewer.uri} close={() => setViewer(null)}
      onLoad={onViewed}
      onError={() => setViewer(refresh ? null : { id: fullId, refresh: true })} />}
  </>;
}

export default function WorkspacePostAttachments({ post, uid, teamId, now, offline, viewport, onViewed }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => viewport.watch(post.id, setVisible), [post.id, viewport]);
  const images = post.attachments;
  if (!Array.isArray(images) || !images.length || post.status !== "sent" ||
      !post.visibleToUids?.includes(uid) || post.moderationStatus === "hidden") return null;
  const expires = Date.parse(images[0]?.expiresAt);
  if (!(expires > Math.max(now, Date.now()))) return <Text>画像の保存期間が終了しました。</Text>;
  if (offline) return <Text>画像 {images.length}枚　接続後に表示できます</Text>;
  return <View style={{ flexDirection: "row", gap: 8, marginVertical: 8 }}>
    {visible ? <VisibleImages uid={uid} teamId={teamId} postId={post.id} expires={expires}
      idsKey={images.map(item => item.id).join(",")} onViewed={onViewed} /> :
      images.map(item => <View key={item.id} style={tile} />)}
  </View>;
}
