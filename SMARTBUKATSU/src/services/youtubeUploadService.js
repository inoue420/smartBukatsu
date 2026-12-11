import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { requireNativeModule, requireOptionalNativeModule } from "expo";
import { fetch as nativeFetch } from "expo/fetch";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { collection, doc, runTransaction, serverTimestamp } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, cloudFunctions, db } from "../firebase";
import { transferVideo } from "./youtubeUploadProtocol";

const api = httpsCallable(cloudFunctions, "youtubeUpload");
const access = httpsCallable(cloudFunctions, "getYoutubeUploadAccess");
const storageKey = (owner, kind) => "youtubeUpload:" + JSON.stringify([owner.uid, kind === "connection" ? null : owner.teamId, kind]);
const uploadOperations = new Map();
const unsavedIntents = new Map();
// On SDK 54, Android FileSystemFileHandle converts the remaining length to Int before reading.
const ANDROID_FOREGROUND_READ_LIMIT = 0x7fffffff;

function checkAndroidForegroundReadSize(bytes) {
  if (Platform.OS === "android" && bytes > ANDROID_FOREGROUND_READ_LIMIT) {
    throw new Error("このアプリ環境では大容量動画を直接送信できません。対応するSMARTBUKATSUアプリを使うか、YouTubeに投稿してから動画URLを登録してください。");
  }
}

function account(owner) {
  if (!owner.uid || auth.currentUser?.uid !== owner.uid) throw new Error("ログイン状態が変わりました。");
}

export async function canUpload(owner) {
  account(owner);
  const result = await access({ expectedUid: owner.uid, teamId: owner.teamId });
  account(owner);
  return result.data?.allowed === true;
}

async function call(owner, action, fields) {
  account(owner);
  const result = await api({ ...fields, expectedUid: owner.uid, teamId: owner.teamId, action });
  account(owner);
  return result.data;
}

export async function loadUpload(owner, kind) {
  const value = await AsyncStorage.getItem(storageKey(owner, kind));
  const stored = value ? JSON.parse(value) : null;
  if (kind === "connection" && owner.teamId && stored?.teamId !== owner.teamId) return null;
  return stored;
}

export async function storeUpload(owner, kind, value) {
  const key = storageKey(owner, kind);
  if (value === null) return AsyncStorage.removeItem(key);
  return AsyncStorage.setItem(key, JSON.stringify(value));
}

export async function runUploadOperation(owner, work) {
  const key = storageKey(owner, "job");
  if (uploadOperations.has(key)) throw new Error("前の操作の終了後にもう一度お試しください。");
  const operation = Promise.resolve().then(work);
  uploadOperations.set(key, operation);
  try {
    return await operation;
  } finally {
    uploadOperations.delete(key);
  }
}

export async function loadUploadRegistration(owner) {
  account(owner);
  const key = storageKey(owner, "job");
  // A previous form can still be finishing an upload or clearing its record.
  while (uploadOperations.has(key)) {
    await uploadOperations.get(key).catch(() => {});
  }
  const native = getBackgroundUploadModule();
  const read = async () => {
    const [job, intent] = await Promise.all([loadUpload(owner, "job"), loadUpload(owner, "intent")]);
    account(owner);
    if (job?.session && !job.videoId && native?.getCompletedVideo) {
      const videoId = await native.getCompletedVideo(job.projectId);
      account(owner);
      if (validVideoId(videoId)) return storeCompletedUpload(owner, job, videoId);
    }
    return job ?? unsavedIntents.get(key) ?? intent;
  };
  return native?.getCompletedVideo ? runUploadOperation(owner, read) : read();
}

export async function discardUploadRegistration(owner) {
  account(owner);
  const native = getBackgroundUploadModule();
  const job = native?.clearCompletedVideo ? await loadUpload(owner, "job") : null;
  await storeUpload(owner, "intent", null);
  await storeUpload(owner, "job", null);
  unsavedIntents.delete(storageKey(owner, "job"));
  if (job) await native.clearCompletedVideo(job.projectId);
}

export function getUploadedVideoUrl(job) {
  if (typeof job?.projectId !== "string" || !job.projectId || job.projectId.includes("/") ||
      !validVideoId(job.videoId)) return null;
  return "https://www.youtube.com/watch?v=" + job.videoId;
}

function validVideoId(value) {
  return typeof value === "string" && /^[\w-]{11}$/.test(value);
}

async function storeCompletedUpload(owner, job, videoId) {
  const done = { ...job, videoId, source: null, session: null };
  await storeUpload(owner, "job", done);
  return done;
}

export async function connectYoutube(owner, check, requiredChannelId) {
  const scheme = Constants.expoConfig?.scheme;
  const begin = await call(owner, "authorize", { scheme });
  check();
  const redirect = scheme + "://youtube-oauth";
  const result = await WebBrowser.openAuthSessionAsync(begin.url, redirect);
  check();
  if (result.type !== "success") return null;
  const callback = new URL(result.url);
  if (callback.protocol !== scheme + ":" || callback.hostname !== "youtube-oauth" ||
      callback.searchParams.get("state") !== begin.state || !callback.searchParams.get("code")) {
    throw new Error("Google連携が完了しませんでした。");
  }
  const grant = await call(owner, "connect", { flow: begin.flow, state: begin.state, code: callback.searchParams.get("code"),
    requiredChannelId: requiredChannelId || null });
  check();
  // Channel display metadata is fetched from Google on the next visit.
  await storeUpload(owner, "connection", { teamId: owner.teamId, connection: grant.connection });
  return grant;
}

export async function describeConnection(owner, saved) {
  const channel = await call(owner, "channel", { connection: saved.connection });
  return { ...saved, ...channel };
}

export async function disconnectYoutube(owner, grant) {
  await call(owner, "disconnect", { connection: grant.connection });
  await discardUploadRegistration(owner);
  await storeUpload(owner, "connection", null);
}

// Expo SDK 54 already includes this native module (also used by expo-file-system).
// Seek a single file handle instead of loading a full camera video into JS memory.
function localFile(uri) {
  if (!uri?.startsWith("file://")) throw new Error("端末にダウンロード済みの動画を選択してください。");
  const { FileSystemFile } = requireNativeModule("FileSystem");
  return new FileSystemFile(uri);
}

export function inspectVideo(asset) {
  const file = localFile(asset.uri);
  const size = file.size;
  if (!file.exists || !Number.isSafeInteger(size) || size <= 0 ||
      !Number.isFinite(asset.duration) || asset.duration <= 0) {
    throw new Error("長さと容量を確認できる動画を選んでください。");
  }
  if (!getBackgroundUploadModule()) checkAndroidForegroundReadSize(size);
  const mime = asset.mimeType || (/\.mov$/i.test(asset.uri) ? "video/quicktime" : "video/mp4");
  return { uri: asset.uri, name: asset.fileName || "選択した動画", mime, size,
    duration: asset.duration, modified: file.modificationTime };
}

export async function startUpload(owner, grant, source, metadata, draft, pending) {
  account(owner);
  const intent = {
    projectId: pending?.projectId ?? doc(collection(db, "teams", owner.teamId, "projects")).id,
    channelId: grant.channelId, draft, title: metadata.title, privacy: metadata.privacy,
  };
  const key = storageKey(owner, "job");
  // Hold the intent in memory as well until the device has recorded it.
  unsavedIntents.set(key, intent);
  if (await loadUpload(owner, "job")) {
    unsavedIntents.delete(key);
    throw new Error("端末の投稿記録が変わりました。内容を確認してから続けてください。");
  }
  await storeUpload(owner, "intent", intent);
  unsavedIntents.delete(key);
  const { session } = await call(owner, "start", { connection: grant.connection, channelId: grant.channelId,
    ...metadata, mime: source.mime, size: source.size });
  const job = { ...intent, source, session };
  await storeUpload(owner, "job", job);
  await storeUpload(owner, "intent", null);
  return job;
}

export function getBackgroundUploadModule() {
  return requireOptionalNativeModule?.("YoutubeBackgroundUpload") ?? null;
}

// Native code handles interrupted requests while the UI is suspended. A new
// permit goes through the existing server-side permission check.
function authorizationExpired() {
  const error = new Error("認可の期限が切れました。同じ投稿を再開してください。");
  error.code = "ERR_YOUTUBE_AUTH_EXPIRED";
  return error;
}

async function sendBackgroundUpload(owner, grant, job, signal, progress, check, native) {
  try {
    return await sendWithBackgroundPermit(owner, grant, job, signal, progress, check, native);
  } catch (error) {
    if (signal.aborted || error.code !== "ERR_YOUTUBE_AUTH_EXPIRED") throw error;
    return sendWithBackgroundPermit(owner, grant, job, signal, progress, check, native);
  }
}

async function sendWithBackgroundPermit(owner, grant, job, signal, progress, check, native) {
  const { source } = job;
  if (await native.hasTransfer()) {
    throw new Error("以前の転送が処理中です。時間をおいて同じ投稿を再開してください。");
  }
  check();
  if (signal.aborted) throw new Error("送信を一時停止しました。");
  const { location, accessToken, expiresIn } = await call(owner, "resume", {
    connection: grant.connection, session: job.session,
  });
  const deadline = Date.now() + (Number(expiresIn) - 60) * 1000;
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw authorizationExpired();
  if (!/^https:\/\/(?:www|upload|youtube)\.googleapis\.com\//.test(location)) {
    throw new Error("再開情報を確認できません。");
  }
  check();
  if (signal.aborted) throw new Error("送信を一時停止しました。");
  const probe = await nativeFetch(location, { method: "PUT", redirect: "manual", signal,
    headers: { "Content-Range": "bytes */" + source.size, "Content-Type": source.mime,
      Authorization: "Bearer " + accessToken }, body: new Uint8Array(0) });
  if (probe.status === 200 || probe.status === 201) return (await probe.json())?.id;
  if (probe.status === 401) throw authorizationExpired();
  if (probe.status === 404 || probe.status === 410) {
    throw new Error("再開期限が切れています。YouTube Studioで投稿結果を確認してください。");
  }
  const range = probe.headers.get("range");
  const match = /^bytes=0-(\d+)$/.exec(range || "");
  const offset = range == null ? 0 : match ? Number(match[1]) + 1 : NaN;
  if (probe.status !== 308 || !Number.isSafeInteger(offset) || offset < 0 || offset >= source.size) {
    throw new Error("YouTubeの受信位置または投稿結果を確認できません。同じ投稿を再開してください。");
  }
  const file = localFile(source.uri);
  if (!file.exists || file.size !== source.size || file.modificationTime !== source.modified) {
    throw new Error("元の動画が端末にありません。YouTube Studioで投稿状況を確認してください。");
  }
  check();
  if (signal.aborted) throw new Error("送信を一時停止しました。");
  if (Date.now() >= deadline) throw authorizationExpired();

  const pause = () => { native.pause().catch(() => {}); };
  let active = true;
  signal.addEventListener("abort", pause, { once: true });
  const timer = setInterval(() => {
    native.progress().then(sent => {
      if (active) progress(Math.min(0.99, (offset + sent) / source.size));
    }).catch(() => {});
  }, 1000);
  try {
    const confirmedBytes = Constants.expoConfig?.scheme === "smartbukatsu-dev" ? offset : undefined;
    progress(offset / source.size, confirmedBytes);
    if (native.sendForProject) {
      return await native.sendForProject(job.projectId, source.uri, location, accessToken,
        source.mime, offset, source.size, deadline);
    }
    return await native.send(source.uri, location, accessToken, source.mime, offset, source.size, deadline);
  } finally {
    active = false;
    clearInterval(timer);
    signal.removeEventListener("abort", pause);
  }
}

async function sendForegroundUpload(owner, grant, job, signal, progress, check) {
  let permit;
  let refreshAt = 0;
  let checkAt = 0;
  let handle;
  try {
    return await transferVideo({
      size: job.source.size, mime: job.source.mime, progress,
      async check() {
        check();
        if (signal.aborted) throw new Error("送信を一時停止しました。");
        if (Date.now() >= refreshAt) {
          permit = await call(owner, "resume", { connection: grant.connection, session: job.session });
          refreshAt = Date.now() + Math.max(1, Number(permit.expiresIn || 300) - 60) * 1000;
          checkAt = Date.now() + 30000;
        } else if (Date.now() >= checkAt) {
          if (!await canUpload(owner)) throw new Error("投稿権限を確認できません。");
          checkAt = Date.now() + 30000;
        }
        check();
        if (signal.aborted) throw new Error("送信を一時停止しました。");
      },
      read(offset, length) {
        checkAndroidForegroundReadSize(job.source.size - offset);
        if (!handle) {
          const file = localFile(job.source.uri);
          if (!file.exists || file.size !== job.source.size || file.modificationTime !== job.source.modified) {
            throw new Error("元の動画が端末にありません。YouTube Studioで投稿状況を確認してください。");
          }
          handle = file.open();
        }
        handle.offset = offset;
        return handle.readBytes(length);
      },
      put: (headers, body) => nativeFetch(permit.location, { method: "PUT", redirect: "manual",
        headers: { ...headers, Authorization: "Bearer " + permit.accessToken }, body, signal }),
      wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    });
  } finally {
    handle?.close();
  }
}

export async function sendUpload(owner, grant, job, signal, progress, check, native) {
  const id = native
    ? await sendBackgroundUpload(owner, grant, job, signal, progress, check, native)
    : await sendForegroundUpload(owner, grant, job, signal, progress, check);
  if (!validVideoId(id)) {
    throw new Error("投稿結果を確認できません。同じ投稿を再開してください。");
  }
  return storeCompletedUpload(owner, job, id);
}

export function checkVideo(owner, grant, videoId) {
  return call(owner, "status", { connection: grant.connection, videoId });
}

export async function saveUploadedProject(owner, project) {
  return runUploadOperation(owner, async () => {
    account(owner);
    const job = await loadUpload(owner, "job");
    const url = getUploadedVideoUrl(job);
    if (project.createdBy !== owner.uid || !project.id || !project.videoUrl ||
        (job && (!url || job.projectId !== project.id || url !== project.videoUrl))) {
      throw new Error("端末の投稿記録と登録先が一致しません。");
    }
    if (job) {
      const { title, type, participants, tagGroupId } = project;
      await storeUpload(owner, "job", { ...job, draft: { title, type, participants, tagGroupId } });
    }
    if (!await canUpload(owner)) throw new Error("投稿権限を確認できません。");
    const ref = doc(db, "teams", owner.teamId, "projects", project.id);
    await runTransaction(db, async tx => {
      account(owner);
      const existing = await tx.get(ref);
      if (existing.exists()) {
        if (existing.data().createdBy !== owner.uid || existing.data().videoUrl !== project.videoUrl) {
          throw new Error("この登録先には別の動画があります。");
        }
        return;
      }
      if (!job) throw new Error("端末の投稿記録が見つかりません。");
      tx.set(ref, { ...project, teamId: owner.teamId, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    });
    if (job) await discardUploadRegistration(owner);
  });
}
