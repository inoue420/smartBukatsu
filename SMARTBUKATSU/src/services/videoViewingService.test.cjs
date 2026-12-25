const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { transformSync } = require("@babel/core");
const guidance = require("../utils/videoViewingGuidance");
const permissions = require("../utils/recordedTagPermissions");
const root = path.join(__dirname, "../..");
const idle = () => {};
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(setImmediate);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const uploadedUrl = job => job?.projectId && job.videoId ? "https://www.youtube.com/watch?v=" + job.videoId : null;
const viewer = { userRole: "owner", currentUserUid: "self", displayUserName: "監督", canUploadVideos: false };
const video = (id, patch = {}) => ({ id, title: id, videoUrl: "https://youtu.be/abcdefghijk", tags: [{ id: "t", label: "得点", videoTime: 10, status: "shared", uid: "self", user: "監督" }], ...patch });
const snap = (items) => ({ docs: items.map(({ id, ...value }) => ({ id, data: () => value })) });
function load(file, modules, prepare = (source) => source, globals = {}) {
  const code = transformSync(prepare(fs.readFileSync(path.join(root, file), "utf8")), {
    configFile: false, babelrc: false, plugins: ["@babel/plugin-transform-react-jsx", "@babel/plugin-transform-modules-commonjs"],
  }).code;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, Map, Set, AbortController, URL, global: {}, console, __DEV__: false,
    ...globals,
    setTimeout: () => 1, clearTimeout: idle, setInterval: () => 1, clearInterval: idle,
    require(name) { assert.ok(name in modules, `Unexpected import: ${name}`); return modules[name]; } });
  return module.exports;
}
function hooks() {
  const slots = []; let cursor, effects, tree, component;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === "function" ? initial() : initial };
      slots[i].set ||= update => { slots[i].value = typeof update === "function" ? update(slots[i].value) : update; };
      return [slots[i].value, slots[i].set]; },
    useRef(value) { return slots[cursor++] ||= { current: value }; },
    useMemo(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { value: fn(), deps }; return slots[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) { const old = slots[i]; slots[i] = { deps }; effects.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); }); } },
  };
  const render = () => { cursor = 0; effects = []; tree = component(); effects.forEach(fn => fn()); return tree; };
  return { react: { __esModule: true, default: react, ...react }, render,
    mount(fn) { component = fn; render(); return render(); },
    unmount() { slots.forEach(slot => slot.cleanup?.()); }, get tree() { return tree; } };
}
const walk = (node, fn) => !node || typeof node !== "object" ? [] : [
  ...(!Array.isArray(node) && fn(node) ? [node] : []),
  ...(Array.isArray(node) ? node : [...(node.children || []), node.props?.ListHeaderComponent, node.props?.ListEmptyComponent]).flatMap(child => walk(child, fn)),
];
const textOf = (node) => node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : (Array.isArray(node) ? node : node.children || []).map(textOf).join("");
function button(h, label) {
  const found = walk(h.tree, (node) => node.type === "TouchableOpacity" && textOf(node) === label)[0];
  assert.ok(found, `Missing button ${label}`); return found.props;
}
const native = (os = "android", alerts = []) => new Proxy({ StyleSheet: { create: value => value, absoluteFillObject: {} },
  Platform: { OS: os }, useWindowDimensions: () => ({ width: 390, height: 844 }), Keyboard: { dismiss: idle }, Alert: { alert: (...args) => alerts.push(args) },
}, { get: (target, name) => target[name] ?? name });

function loadTagSizes(h, storage = {}, getSizeOverride) {
  return load("src/components/VideoTagSize.js", {
    react: { ...h.react, useSyncExternalStore(subscribe, getSnapshot) {
      const [value, setValue] = h.react.useState(getSnapshot);
      h.react.useEffect(() => subscribe(() => setValue(getSnapshot())), [subscribe, getSnapshot]);
      return getSizeOverride ? getSizeOverride() : value;
    } },
    "react-native": native(),
    "@react-native-async-storage/async-storage": { getItem: async () => null, setItem: async () => {}, ...storage },
  });
}

test("video tag size defaults to large, restores a saved choice, and ignores an unknown saved value", async () => {
  for (const saved of [null, "small", "constructor"]) {
    const h = hooks();
    const { useVideoTagSize } = loadTagSizes(h, { getItem: async () => saved });
    h.mount(useVideoTagSize);
    assert.equal(h.tree.size, "large");
    await tick(); h.render();
    assert.equal(h.tree.size, saved === "small" ? "small" : "large");
  }
});

test("a late tag size read cannot override a selection, and rapid changes persist in order", async () => {
  const h = hooks();
  const read = deferred(), firstWrite = deferred(), writes = [];
  let reads = 0;
  const { useVideoTagSize } = loadTagSizes(h, {
    getItem: () => { reads++; return read.promise; },
    setItem: (_key, size) => { writes.push(size); return size === "medium" ? firstWrite.promise : Promise.resolve(); },
  });
  h.mount(() => [useVideoTagSize(), useVideoTagSize()]);
  assert.equal(reads, 1);
  h.tree[0].cycleSize();
  h.render();
  assert.equal(h.tree[1].size, "medium");
  h.tree[1].cycleSize();
  h.tree[1].cycleSize();
  read.resolve("small");
  await tick(); h.render();
  assert.deepEqual(h.tree.map(value => value.size), ["large", "large"]);
  assert.deepEqual(writes, ["medium"]);
  firstWrite.resolve(); await tick();
  assert.deepEqual(writes, ["medium", "small", "large"]);
});

test("the tag size button cycles large to medium to small and back to large", () => {
  const h = hooks();
  const { VideoTagSizeButton } = loadTagSizes(h);
  h.mount(() => VideoTagSizeButton({}));
  for (const [current, next] of [["大", "中"], ["中", "小"], ["小", "大"]]) {
    const control = button(h, `タグサイズ ${current}`);
    assert.equal(control.accessibilityHint, `タグサイズを「${next}」に切り替えます`);
    control.onPress(); h.render();
    assert.equal(button(h, `タグサイズ ${next}`).accessibilityLabel, `タグサイズ ${next}`);
  }
});

test("guidance respects existing create/add roles and visible tags, including legacy ownership", () => {
  for (const role of ["owner", "admin", "staff", "captain", "member", "guardian", "alumni", "unknown"]) {
    for (const allowed of [false, true]) {
      const result = guidance.viewingPermissions(role, allowed);
      assert.equal(result.canAdd, ["owner", "admin", "staff"].includes(role));
      assert.equal(result.canCreate, ["owner", "admin", "staff", "captain"].includes(role) || (["member", "guardian"].includes(role) && allowed));
    }
  }
  assert.equal(guidance.hasViewingTags(video("a"), viewer), true);
  const alumni = { ...viewer, userRole: 'alumni', canUploadVideos: true, canEditTags: true };
  assert.equal(guidance.canManageViewingProject(alumni), false);
  assert.equal(guidance.canUseViewingVideo(video('alumni-view'), alumni), true);
  for (const patch of [{ status: "deleted" }, { videoUrl: "" }, { tags: [] }, { tags: [{ uid: "other", user: "監督", status: "private" }] }]) {
    assert.equal(guidance.hasViewingTags(video("a", patch), viewer), false);
  }
  const privateVideo = video("a", { tags: [{ uid: "self", status: "private" }, { user: "監督", status: "private" }, { uid: "other", user: "監督", status: "private" }] });
  assert.equal(guidance.ownPrivateTagCount([privateVideo], viewer), 2);
  assert.equal(guidance.hasViewingTags(video("a", { participants: "coach" }), { ...viewer, userRole: "member" }), false);
});

function serviceEnvironment() {
  const calls = [], writes = [], records = new Map([["projects/a", video("a")]]);
  let read = async () => snap([]), failCommit = false;
  const sdk = {
    collection: (_db, ...parts) => parts.join("/"),
    doc: (base, ...parts) => parts.length ? { id: parts.at(-1), path: parts.slice(-2).join("/") } : { id: "new", path: "highlightProjects/new" },
    query: (ref, filter) => ({ ref, filter }), where: (...parts) => parts,
    getDocsFromServer: async q => { calls.push(q); return read(q); }, serverTimestamp: () => "server-time",
    runTransaction: async (_db, fn) => {
      const pending = [], result = await fn({
        get: async ref => ({ exists: () => records.has(ref.path), data: () => records.get(ref.path) }),
        set: (ref, data) => pending.push({ ref, data }), update: (ref, data) => pending.push({ ref, data }),
      });
      if (failCommit) throw new Error("offline");
      writes.push(...pending); return result;
    },
  };
  const service = load("src/services/videoViewingService.js", { "firebase/firestore": sdk, "../firebase": { db: "db" }, "../utils/videoViewingGuidance": guidance });
  return { service, calls, writes, records, setRead(fn) { read = fn; }, fail() { failCommit = true; } };
}
test("membership checks bypass the latest-50 list, chunk 30 IDs, and ignore deleted destinations", async () => {
  const e = serviceEnvironment();
  e.setRead(async () => snap([{ id: "old", title: "Older", videoIds: ["a", "v30"] }, { id: "deleted", status: "deleted", videoIds: ["a"] }]));
  const ids = ["a", ...Array.from({ length: 31 }, (_, i) => `v${i}`), "a"];
  const result = await e.service.findVideoViewingProjects("team", ids);
  assert.equal(e.calls.length, 2); assert.equal(e.calls[0].filter[2].length, 30);
  assert.equal(e.calls[1].filter[2].length, 2);
  assert.deepEqual(plain(result.a.map(item => item.id)), ["old"]);
  assert.deepEqual(plain(result.v30.map(item => item.id)), ["old"]);
  assert.deepEqual(plain(result.v0), []);
  assert.equal(e.writes.length, 0);
  const count = e.calls.length; await e.service.findVideoViewingProjects("team", []); assert.equal(e.calls.length, count);
});
test("offline membership fails rather than reporting unregistered videos", async () => {
  const e = serviceEnvironment(); e.setRead(async () => { throw new Error("offline"); });
  await assert.rejects(e.service.findVideoViewingProjects("team", ["a"]), /offline/);
});
test("creation returns the real saved ID without publishing tags; writes fail atomically", async () => {
  const e = serviceEnvironment(), source = video("a", { tags: [{ uid: "self", status: "private" }] }); e.records.set("projects/a", source);
  const created = await e.service.createVideoViewingProject("team", "  振り返り  ", ["a", "a"], viewer);
  assert.equal(created.id, "new"); assert.equal(created.title, "振り返り");
  assert.equal(e.writes.length, 1); assert.deepEqual(plain(e.writes[0].data.videoIds), ["a"]);
  assert.equal(e.writes[0].data.createdBy, "self"); assert.equal(e.writes[0].data.createdAt, "server-time");
  assert.equal(source.tags[0].status, "private");
  const offline = serviceEnvironment(); offline.fail();
  await assert.rejects(offline.service.createVideoViewingProject("team", "a", ["a"], viewer), /offline/);
  assert.equal(offline.writes.length, 0);
});
test("existing additions preserve other videos and recheck current deleted/hidden sources", async () => {
  const e = serviceEnvironment(); e.records.set("highlightProjects/h", { title: "既存", videoIds: ["b", "concurrent"] });
  const saved = await e.service.addVideosToViewingProject("team", "h", ["a", "a"], viewer);
  assert.deepEqual(plain(saved.videoIds), ["b", "concurrent", "a"]);
  for (const invalid of [undefined, { status: "deleted" }]) {
    if (invalid) e.records.set("highlightProjects/h", invalid); else e.records.delete("highlightProjects/h");
    await assert.rejects(e.service.addVideosToViewingProject("team", "h", ["a"], viewer), /削除/);
  }
  e.records.set("highlightProjects/h", { videoIds: [] }); e.records.set("projects/a", video("a", { status: "deleted" }));
  await assert.rejects(e.service.addVideosToViewingProject("team", "h", ["a"], viewer), /動画/);
  assert.equal(e.writes.length, 1);
});
test("unauthorized actions reject without reads/writes and creation rejects invisible tags", async () => {
  const e = serviceEnvironment();
  await assert.rejects(e.service.createVideoViewingProject("team", "a", ["a"], { ...viewer, userRole: "member" }), /権限/);
  await assert.rejects(e.service.addVideosToViewingProject("team", "h", ["a"], { ...viewer, userRole: "captain" }), /権限/);
  e.records.set("projects/a", video("a", { tags: [{ uid: "other", status: "private" }] }));
  await assert.rejects(e.service.createVideoViewingProject("team", "a", ["a"], viewer), /動画/);
  assert.equal(e.calls.length, 0); assert.equal(e.writes.length, 0);
});

test("registration hook never publishes stale team/ID results and requires a successful retry", async () => {
  const h = hooks(), requests = [];
  const { useVideoViewingRegistration } = load("src/hooks/useVideoViewingRegistration.js", { react: h.react,
    "../services/videoViewingService": { findVideoViewingProjects: (team, ids) => { const d = deferred(); requests.push({ team, ids, ...d }); return d.promise; } } });
  let team = "a", ids = ["a"], enabled = true, revision = "";
  h.mount(() => useVideoViewingRegistration(team, ids, enabled, revision));
  assert.equal(h.tree.status, "loading");
  team = "b"; h.render(); requests[0].resolve({ a: [{ id: "wrong-team" }] }); await tick(); h.render();
  assert.equal(h.tree.status, "loading"); assert.deepEqual(plain(h.tree.byVideo), {});
  requests[1].reject(new Error("offline")); await tick(); h.render(); assert.equal(h.tree.status, "error");
  h.tree.retry(); h.render(); assert.equal(h.tree.status, "loading");
  requests[2].resolve({ a: [] }); await tick(); h.render(); assert.equal(h.tree.status, "ready");
  ids = ["a", "a"]; h.render(); assert.equal(requests.length, 3);
  enabled = false; h.render(); h.render(); enabled = true; h.render();
  assert.equal(h.tree.status, "loading"); requests[3].resolve({ a: [] }); await tick(); h.render();
  revision = "changed"; h.render(); assert.equal(h.tree.status, "loading");
  h.unmount(); requests[4].resolve({ a: [] }); await tick();
});

function modalEnvironment(os, overrides = {}) {
  const h = hooks(), requests = [], completed = [], listCalls = [];
  const props = { teamId: "team", videos: [video("a")], viewer, onCompleted: value => completed.push(value), onClose: idle, ...overrides };
  const component = load("src/components/VideoViewingRegistrationModal.js", { react: h.react, "react-native": native(os),
    "../utils/videoViewingGuidance": guidance,
    "../services/videoViewingService": {
      listVideoViewingProjects: async () => { listCalls.push(true); return [{ id: "older", title: "過去のプロジェクト" }]; },
      createVideoViewingProject: (...args) => { const d = deferred(); requests.push({ args, ...d }); return d.promise; },
      addVideosToViewingProject: (...args) => { const d = deferred(); requests.push({ args, ...d }); return d.promise; },
    },
  }).default;
  h.mount(() => component(props)); return { h, props, requests, completed, listCalls };
}
for (const os of ["android", "ios"]) {
  test(`${os}: dialog preselects the source, keeps failed drafts, and opens only after save success`, async () => {
    const e = modalEnvironment(os), { h } = e;
    const input = walk(h.tree, node => node.type === "TextInput")[0]; assert.equal(input.props.value, "a");
    assert.equal(e.listCalls.length, 0);
    const save = button(h, "追加して閲覧を開く").onPress;
    const failed = save(); save(); h.render();
    assert.equal(e.requests.length, 1); assert.equal(e.completed.length, 0); assert.deepEqual(plain(e.requests[0].args[2]), ["a"]);
    e.requests[0].reject(new Error("保存できません")); await failed; h.render();
    assert.equal(walk(h.tree, node => node.type === "TextInput")[0].props.value, "a");
    assert.equal(e.completed.length, 0); assert.equal(button(h, "追加して閲覧を開く").disabled, false);
    const successful = button(h, "追加して閲覧を開く").onPress(); e.requests[1].resolve({ id: "saved" }); await successful; h.render();
    assert.equal(e.completed[0].id, "saved");
  });
  test(`${os}: destination loading is explicit and permission-dependent`, async () => {
    const e = modalEnvironment(os); button(e.h, "既存に追加").onPress(); e.h.render(); await tick(); e.h.render();
    assert.equal(e.listCalls.length, 1);
    button(e.h, "○ 過去のプロジェクト").onPress(); e.h.render();
    const saving = button(e.h, "追加して閲覧を開く").onPress(); assert.equal(e.requests[0].args[1], "older");
    e.requests[0].resolve({ id: "older" }); await saving;
    const captain = modalEnvironment(os, { viewer: { ...viewer, userRole: "captain" } });
    assert.equal(walk(captain.h.tree, node => node.type === "TouchableOpacity" && textOf(node) === "既存に追加").length, 0);
    assert.equal(captain.listCalls.length, 0);
    const member = modalEnvironment(os, { viewer: { ...viewer, userRole: "member" } });
    assert.equal(walk(member.h.tree, node => node.type === "TouchableOpacity" && textOf(node) === "追加して閲覧を開く").length, 0);
    assert.equal(member.listCalls.length, 0);
  });
}

function screenEnvironment(name, { role = "owner", registration = { status: "ready", byVideo: { a: [] }, retry: idle }, params = {}, os = "android", popupEnabled = true, adResult = async () => false, onAdBlock = idle, clipboard = {}, youtube = { canUpload: async () => false }, readLatestTags } = {}) {
  const h = hooks(), navigationCalls = [], alerts = [], writes = [], historyRequests = [], adAttempts = [];
  const projectLists = [];
  let focused = true, teamId = "team";
  let dimensions = { width: 390, height: 844, fontScale: 1 }, tagSize = "large";
  const screenNative = native(os, alerts);
  screenNative.useWindowDimensions = () => dimensions;
  const v = video("a", { tags: [{ id: "t", label: "得点", videoTime: 10, status: "private", uid: "self", user: "監督" }] });
  const props = { route: { params: { project: v, userRole: role, ...params } }, navigation: {
    navigate: (...args) => navigationCalls.push(args), setParams: value => Object.assign(props.route.params, value), goBack: idle,
  }, currentUser: "監督", currentUserUid: "self", projects: [v], userProfiles: { self: { uid: "self", role } }, tagGroups: [],
  setProjects: projects => projectLists.push(projects) };
  const modules = {
    react: h.react, "react-native": screenNative, "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" },
    "expo-av": { Video: "Video", ResizeMode: { CONTAIN: "contain" } }, "expo-clipboard": clipboard,
    "expo-crypto": { randomUUID: () => "test-tag" },
    "react-native-youtube-iframe": { __esModule: true, default: "YoutubePlayer" },
    "expo-screen-orientation": { unlockAsync: async () => {}, lockAsync: async () => {}, OrientationLock: {} },
    "@react-navigation/native": { CommonActions: {}, useIsFocused: () => focused, usePreventRemove: idle },
    "../ads/AdManager": { useAds: () => ({ setInterstitialBlocked: onAdBlock, showAfterTagPublication: isCurrent => { adAttempts.push(isCurrent); return adResult(isCurrent); } }) },
    "../AuthContext": { useAuth: () => ({ activeTeamId: teamId, user: { uid: "self" } }) }, "../firebase": { auth: { currentUser: { uid: "self" } } },
    "../utils/recordedTagPermissions": permissions, "../utils/videoViewingGuidance": guidance,
    "../utils/recordedTagEditing": require("../utils/recordedTagEditing"),
    "../utils/clipPlaybackTransition": require("../utils/clipPlaybackTransition"), "../utils/tacticalNotes": require("../utils/tacticalNotes"),
    "../utils/youtubePlaybackRateBridge": require("../utils/youtubePlaybackRateBridge"),
    "../utils/videoUrl": require("../utils/videoUrl"),
    "../components/YoutubeUploadPanel": { __esModule: true, default: "YoutubeUploadPanel" },
    "../services/youtubeUploadService": { loadUploadRegistration: async () => null, getUploadedVideoUrl: uploadedUrl, ...youtube },
    "../hooks/useVideoViewingRegistration": { useVideoViewingRegistration: () => registration },
    "../hooks/useVideoPlaybackRate": load("src/hooks/useVideoPlaybackRate.js", { react: h.react }),
    "../hooks/useVideoFullscreenOrientation": { useVideoFullscreenOrientation: () => ({ openLandscape: async () => {}, closeLandscape: idle }) },
    "../services/recordedTagService": {
      mutateProjectRecordedTags: (team, id, change) => {
        const d = deferred();
        const tags = readLatestTags?.() ?? (props.projects.find((project) => project.id === id)?.tags || []);
        const result = change(tags);
        writes.push({ ...d, args: [team, id, { tags: result.tags }] });
        return d.promise.then(() => result);
      },
    },
    "../services/historyDataService": { subscribeProjectsByIds: (_team, _ids, next) => { next([v]); return idle; }, subscribeHistoryDocument: (team, _name, id, next) => { historyRequests.push({ team, id, next }); return idle; } },
    "../components/HistoryLoadingControls": { __esModule: true, default: "HistoryLoadingControls" },
    "../components/GuideHelpLink": { __esModule: true, default: "GuideHelpLink" },
    "../components/RecordedTagEditor": { __esModule: true, default: "RecordedTagEditor" },
    "../components/VideoTagSize": loadTagSizes(h, {}, () => tagSize),
    "../components/VideoViewingRegistrationModal": { __esModule: true, default: "ViewingModal", ViewingProjectPicker: "ViewingPicker" },
    "../services/firestoreService": {
      createProject: async (...args) => { writes.push({ kind: "video-create", args }); },
      updateProject: (...args) => { const d = deferred(); writes.push({ args, ...d }); return d.promise; },
      updateHighlightProject: (...args) => { const d = deferred(); writes.push({ kind: "viewing-update", args, ...d }); return d.promise; },
      deleteHighlightProject: (...args) => { const d = deferred(); writes.push({ kind: "viewing-delete", args, ...d }); return d.promise; },
    },
  };
  const component = load(`src/screens/${name}.js`, modules, (source) => {
    if (popupEnabled) return source;
    const flag = "const POST_PUBLISH_VIEWING_PROMPT_ENABLED = true;";
    assert.ok(source.includes(flag));
    return source.replace(flag, "const POST_PUBLISH_VIEWING_PROMPT_ENABLED = false;");
  }).default;
  h.mount(() => component(props)); return { h, props, navigationCalls, alerts, writes, historyRequests, adAttempts, projectLists,
    setTeam(value) { teamId = value; h.render(); h.render(); },
    setDimensions(value) { dimensions = value; h.render(); },
    setTagSize(value) { tagSize = value; h.render(); },
    setFocused(value) { focused = value; h.render(); h.render(); }, render() { h.render(); return h.render(); } };
}

test("tagging keeps the pending selection and fits compact buttons to their text in landscape", () => {
  const e = screenEnvironment("ProjectDetailScreen");
  const tag = () => walk(e.h.tree, node => node.type === "TouchableOpacity" && textOf(node) === "得点")[0];
  const tagStyle = () => Object.assign({}, ...tag().props.style.flat(Infinity).filter(Boolean));
  tag().props.onPress(); e.render();
  for (const [size, fontSize, paddingHorizontal, paddingVertical, marginRight] of [
    ["large", 13, 15, 10, 10], ["medium", 11, 6, 4, 4], ["small", 9, 4, 3, 3],
  ]) {
    e.setTagSize(size);
    assert.equal(tag().props.accessibilityState.selected, true);
    assert.equal(Object.assign({}, ...tag().children[0].props.style.filter(Boolean)).fontSize, fontSize);
    assert.equal(tagStyle().paddingHorizontal, paddingHorizontal);
    assert.equal(tagStyle().paddingVertical, paddingVertical);
    assert.equal(tagStyle().marginRight, marginRight);
    assert.ok(button(e.h, "「得点」で記録する"));
  }
  e.setDimensions({ width: 800, height: 360, fontScale: 1 });
  e.setTagSize("large");
  assert.equal(tagStyle().width, "48%");
  e.setTagSize("medium");
  assert.equal(tagStyle().width, "auto");
  assert.equal(tagStyle().paddingHorizontal, 4);
  e.setTagSize("small");
  assert.equal(tagStyle().width, "auto");
  assert.equal(tagStyle().maxWidth, "98%");
  assert.equal(tagStyle().paddingHorizontal, 3);
  assert.equal(tagStyle().minHeight, 28);
  assert.equal(tagStyle().minWidth, 30);
  e.setDimensions({ width: 800, height: 360, fontScale: 1.5 });
  assert.equal(tagStyle().width, "48%");
  assert.equal(tag().props.accessibilityState.selected, true);
});
for (const metroDevelopment of [false, true]) test(`upload review and verification preview (Metro development: ${metroDevelopment})`, async () => {
  const h = hooks(), sent = [], operations = [], records = [], opened = [];
  const constants = { expoConfig: { scheme: "smartbukatsu" } };
  let videoName = "";
  let connectionChecks = 0;
  const service = {
    loadUpload: async (_owner, kind) => kind === "connection" ? { connection: "wrapped" } : null,
    getUploadedVideoUrl: uploadedUrl, loadUploadRegistration: async () => null,
    runUploadOperation: async (_owner, operation) => operation(),
    describeConnection: async (_owner, grant) => {
      assert.equal(grant.connection, "wrapped");
      if (++connectionChecks === 1 && metroDevelopment) throw new Error("temporary network error");
      return { connection: "wrapped", channelId: "channel", title: "自分のチャンネル" };
    },
    inspectVideo: asset => asset,
    async startUpload(_owner, grant, source, metadata) {
      sent.push([grant.channelId, source.name, metadata.title, metadata.privacy, metadata.publicConfirmed, metadata.kids]);
      throw new Error("test stop before transfer");
    },
  };
  const panel = load("src/components/YoutubeUploadPanel.js", { react: h.react,
    "expo-constants": constants,
    "expo-web-browser": {},
    "@react-native-community/netinfo": { refresh: async () => ({ type: "cellular", isConnected: true }) },
    "react-native": { ...native("android"), Linking: { openURL: async url => opened.push(url) },
      AppState: { addEventListener: () => ({ remove: idle }) } },
    "expo-av": { Video: "Video", ResizeMode: { CONTAIN: "contain" } },
    "expo-image-picker": { VideoExportPreset: { Passthrough: 0 }, launchImageLibraryAsync: async () => ({
      assets: [{ uri: "file:///practice.mp4", name: "試合", size: 1_000_000_000, duration: 900_000 }],
    }) }, "../services/youtubeUploadService": service }, undefined, { __DEV__: metroDevelopment }).default;
  h.mount(() => panel({ owner: { uid: "self", teamId: "team" }, draft: { title: videoName }, allowed: true,
    onOperationStart: operation => { operations.push(operation); return true; },
    onJobLoaded: (...record) => records.push(record) }));
  const action = title => walk(h.tree, node => node.props?.title === title)[0]?.props;
  const press = async title => { const item = action(title); assert.ok(item && !item.disabled, title); await item.onPress(); h.render(); };
  await tick(); h.render();
  await press("YouTubeへアップロード"); await tick(); h.render();
  if (metroDevelopment) {
    assert.equal(action("端末の動画を選ぶ"), undefined);
    await press("投稿資格を再確認");
    assert.equal(connectionChecks, 2);
    assert.equal(action("チャンネルに再連携"), undefined);
  }
  await press("端末の動画を選ぶ");
  assert.equal(action("限定公開").selected, true);
  assert.equal(walk(h.tree, node => node.props?.accessibilityLabel === "YouTube動画タイトル").length, 0);
  assert.match(textOf(h.tree), /動画名を入力してください。/);
  assert.equal(action("投稿内容を確認").disabled, true);
  await press("公開"); await press("動画を選び直す");
  assert.equal(action("限定公開").selected, true);
  await press("公開"); await press("いいえ"); await press("撮影・掲載の許可を確認");
  for (const emptyName of ["", " 　"]) {
    videoName = emptyName; h.render();
    assert.equal(action("投稿内容を確認").disabled, true);
    assert.match(textOf(h.tree), /動画名を入力してください。/);
  }
  videoName = "練習試合"; h.render();
  await press("投稿内容を確認");
  if (!metroDevelopment) {
    assert.equal(action("案内を表示する"), undefined);
    constants.expoConfig.scheme = "smartbukatsu-dev";
    h.render();
  }
  await press("案内を表示する");
  assert.equal(action("公開で投稿する"), undefined);
  assert.match(textOf(h.tree), /15分を超える動画.*公式の電話番号確認画面が開きます/);
  await press("YouTubeで電話番号を確認");
  await press("YouTubeの機能の利用資格を開く");
  assert.deepEqual(opened, ["https://www.youtube.com/verify", "https://www.youtube.com/account_features"]);
  await press("投稿確認に戻る");
  assert.equal(action("公開で投稿する").disabled, false);
  assert.deepEqual(operations, []);
  videoName = ""; h.render();
  assert.equal(action("公開で投稿する").disabled, true);
  assert.match(textOf(h.tree), /動画名を入力してください。/);
  videoName = "  秋季大会 決勝  "; h.render();
  assert.doesNotMatch(textOf(h.tree), /動画名を入力してください。/);
  assert.ok(walk(h.tree, node => textOf(node) === "秋季大会 決勝").length);
  assert.deepEqual(sent, []);
  assert.deepEqual(operations, []);
  await press("公開で投稿する");
  assert.deepEqual(operations, ["upload"]);
  assert.deepEqual(records, [[null, "upload"]]);
  assert.deepEqual(sent, [["channel", "試合", "秋季大会 決勝", "public", true, false]]);
});

test("a long upload preserves its draft across verification and warns only for uncertain or non-Wi-Fi connections", async () => {
  const h = hooks(), alerts = [], operations = [], selections = [], opened = [], starts = [];
  let changeState;
  let eligibility = "eligible";
  let network = { type: "cellular", isConnected: true };
  const source = { uri: "file:///match.mp4", name: "試合", duration: 121 * 60000, size: 1_000_000_001 };
  const panel = load("src/components/YoutubeUploadPanel.js", { react: h.react,
    "expo-constants": {},
    "expo-web-browser": {},
    "@react-native-community/netinfo": { refresh: async () => network },
    "react-native": { ...native("ios", alerts), Linking: { openURL: async url => opened.push(url) },
      AppState: { addEventListener: (_event, listener) => { changeState = listener; return { remove: idle }; } } },
    "expo-av": { Video: "Video", ResizeMode: { CONTAIN: "contain" } },
    "expo-image-picker": { VideoExportPreset: { Passthrough: 0 }, launchImageLibraryAsync: async () => ({ assets: [source] }) },
    "../services/youtubeUploadService": {
      loadUpload: async () => ({ connection: "wrapped" }), getUploadedVideoUrl: uploadedUrl,
      describeConnection: async () => ({ connection: "wrapped", channelId: "team-channel", title: "部の公式チャンネル",
        longUploadsStatus: eligibility }), inspectVideo: asset => asset,
      loadUploadRegistration: async () => null, runUploadOperation: async (_owner, work) => work(),
      startUpload: async (_owner, _grant, selected, metadata) => { starts.push([selected, metadata]); throw new Error("test stop before transfer"); },
    } }).default;
  h.mount(() => panel({ owner: { uid: "self", teamId: "team" }, draft: { title: "大会" }, allowed: true,
    onJobLoaded: idle, onSelectionChange: value => selections.push(value),
    onOperationStart: value => { operations.push(value); return true; } }));
  const action = title => walk(h.tree, node => node.props?.title === title)[0]?.props;
  const press = async title => { const item = action(title); assert.ok(item && !item.disabled, title); await item.onPress(); h.render(); };
  await tick(); h.render();
  await press("YouTubeへアップロード"); await tick(); h.render();
  await press("端末の動画を選ぶ");
  assert.deepEqual(selections, [true]);
  assert.match(textOf(h.tree), /15分を超える動画.*公式の電話番号確認画面が開きます/);
  await press("非公開"); await press("いいえ"); await press("撮影・掲載の許可を確認");
  assert.equal(action("投稿内容を確認").disabled, true);
  eligibility = "disallowed";
  await press("投稿資格を再確認");
  assert.equal(action("YouTubeで電話番号を確認"), undefined);
  assert.match(textOf(h.tree), /電話番号の確認だけでは解除できません/);
  await press("YouTubeの機能の利用資格を開く");
  assert.deepEqual(opened, ["https://www.youtube.com/account_features"]);

  eligibility = "eligible";
  changeState("background"); changeState("active"); await tick(); h.render();
  await press("YouTubeで電話番号を確認");
  assert.deepEqual(opened, ["https://www.youtube.com/account_features", "https://www.youtube.com/verify"]);
  eligibility = "allowed";
  changeState("background"); changeState("active"); await tick(); h.render();
  assert.equal(action("YouTubeで電話番号を確認"), undefined);
  assert.equal(action("非公開").selected, true);
  await press("投稿内容を確認");
  const attempt = press("この内容で投稿する");
  await tick();
  assert.match(alerts[0][0], /接続されていません/);
  assert.deepEqual(operations, []);
  alerts[0][2][0].onPress(); await attempt;
  assert.deepEqual(starts, []);

  network = { type: "unknown", isConnected: false, isInternetReachable: true };
  const unknown = press("この内容で投稿する");
  await tick();
  assert.match(alerts[1][0], /接続を確認できません/);
  alerts[1][3].onDismiss(); await unknown;
  assert.deepEqual(operations, []);

  network = { type: "none", isConnected: false };
  await press("この内容で投稿する");
  assert.match(textOf(h.tree), /インターネットに接続/);
  assert.deepEqual(operations, []);

  network = { type: "wifi", isConnected: true };
  await press("この内容で投稿する");
  assert.equal(alerts.length, 2);
  assert.deepEqual(operations, ["upload"]);
  assert.equal(starts[0][0], source);
  assert.equal(starts[0][1].privacy, "private");
});

test("the upload panel pauses on background and publishes the still-resumable record", async () => {
  const h = hooks(), alerts = [], operations = [], records = [];
  const pending = { projectId: "stable-id", session: "session", channelId: "channel", title: "試合",
    source: { size: 1_000_000_001 } };
  let changeState, transferSignal;
  const panel = load("src/components/YoutubeUploadPanel.js", { react: h.react, "expo-image-picker": {},
    "expo-constants": {},
    "expo-web-browser": {},
    "@react-native-community/netinfo": { refresh: async () => ({ type: "unknown", isConnected: false, isInternetReachable: true }) },
    "expo-av": { Video: "Video" },
    "react-native": { ...native("android", alerts), AppState: { addEventListener: (_event, listener) => {
      changeState = listener; return { remove: idle };
    } } },
    "../services/youtubeUploadService": {
      getUploadedVideoUrl: uploadedUrl,
      loadUpload: async (_owner, kind) => kind === "connection" ? { channelId: "channel" } : pending,
      runUploadOperation: async (_owner, operation) => operation(),
      loadUploadRegistration: async () => pending,
      sendUpload: async (_owner, _grant, _job, signal) => {
        transferSignal = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("送信を一時停止しました。")));
        });
      },
    },
  }).default;
  h.mount(() => panel({ owner: { uid: "self", teamId: "team" }, draft: { title: "試合" }, allowed: true,
    job: pending, interrupted: true,
    onOperationStart: operation => { operations.push(operation); return true; },
    onJobLoaded: (...record) => records.push(record) }));
  await tick(); h.render();
  const resume = () => walk(h.tree, node => node.props?.title === "同じ投稿を再開")[0].props;
  const transfer = resume().onPress();
  await tick();
  assert.deepEqual(operations, []);
  assert.equal(alerts[0][0], "Wi-Fi接続を確認できません");
  alerts[0][2][1].onPress();
  await tick(); h.render();
  assert.deepEqual(operations, ["upload"]);
  assert.equal(resume().disabled, true);
  assert.equal(transferSignal.aborted, false);
  changeState("background");
  await transfer; h.render();
  assert.equal(transferSignal.aborted, true);
  assert.deepEqual(records, [[pending, "upload"]]);
  assert.equal(resume().disabled, false);
  assert.match(textOf(h.tree), /送信を一時停止しました。/);
  h.unmount();
});

const createChannelEntry = "初めての方：YouTubeチャンネルを作成";
const connectChannelEntry = "自分のYouTubeチャンネルを連携";
const connectedChannel = { channelId: "channel", title: "部の公式チャンネル", connection: "wrapped" };
const connectFailure = (reason, message) => Object.assign(new Error(message), { details: { reason } });

function channelCreationPanel(os, { connection = async () => null, ...options } = {}) {
  const h = hooks(), opened = [], attempts = [];
  let changeState;
  const props = { owner: { uid: "self", teamId: "team" }, draft: {}, allowed: true, ...options.props };
  const panel = load("src/components/YoutubeUploadPanel.js", {
    react: h.react, "expo-image-picker": {}, "expo-constants": {}, "expo-av": {},
    "@react-native-community/netinfo": {},
    "expo-web-browser": { async openBrowserAsync(url, params) {
      assert.equal(params.createTask, false);
      opened.push(url);
      return options.open?.() ?? { type: os === "android" ? "opened" : "cancel" };
    } },
    "react-native": { ...native(os), AppState: { addEventListener(_event, listener) {
      changeState = listener;
      return { remove: idle };
    } } },
    "../services/youtubeUploadService": {
      getUploadedVideoUrl: uploadedUrl, loadUpload: connection,
      async connectYoutube(owner, check, requiredChannelId) {
        attempts.push({ owner, requiredChannelId });
        return options.connect?.(check);
      },
    },
  }).default;
  h.mount(() => panel(props));
  const action = title => walk(h.tree, node => node.props?.title === title)[0]?.props;
  async function press(title) {
    const target = action(title);
    assert.ok(target && !target.disabled, title);
    await target.onPress();
    h.render();
  }
  function returnFromBrowser() {
    changeState("background");
    changeState("active");
    h.render();
  }
  return { h, props, opened, attempts, action, press, returnFromBrowser };
}

for (const os of ["android", "ios"]) {
  test(os + ": closes the browser without linking and only connects when the user presses an OAuth action", async () => {
    const loading = deferred();
    let browserError = false;
    let connected = null;
    const e = channelCreationPanel(os, {
      connection: () => loading.promise,
      open() { if (browserError) throw new Error("browser unavailable"); },
      connect: () => connected,
    });
    assert.equal(e.action(createChannelEntry), undefined);
    loading.resolve(null);
    await tick(); e.h.render();
    assert.equal(e.action(createChannelEntry), undefined);
    await e.press("YouTubeへアップロード");
    await e.press(createChannelEntry);
    assert.match(textOf(e.h.tree), /チャンネル名とハンドル/);
    browserError = true;
    await e.press("YouTubeでチャンネルを作成");
    assert.match(textOf(e.h.tree), /ページを開けませんでした。もう一度お試しください/);
    browserError = false;
    await e.press("YouTubeでチャンネルを作成");
    e.returnFromBrowser();
    assert.match(e.opened[1], /^https:\/\/m\.youtube\.com\/create_channel\?chromeless=1&next=\/channel_creation_done$/);
    assert.equal(e.attempts.length, 0);
    assert.equal(e.action("端末の動画を選ぶ"), undefined);
    await e.press("YouTube公式ヘルプ");
    assert.equal(e.opened[2], "https://support.google.com/youtube/answer/1646861?hl=ja");
    e.returnFromBrowser();
    await e.press("作成したチャンネルを連携");
    assert.equal(e.attempts.length, 1);
    assert.equal(e.action("端末の動画を選ぶ"), undefined);
    assert.equal(e.action("作成したチャンネルを連携").disabled, false);
    connected = connectedChannel;
    await e.press("別のアカウントで連携");
    assert.equal(e.attempts.length, 2);
    assert.match(textOf(e.h.tree), /投稿先　部の公式チャンネル/);
    assert.equal(e.action("端末の動画を選ぶ").disabled, false);
    assert.equal(e.action(createChannelEntry), undefined);
  });

  test(os + ": a different linked channel can be replaced without discarding the upload record", async () => {
    const job = { projectId: "stable-id", channelId: connectedChannel.channelId, session: "session", title: "中断した試合" };
    const operations = [];
    let result = null;
    const e = channelCreationPanel(os, {
      props: { interrupted: true, job, onOperationStart: operation => operations.push(operation) },
      connection: async () => ({ channelId: "another-channel", title: "別のチャンネル", connection: "old" }),
      connect: () => result,
    });
    await tick(); e.h.render();
    assert.equal(e.action("同じ投稿を再開"), undefined);
    assert.equal(e.action(createChannelEntry), undefined);
    assert.match(textOf(e.h.tree), /中断した試合/);
    await e.press("元のチャンネルに再連携");
    assert.equal(e.action("同じ投稿を再開"), undefined);
    assert.match(textOf(e.h.tree), /中断した試合/);
    result = connectedChannel;
    await e.press("元のチャンネルに再連携");
    assert.deepEqual(e.attempts.map(attempt => attempt.requiredChannelId), [job.channelId, job.channelId]);
    assert.match(textOf(e.h.tree), /投稿先　部の公式チャンネル/);
    assert.match(textOf(e.h.tree), /中断した試合/);
    assert.equal(e.action("元のチャンネルに再連携"), undefined);
    assert.equal(e.action("同じ投稿を再開").disabled, false);
    assert.deepEqual(operations, []);
    e.h.unmount();
  });
}

test("ios: a locked system browser offers a retry for both channel creation and help", async () => {
  let type = "locked";
  const e = channelCreationPanel("ios", { open: () => ({ type }) });
  await tick(); e.h.render();
  await e.press("YouTubeへアップロード");
  await e.press(createChannelEntry);
  for (const title of ["YouTubeでチャンネルを作成", "YouTube公式ヘルプ"]) {
    type = "locked";
    await e.press(title);
    assert.match(textOf(e.h.tree), /YouTubeのページを開けませんでした。もう一度お試しください/);
    type = "cancel";
    await e.press(title);
    assert.doesNotMatch(textOf(e.h.tree), /YouTubeのページを開けませんでした/);
  }
  assert.equal(e.opened.length, 4);
  assert.equal(e.attempts.length, 0);
  assert.equal(e.action("作成したチャンネルを連携").disabled, false);
  e.h.unmount();
});

test("the upload panel offers channel creation only on a successful empty local connection read for a new upload", async () => {
  for (const settings of [
    { props: { hasVideoUrl: true } },
    { props: { allowed: false } },
    { props: { job: { projectId: "stable-id" } } },
    { props: { interrupted: true } },
    { connection: async () => ({ ...connectedChannel }) },
    { connection: async () => ({ connection: "wrapped", requiresReconnect: true }) },
    { connection: async () => { throw new Error("unreadable"); } },
  ]) {
    const e = channelCreationPanel("android", settings);
    await tick(); e.h.render();
    if (e.action("YouTubeへアップロード")) await e.press("YouTubeへアップロード");
    assert.equal(e.action(createChannelEntry), undefined);
    assert.equal(e.action("チャンネルを作成"), undefined);
    e.h.unmount();
  }
});

test("only signup and channel-not-found errors offer creation and account reselection from the existing connect button", async () => {
  for (const [reason, message] of [
    ["youtube-signup-required", "このGoogleアカウントにはYouTubeチャンネルがありません。"],
    ["youtube-channel-not-found", "このアカウントでは投稿先チャンネルを確認できませんでした。"],
  ]) {
    let failure = connectFailure(reason, message);
    const e = channelCreationPanel("android", { connect: () => { throw failure; } });
    await tick(); e.h.render();
    await e.press("YouTubeへアップロード");
    await e.press(connectChannelEntry);
    assert.ok(textOf(e.h.tree).includes(message));
    assert.ok(e.action("チャンネルを作成"));
    assert.ok(e.action("別のアカウントで連携"));
    failure = new Error("投稿するYouTubeチャンネルを1件選択してください。");
    await e.press("別のアカウントで連携");
    assert.ok(textOf(e.h.tree).includes(failure.message));
    assert.ok(e.action(createChannelEntry));
    assert.equal(e.action("別のアカウントで連携"), undefined);
    e.h.unmount();
  }
});

test("a resumed upload passes its channel ID and offers only relinking to the original channel", async () => {
  const message = "再開する動画を投稿した元のチャンネルを選んでください。";
  const e = channelCreationPanel("ios", {
    props: { interrupted: true, job: { projectId: "stable-id", channelId: "original", session: "session" } },
    connect: () => { throw connectFailure("youtube-signup-required", message); },
  });
  await tick(); e.h.render();
  await e.press("元のチャンネルに再連携");
  assert.equal(e.attempts[0].requiredChannelId, "original");
  assert.ok(textOf(e.h.tree).includes(message));
  assert.equal(e.action(createChannelEntry), undefined);
  assert.equal(e.action("チャンネルを作成"), undefined);
  assert.equal(e.action("別のアカウントで連携"), undefined);
});

test("an old user's or team's OAuth result does not show errors or a destination in the new upload panel", async () => {
  for (const owner of [{ uid: "other", teamId: "team" }, { uid: "self", teamId: "other" }]) {
    for (const result of ["error", "success"]) {
      const pending = deferred();
      let current = true;
      const old = channelCreationPanel("ios", {
        connect: () => pending.promise, props: { isCurrentForm: () => current },
      });
      await tick(); old.h.render();
      await old.press("YouTubeへアップロード");
      const attempt = old.action(connectChannelEntry).onPress();
      current = false;
      const next = channelCreationPanel("ios", { props: { owner } });
      await tick(); next.h.render();
      await next.press("YouTubeへアップロード");
      if (result === "error") pending.reject(connectFailure("youtube-signup-required", "古い結果"));
      else pending.resolve(connectedChannel);
      await attempt;
      for (const e of [old, next]) {
        e.h.render();
        assert.equal(e.action("チャンネルを作成"), undefined);
        assert.equal(e.action("端末の動画を選ぶ"), undefined);
        assert.doesNotMatch(textOf(e.h.tree), /古い結果|部の公式チャンネル/);
      }
      old.h.unmount();
      next.h.unmount();
    }
  }
});

for (const os of ["android", "ios"]) {
  test(os + ": a manual video draft survives a role change with continued registration access", () => {
    const e = screenEnvironment("ProjectListScreen", { os, role: "staff" });
    button(e.h, "新規追加").onPress(); e.render();
    const modal = () => walk(e.h.tree, node => node.type === "Modal" &&
      textOf(node).includes("新しい動画を追加"))[0];
    const url = () => walk(modal(), node => node.props?.placeholder === "https://youtu.be/...")[0];
    url().props.onChangeText("https://youtu.be/abcdefghijk");
    e.props.userProfiles.self.role = "captain"; e.render();
    assert.equal(modal().props.visible, true);
    assert.equal(url().props.value, "https://youtu.be/abcdefghijk");
    e.props.userProfiles.self.role = "member"; e.render();
    assert.equal(modal().props.visible, false);
    e.props.userProfiles.self.role = "staff"; e.render();
    button(e.h, "新規追加").onPress(); e.render();
    e.setTeam("other-team");
    assert.equal(modal().props.visible, false);
  });

  for (const role of ["owner", "guardian"]) {
    test(os + ": " + role + " restores the last submitted video draft and retries the same YouTube project", async () => {
      const canLimitAudience = role === "owner";
      const openLabel = canLimitAudience ? "新規追加" : "YouTube動画を登録";
      const audience = canLimitAudience ? "coach" : "team";
      const saves = [];
      const job = { videoId: "abcdefghijk", title: "試合映像", projectId: "stable-id",
        draft: { title: "練習試合", type: "試合", participants: "team", tagGroupId: null } };
      const e = screenEnvironment("ProjectListScreen", { os, role, youtube: {
        canUpload: async () => true,
        loadUploadRegistration: async () => job,
        async saveUploadedProject(owner, project) {
          const { title, type, participants, tagGroupId } = project;
          job.draft = { title, type, participants, tagGroupId };
          saves.push([owner.uid, owner.teamId, project.id, title, participants, project.videoUrl]);
          if (saves.length === 1) throw new Error("offline");
        },
      } });
      await tick(); e.render();
      button(e.h, openLabel).onPress(); e.render();
      await tick(); e.render();
      const panel = () => walk(e.h.tree, node => node.type === "YoutubeUploadPanel")[0];
      const input = () => walk(e.h.tree, node => node.props?.placeholder === "https://youtu.be/...")[0];
      assert.equal(input().props.editable, canLimitAudience);
      assert.equal(input().props.value, "https://www.youtube.com/watch?v=abcdefghijk");
      const name = () => walk(e.h.tree, node => node.props?.placeholder === "例: 秋季大会 決勝戦")[0];
      name().props.onChangeText("指導者用の映像");
      if (canLimitAudience) button(e.h, "指導者のみ").onPress();
      e.render();
      await button(e.h, "作成する").onPress(); e.render();
      assert.equal(e.alerts.at(-1)[0], "アプリへの保存を確認できません");
      button(e.h, "キャンセル").onPress(); e.render();
      await tick(); e.render();
      button(e.h, openLabel).onPress(); e.render();
      await tick(); e.render();
      assert.equal(name().props.value, "指導者用の映像");
      assert.equal(panel().props.draft.participants, audience);
      await button(e.h, "作成する").onPress(); e.render();
      assert.deepEqual(saves, Array(2).fill(["self", "team", "stable-id", "指導者用の映像", audience, "https://www.youtube.com/watch?v=abcdefghijk"]));
      assert.equal(e.alerts.at(-1)[0], "成功");
    });
  }

  test(os + ": ordinary create cannot save during YouTube start, interruption, restore or URL mismatch", async () => {
    const reads = [], saves = [];
    const pending = { projectId: "stable-id", session: "test-session", title: "練習試合",
      draft: { title: "練習試合", type: "試合", participants: "team", tagGroupId: null } };
    const completed = { ...pending, session: null, videoId: "abcdefghijk" };
    const clipboard = { getStringAsync: async () => "https://youtu.be/other-video" };
    const e = screenEnvironment("ProjectListScreen", { os, clipboard, youtube: {
      canUpload: async () => true,
      loadUploadRegistration() { const read = deferred(); reads.push(read); return read.promise; },
      saveUploadedProject(owner, project) {
        const save = deferred();
        saves.push({ owner, project, ...save });
        return save.promise;
      },
    } });
    const panel = () => walk(e.h.tree, node => node.type === "YoutubeUploadPanel")[0].props;
    const input = placeholder => walk(e.h.tree, node => node.props?.placeholder === placeholder)[0].props;
    const formUrl = () => input("https://youtu.be/...");
    const submit = (label = "作成する") => button(e.h, label);
    const assertBlocked = async (label = "作成する") => {
      const action = submit(label);
      assert.equal(action.disabled, true);
      assert.equal(action.accessibilityState.disabled, true);
      await action.onPress();
      assert.equal(e.projectLists.length, 0);
      assert.equal(e.writes.length, 0);
      assert.equal(saves.length, 0);
    };

    button(e.h, "新規追加").onPress(); e.render();
    input("例: 秋季大会 決勝戦").onChangeText("練習試合"); e.render();
    await assertBlocked("投稿記録を確認中…");
    reads[0].resolve(null); await tick(); e.render();
    assert.equal(panel().hasVideoUrl, false);
    assert.equal(panel().isCurrentForm(), true);
    await assertBlocked();
    formUrl().onChangeText("リンクではない文字列"); e.render();
    await assertBlocked();
    for (const url of ["https://www.youtube.com/", "https://www.youtube.com/@team", "https://www.youtube.com/playlist?list=abcdefghijk", "https://youtu.be/short", "https://vimeo.com/", "https://WWW.VIMEO.COM/?utm_source=sample"]) {
      formUrl().onChangeText(url); e.render();
      await assertBlocked();
    }
    for (const url of ["https://www.youtube.com/watch?si=sample&v=abcdefghijk", "https://YOUTU.BE/abcdefghijk", "https://www.youtube.com/shorts/abcdefghijk?si=sample", "https://www.youtube.com/live/abcdefghijk"]) {
      formUrl().onChangeText(url); e.render();
      assert.equal(submit().disabled, false);
    }
    formUrl().onChangeText("https://example.test/practice.mp4"); e.render();
    assert.equal(panel().hasVideoUrl, true);
    const previouslyEnabled = submit();
    assert.equal(previouslyEnabled.disabled, false);
    const originalPanel = panel();
    originalPanel.onSelectionChange(true);
    await previouslyEnabled.onPress();
    e.render();
    await assertBlocked();
    originalPanel.onSelectionChange(false); e.render();
    assert.equal(submit().disabled, false);
    originalPanel.onSelectionChange(true); e.render();
    assert.equal(originalPanel.onOperationStart("upload"), true);
    await previouslyEnabled.onPress();
    e.render();
    await assertBlocked("アップロード中…");
    originalPanel.onJobLoaded(pending, "upload"); e.render();
    await assertBlocked();

    e.setFocused(false);
    e.setFocused(true);
    await assertBlocked("投稿記録を確認中…");
    originalPanel.onJobLoaded(completed, "upload");
    reads[1].reject(new Error("storage read failed")); await tick(); e.render();
    await assertBlocked();
    button(e.h, "投稿記録を再確認").onPress(); e.render();
    await assertBlocked("投稿記録を確認中…");
    reads[2].resolve(pending); await tick(); e.render();
    assert.equal(panel().job.projectId, pending.projectId);
    await assertBlocked();

    formUrl().onChangeText("https://youtu.be/other-video"); e.render();
    assert.equal(panel().onOperationStart("upload"), true);
    panel().onJobLoaded(completed, "upload"); e.render();
    assert.equal(e.alerts.at(-1)[0], "入力中のURLを置き換えますか？");
    await assertBlocked();
    panel().onApplyResult(completed);
    e.alerts.at(-1)[2].find(option => option.text === "反映する").onPress(); e.render();
    const readySubmit = submit();
    formUrl().onChangeText(""); e.render();
    await readySubmit.onPress(); // A stale tap must see the updated URL.
    await assertBlocked();
    formUrl().onChangeText(uploadedUrl(completed)); e.render();
    if (os === "android") {
      const beforePaste = submit();
      await button(e.h, "貼り付け").onPress(); e.render();
      await beforePaste.onPress();
      await assertBlocked();
      formUrl().onChangeText(uploadedUrl(completed)); e.render();
    }

    const first = submit().onPress();
    await submit().onPress();
    assert.equal(saves.length, 1);
    saves[0].reject(new Error("offline")); await first; e.render();
    const retry = submit().onPress();
    await submit().onPress();
    assert.equal(saves.length, 2);
    for (const { owner, project } of saves) {
      assert.deepEqual(plain(owner), { uid: "self", teamId: "team" });
      assert.equal(project.id, pending.projectId);
      assert.equal(project.videoUrl, uploadedUrl(completed));
    }
    saves[1].resolve(); await retry;
    assert.equal(e.alerts.at(-1)[0], "成功");
    assert.equal(e.projectLists.length, 0);
    assert.equal(e.writes.length, 0);
  });

  test(os + ": explicitly discarding the YouTube record restores ordinary video creation", async () => {
    const pending = { projectId: "stable-id", title: "練習試合",
      draft: { title: "練習試合", type: "試合", participants: "team" } };
    const e = screenEnvironment("ProjectListScreen", { os, youtube: {
      canUpload: async () => false,
      loadUploadRegistration: async () => pending,
    } });
    button(e.h, "新規追加").onPress(); e.render();
    await tick(); e.render();
    const panel = walk(e.h.tree, node => node.type === "YoutubeUploadPanel")[0].props;
    assert.equal(panel.allowed, false);
    assert.equal(button(e.h, "作成する").disabled, true);
    assert.equal(panel.onOperationStart("clear"), true);
    await button(e.h, "作成する").onPress();
    assert.equal(e.writes.length, 0);
    panel.onJobLoaded(null, "clear"); e.render();
    assert.equal(button(e.h, "作成する").disabled, true);
    const url = "https://example.test/practice.mp4";
    walk(e.h.tree, node => node.props?.placeholder === "https://youtu.be/...")[0].props.onChangeText(url);
    e.render();
    assert.equal(button(e.h, "作成する").disabled, false);
    await button(e.h, "作成する").onPress();
    assert.equal(e.projectLists.length, 1);
    assert.equal(e.writes.length, 1);
    assert.equal(e.writes[0].args[1].title, pending.title);
    assert.equal(e.writes[0].args[1].videoUrl, url);
    assert.notEqual(e.writes[0].args[1].id, pending.projectId);
  });
}
test("video list shows scoped counts, opens registration with selected sources, and handles cross-screen viewing", () => {
  const e = screenEnvironment("ProjectListScreen"), { h } = e;
  e.props.projects[0].videoUrl = "https://www.youtube.com/shorts/abcdefghijk?si=sample";
  e.render();
  assert.ok(walk(h.tree, node => node.type === "Text").some(node => textOf(node).includes("動画が1件")));
  button(h, "閲覧用プロジェクトに追加する").onPress(); e.render();
  const dialog = walk(h.tree, node => node.type === "ViewingModal")[0]; assert.equal(dialog.props.videos[0].id, "a");
  dialog.props.onCompleted({ id: "saved", title: "閲覧", videoIds: ["a"] }); e.render();
  assert.equal(walk(h.tree, node => node.type === "YoutubePlayer")[0]?.props.videoId, "abcdefghijk");
  const route = screenEnvironment("ProjectListScreen", { params: { viewingProjectId: "older", viewingTeamId: "team" } });
  assert.equal(route.props.route.params.viewingProjectId, undefined);
  assert.equal(route.historyRequests[0].id, "older");
  route.historyRequests[0].next({ id: "older", title: "過去の閲覧先", videoIds: ["a"] }); route.render();
  assert.equal(walk(route.h.tree, node => node.type === "YoutubePlayer")[0]?.props.videoId, "abcdefghijk");
  const wrong = screenEnvironment("ProjectListScreen", { params: { viewingProjectId: "foreign", viewingTeamId: "other" } });
  assert.equal(wrong.props.route.params.viewingProjectId, undefined); assert.equal(wrong.navigationCalls.length, 0);
  assert.equal(wrong.historyRequests.length, 0);
});
test("the detail player extracts the video ID from Shorts and uppercase YouTube hosts", () => {
  const e = screenEnvironment("ProjectDetailScreen");
  for (const url of ["https://www.youtube.com/shorts/abcdefghijk?si=sample", "https://YOUTU.BE/lmnopqrstuv"]) {
    e.props.projects[0].videoUrl = url;
    e.render();
    const player = walk(e.h.tree, node => node.type === "YoutubePlayer")[0];
    assert.equal(player?.props.videoId, url.includes("shorts") ? "abcdefghijk" : "lmnopqrstuv");
  }
});

for (const os of ["android", "ios"]) {
  test(`${os}: detail YouTube fits the measured viewport through rotation and tag list toggles`, () => {
    const e = screenEnvironment("ProjectDetailScreen", { os });
    const player = () => walk(e.h.tree, node => node.type === "YoutubePlayer")[0].props;
    const viewport = () => walk(e.h.tree, node => node.props.testID === "video-player-area")[0].props;
    const viewportStyle = () => Object.assign({}, ...viewport().style.filter(Boolean));
    const measure = (width, height) => {
      viewport().onLayout({ nativeEvent: { layout: { width, height } } });
      e.render();
    };

    assert.equal(player().height, 220);
    assert.equal(viewportStyle().height, 220);
    player().onChangeState("playing");
    e.render();
    const { key, ref } = player();
    e.setDimensions({ width: 844, height: 390 });

    for (const [width, height, expectedWidth, expectedHeight, toggle] of [
      [730, 294, 294 * 16 / 9, 294],
      [438, 294, 438, 438 * 9 / 16, "◀ タグリスト"],
      [730, 318, 318 * 16 / 9, 318, "▶ 隠す"],
    ]) {
      if (toggle) {
        button(e.h, toggle).onPress();
        e.render();
      }
      const style = viewportStyle();
      assert.equal(style.height, undefined, "landscape must use the available height");
      assert.equal(style.maxHeight, undefined, "landscape must not cap the viewport height");
      assert.equal(style.flex, 1, "the viewport must fill the video column");
      measure(width, height);
      const props = player();
      assert.equal(props.height, expectedHeight);
      assert.equal(props.width, expectedWidth);
      const position = Object.assign({}, ...props.viewContainerStyle);
      assert.equal(position.position, "absolute");
      assert.equal(position.left, (width - expectedWidth) / 2);
      assert.equal(position.top, (height - expectedHeight) / 2);
      for (const frame of [props.webViewStyle, props.webViewProps.containerStyle]) {
        assert.equal(frame.width, expectedWidth);
        assert.equal(frame.height, expectedHeight);
        assert.equal(frame.flex, 0);
      }
      assert.equal(props.webViewProps.automaticallyAdjustContentInsets, false);
      assert.equal(props.webViewProps.contentInsetAdjustmentBehavior, "never");
      assert.equal(props.webViewProps.scrollEnabled, false);
      assert.equal(props.key, key);
      assert.equal(props.ref, ref);
      assert.equal(props.play, true);
    }

    e.setDimensions({ width: 390, height: 844 });
    measure(390, 220);
    assert.equal(player().height, 220);
    assert.equal(viewportStyle().height, 220);
    assert.equal(player().width, undefined);
    assert.equal(player().webViewProps, undefined);
    assert.equal(player().key, key);
    assert.equal(player().ref, ref);
    assert.equal(player().play, true);
    e.h.unmount();
  });
}

test("detail direct video uses contain before and after rotation", () => {
  const e = screenEnvironment("ProjectDetailScreen");
  const url = "https://example.com/video.mp4";
  e.props.projects[0].videoUrl = url;
  e.render();
  const player = () => walk(e.h.tree, node => node.type === "Video")[0].props;
  assert.equal(player().resizeMode, "contain");
  const { key, ref } = player();

  e.setDimensions({ width: 844, height: 390 });
  button(e.h, "◀ タグリスト").onPress();
  e.render();
  assert.equal(player().source.uri, url);
  assert.equal(player().resizeMode, "contain");
  assert.equal(player().key, key);
  assert.equal(player().ref, ref);
  e.h.unmount();
});

test("tagging opens existing projects, chooses multiple destinations, and offers registration without auto-publishing", async () => {
  const unregistered = screenEnvironment("ProjectDetailScreen");
  await button(unregistered.h, "タグ付けした場面を見返す").onPress(); unregistered.render();
  assert.ok(walk(unregistered.h.tree, node => node.type === "ViewingModal").length);
  assert.equal(unregistered.writes.length, 0);
  const registered = screenEnvironment("ProjectDetailScreen", { registration: { status: "ready", byVideo: { a: [{ id: "old" }] } } });
  await button(registered.h, "タグ付けした場面を見返す").onPress();
  assert.deepEqual(plain(registered.navigationCalls[0]), ["ProjectList", { viewingProjectId: "old", viewingTeamId: "team" }]);
  const multiple = screenEnvironment("ProjectDetailScreen", { registration: { status: "ready", byVideo: { a: [{ id: "x" }, { id: "y" }] } } });
  await button(multiple.h, "タグ付けした場面を見返す").onPress(); multiple.render();
  assert.equal(walk(multiple.h.tree, node => node.type === "ViewingPicker")[0].props.projects.length, 2);
});
test("failed/unfinished checks and insufficient permissions never offer an unregistered-video write", () => {
  for (const name of ["ProjectListScreen", "ProjectDetailScreen"]) {
    for (const status of ["loading", "error"]) {
      const e = screenEnvironment(name, { registration: { status, byVideo: {}, retry: idle } });
      assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
      assert.equal(walk(e.h.tree, node => node.type === "TouchableOpacity" && /^(タグ付けした場面を見返す|閲覧用プロジェクトに追加する)$/.test(textOf(node))).length, 0);
    }
    const member = screenEnvironment(name, { role: "member" });
    assert.equal(walk(member.h.tree, node => node.type === "TouchableOpacity" && /^(タグ付けした場面を見返す|閲覧用プロジェクトに追加する)$/.test(textOf(node))).length, 0);
  }
});
for (const os of ["android", "ios"]) {
  test(`${os}: graduation hides editing immediately despite stale route permissions and dirty clip settings`, async () => {
    const e = screenEnvironment("ProjectDetailScreen", { os, role: "member", params: { canEditTags: true },
      registration: { status: "ready", byVideo: { a: [{ id: "old" }] } } });
    Object.assign(e.props.userProfiles.self, { canEditTags: true, canUploadVideos: true }); e.render();
    const hasTagPalette = () => walk(e.h.tree, node => node.type === "Text" && textOf(node).startsWith("タグリスト:")).length;
    assert.equal(hasTagPalette(), 1);
    walk(e.h.tree, node => node.type === "TextInput" && node.props.value === "5")[0].props.onChangeText("8"); e.render();
    e.props.userProfiles.self.role = "alumni"; e.render();
    assert.equal(e.props.route.params.userRole, "member");
    assert.equal(e.props.route.params.canEditTags, true);
    assert.equal(hasTagPalette(), 0);
    assert.equal(walk(e.h.tree, node => node.type === "TouchableOpacity" && /一括公開|で記録する/.test(textOf(node))).length, 0);
    await button(e.h, "タグ付けした場面を見返す").onPress(); e.render();
    assert.equal(e.writes.length, 0);
    assert.deepEqual(plain(e.navigationCalls[0]), ["ProjectList", { viewingProjectId: "old", viewingTeamId: "team" }]);
    e.h.unmount();
  });
}

test("failed tag publication keeps private tags and exposes a retry instead of claiming success", async () => {
  const e = screenEnvironment("ProjectDetailScreen");
  button(e.h, "📢 自分のみのタグ(1件)を一括公開").onPress();
  const publish = e.alerts[0][2].find(item => item.text === "公開する").onPress();
  e.render(); assert.equal(e.writes.length, 1);
  e.writes[0].reject(new Error("offline")); await publish; e.render();
  assert.ok(button(e.h, "📢 自分のみのタグ(1件)を一括公開"));
  assert.equal(e.alerts.at(-1)[0], "公開エラー");
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
});

test("bulk publication preserves another device's edits and publishes only the confirmed tags", async () => {
  const e = screenEnvironment("ProjectDetailScreen", { readLatestTags: () => latest });
  const original = e.props.projects[0].tags[0];
  const latest = [{ ...original, label: "速攻" }, { ...original, id: "added-later", label: "守備" }];
  button(e.h, "📢 自分のみのタグ(1件)を一括公開").onPress();
  const saving = e.alerts.at(-1)[2].find((item) => item.text === "公開する").onPress();
  assert.deepEqual(plain(e.writes[0].args[2].tags), [
    { ...latest[0], status: "shared" }, latest[1],
  ]);
  e.writes[0].resolve();
  await saving;
});

test("repeat additions do not write; source deletions and removed tags prevent new creation", async () => {
  const e = serviceEnvironment(); e.records.set("highlightProjects/h", { title: "a", videoIds: ["a"] });
  await e.service.addVideosToViewingProject("team", "h", ["a"], viewer);
  assert.equal(e.writes.length, 0);
  for (const tags of [[], [{ status: "private", uid: "other" }]]) {
    e.records.set("projects/a", video("a", { tags }));
    await assert.rejects(e.service.createVideoViewingProject("team", "a", ["a"], viewer), /動画/);
  }
  e.records.delete("projects/a");
  await assert.rejects(e.service.createVideoViewingProject("team", "a", ["a"], viewer), /動画/);
  assert.equal(e.writes.length, 0);
});

test("closing a dialog during a save cannot navigate from its late completion", async () => {
  const e = modalEnvironment("android");
  const pending = button(e.h, "追加して閲覧を開く").onPress();
  e.h.unmount(); e.requests[0].resolve({ id: "late" }); await pending;
  assert.equal(e.completed.length, 0);
});

test("tagging saves dirty clip durations before leaving and stays put after a failed duration save", async () => {
  const e = screenEnvironment("ProjectDetailScreen");
  const duration = walk(e.h.tree, node => node.type === "TextInput" && node.props.value === "5")[0];
  duration.props.onChangeText("8"); e.render();
  const attempt = button(e.h, "タグ付けした場面を見返す").onPress();
  assert.equal(e.writes[0].args[2].clipPreSeconds, 8);
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  e.writes[0].reject(new Error("offline")); await attempt; e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  const retry = button(e.h, "タグ付けした場面を見返す").onPress(); e.writes[1].resolve(); await retry; e.render();
  assert.ok(walk(e.h.tree, node => node.type === "ViewingModal").length);
});

test("viewing preserves UID ownership after a name change and hides another user's private scene", () => {
  const e = screenEnvironment("ProjectListScreen");
  e.props.projects = [video("a", { tags: [
    { id: "mine", videoTime: 10, label: "自分の場面", status: "private", uid: "self", user: "旧氏名" },
    { id: "other", videoTime: 20, label: "他人の場面", status: "private", uid: "other", user: "監督(監督)" },
  ] })]; e.render();
  button(e.h, "閲覧用プロジェクトに追加する").onPress(); e.render();
  walk(e.h.tree, node => node.type === "ViewingModal")[0].props.onCompleted({ id: "h", title: "閲覧", videoIds: ["a"] }); e.render();
  const strings = walk(e.h.tree, node => node.type === "Text").map(textOf);
  assert.ok(strings.some(value => value.includes("自分の場面")));
  assert.equal(strings.some(value => value.includes("他人の場面")), false);
});

test("leaving the tagging screen during duration save prevents late dialogs or navigation", async () => {
  const e = screenEnvironment("ProjectDetailScreen");
  walk(e.h.tree, node => node.type === "TextInput" && node.props.value === "5")[0].props.onChangeText("8"); e.render();
  const attempt = button(e.h, "タグ付けした場面を見返す").onPress();
  e.setFocused(false); e.writes[0].resolve(); await attempt; e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  assert.equal(e.navigationCalls.length, 0);
});

async function publishSuccessfully(e) {
  const start = e.writes.length;
  button(e.h, "📢 自分のみのタグ(1件)を一括公開").onPress();
  const saving = e.alerts.at(-1)[2].find(item => item.text === "公開する").onPress();
  e.writes[start].resolve(); await saving; await new Promise(resolve => setImmediate(resolve)); e.render();
}

test("review regression: unloaded/error status clears video suppression for ads and reviews", () => {
  const gate = require("./reviewPresentationGate").createPresentationGate(); gate.setBlocked("app-update", false);
  const e = screenEnvironment("ProjectDetailScreen", { onAdBlock: gate.setBlocked });
  e.props.projects = [{ ...e.props.projects[0], videoUrl: "https://example.test/synthetic.mp4" }]; e.render();
  const player = walk(e.h.tree, n => n.type === "Video")[0]; assert.ok(player);
  player.props.onPlaybackStatusUpdate({ isLoaded: true, isPlaying: true, positionMillis: 1000 }); e.render();
  assert.equal(gate.isBlocked(), true);
  player.props.onPlaybackStatusUpdate({ isLoaded: false, error: "synthetic-error" }); e.render();
  assert.equal(gate.isBlocked(), false); assert.equal(gate.canReview(), true);
});

for (const os of ["android", "ios"]) for (const ending of ["unload", "error", "switch", "blur"]) {
  test(`${os}: video ${ending} releases its presentation blocker and old media cannot block the new source`, () => {
    const gate = require("./reviewPresentationGate").createPresentationGate(); gate.setBlocked("app-update", false);
    const e = screenEnvironment("ProjectDetailScreen", { os, onAdBlock: gate.setBlocked });
    e.props.projects = [{ ...e.props.projects[0], videoUrl: "https://example.test/first.mp4" }]; e.render();
    const player = walk(e.h.tree, n => n.type === "Video")[0];
    player.props.onPlaybackStatusUpdate({ isLoaded: true, isPlaying: true, positionMillis: 1000 }); e.render();
    assert.equal(gate.isBlocked(), true);
    if (ending === "unload") player.props.onPlaybackStatusUpdate({ isLoaded: false });
    if (ending === "error") player.props.onError();
    if (ending === "blur") e.setFocused(false);
    if (ending === "switch") {
      e.props.projects = [{ ...e.props.projects[0], videoUrl: "https://example.test/next.mp4" }]; e.render();
      player.props.onPlaybackStatusUpdate({ isLoaded: true, isPlaying: true, positionMillis: 2000 });
    }
    e.render(); assert.equal(gate.isBlocked(), false); assert.equal(gate.canReview(), true);
  });
}

test("publication guidance waits for advertising to close and an old account cannot inherit its result", async () => {
  const ad = deferred(); let checks = 0;
  const e = screenEnvironment("ProjectDetailScreen", { adResult: () => ad.promise,
    registration: { status: "ready", byVideo: { a: [] }, retry() { checks++; } } });
  await publishSuccessfully(e);
  assert.equal(e.adAttempts.length, 1); assert.equal(e.adAttempts[0](), true);
  assert.equal(checks, 0); assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  e.props.currentUserUid = "other"; e.render(); assert.equal(e.adAttempts[0](), false);
  ad.resolve(true); await new Promise(resolve => setImmediate(resolve)); e.render();
  assert.equal(checks, 0); assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
});

test("publication waits for server membership confirmation; dismissing retains the existing inline route", async () => {
  let checks = 0;
  const registration = { status: "ready", byVideo: { a: [] }, retry() { checks++; registration.status = "loading"; } };
  const e = screenEnvironment("ProjectDetailScreen", { registration });
  await publishSuccessfully(e);
  assert.equal(checks, 1); assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  registration.status = "ready"; e.render();
  const popup = walk(e.h.tree, node => node.type === "ViewingModal")[0];
  assert.equal(popup.props.initialPrompt, true);
  e.render(); assert.equal(checks, 1);
  popup.props.onClose(); e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  assert.ok(button(e.h, "タグ付けした場面を見返す"));
  await button(e.h, "タグ付けした場面を見返す").onPress(); e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal")[0].props.initialPrompt, false);
  assert.equal(e.writes.length, 1);
});

test("a registered video, a failed lookup, and a member without upload permission do not receive the popup", async () => {
  for (const situation of ["registered", "lookup-failed", "no-permission"]) {
    let checks = 0;
    const registration = { status: "ready", byVideo: { a: situation === "registered" ? [{ id: "existing" }] : [] },
      retry() { checks++; if (situation === "lookup-failed") registration.status = "error"; } };
    const e = screenEnvironment("ProjectDetailScreen", { registration,
      role: situation === "no-permission" ? "member" : "owner", params: { canEditTags: true } });
    await publishSuccessfully(e);
    assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
    assert.equal(checks, situation === "no-permission" ? 0 : 1);
    registration.status = "ready"; e.render();
    assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  }
});

test("leaving during post-publication checking cancels the popup even when the result arrives later", async () => {
  const registration = { status: "ready", byVideo: { a: [] }, retry() { registration.status = "loading"; } };
  const e = screenEnvironment("ProjectDetailScreen", { registration }); await publishSuccessfully(e);
  e.setFocused(false); registration.status = "ready"; e.setFocused(true); e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  assert.equal(e.navigationCalls.length, 0);
});

test("a pending invitation belongs to the published video and cannot transfer to another video", async () => {
  const registration = { status: "ready", byVideo: { a: [] }, retry() { registration.status = "loading"; } };
  const e = screenEnvironment("ProjectDetailScreen", { registration }); await publishSuccessfully(e);
  e.props.route.params.project = video("b"); e.props.projects = [video("b")]; e.render();
  registration.status = "ready"; registration.byVideo = { b: [] }; e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
});

test("turning the trial flag off restores inline-only guidance without the additional lookup", async () => {
  let checks = 0;
  const e = screenEnvironment("ProjectDetailScreen", { popupEnabled: false,
    registration: { status: "ready", byVideo: { a: [] }, retry() { checks++; } } });
  await publishSuccessfully(e);
  assert.equal(checks, 0);
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
  assert.ok(button(e.h, "タグ付けした場面を見返す"));
});

test("recording a tag does not interrupt tagging with a popup", async () => {
  const e = screenEnvironment("ProjectDetailScreen");
  button(e.h, "得点").onPress(); e.render();
  const saving = button(e.h, "「得点」で記録する").onPress();
  e.writes[0].resolve(); await saving; e.render();
  assert.equal(walk(e.h.tree, node => node.type === "ViewingModal").length, 0);
});

for (const os of ["android", "ios"]) {
  test(`${os}: the optional popup advances to the existing form without saving or fetching destinations`, async () => {
    const d = deferred(); let starts = 0, closes = 0;
    const e = modalEnvironment(os, { initialPrompt: true, onBeforeRegister: () => { starts++; return d.promise; }, onClose: () => closes++ });
    assert.equal(walk(e.h.tree, node => node.type === "TextInput").length, 0);
    assert.equal(e.requests.length, 0); assert.equal(e.listCalls.length, 0);
    const proceed = button(e.h, "閲覧に追加する").onPress;
    const pending = proceed(); proceed(); e.h.render();
    assert.equal(starts, 1); assert.equal(button(e.h, "あとで").disabled, true);
    d.resolve(true); await pending; e.h.render();
    assert.equal(walk(e.h.tree, node => node.type === "TextInput")[0].props.value, "a");
    assert.ok(button(e.h, "追加して閲覧を開く"));
    assert.equal(e.requests.length, 0); assert.equal(e.listCalls.length, 0);
    const dismissed = modalEnvironment(os, { initialPrompt: true, onClose: () => closes++ });
    button(dismissed.h, "あとで").onPress(); assert.equal(closes, 1);
    assert.equal(dismissed.requests.length, 0);
  });
}

test("failed preparation keeps the popup available; a late preparation cannot reopen an unmounted dialog", async () => {
  const e = modalEnvironment("ios", { initialPrompt: true, onBeforeRegister: async () => false });
  await button(e.h, "閲覧に追加する").onPress(); e.h.render();
  assert.ok(button(e.h, "閲覧に追加する")); assert.equal(walk(e.h.tree, node => node.type === "TextInput").length, 0);
  const d = deferred(); e.props.onBeforeRegister = () => d.promise; e.h.render();
  const pending = button(e.h, "閲覧に追加する").onPress(); e.h.unmount(); d.resolve(true); await pending;
  assert.equal(e.requests.length, 0); assert.equal(e.completed.length, 0);
});

test("viewing management allows either individual permission without changing creation or registration rights", () => {
  const expected = { owner: [true, true, true, true], admin: [true, true, true, true],
    staff: [true, true, true, true], member: [false, true, true, true],
    guardian: [false, true, true, true], captain: [true, true, true, true], alumni: [false, false, false, false], unknown: [false, false, false, false] };
  const combinations = [[false, false], [true, false], [false, true], [true, true]];
  for (const [userRole, allowed] of Object.entries(expected)) {
    combinations.forEach(([canUploadVideos, canEditTags], index) => {
      const profile = { userRole, canUploadVideos, canEditTags };
      assert.equal(guidance.canManageViewingProject(profile), allowed[index], JSON.stringify(profile));
      const registration = guidance.viewingPermissions(userRole, canUploadVideos);
      assert.equal(registration.canAdd, ["owner", "admin", "staff"].includes(userRole));
      assert.equal(registration.canCreate, ["owner", "admin", "staff", "captain"].includes(userRole) ||
        (["member", "guardian"].includes(userRole) && canUploadVideos));
    });
  }
});

function viewingEditorEnvironment(os, role, flags) {
  const e = screenEnvironment("ProjectListScreen", { os, role });
  Object.assign(e.props.userProfiles.self, flags);
  e.project = { id: "viewing", title: "共有の閲覧プロジェクト", videoIds: ["a"], status: "active", createdBy: "other" };
  e.props.highlightProjects = [e.project];
  e.props.projects.push(video("b"));
  e.render();
  const sourceList = walk(e.h.tree, node => node.type === "FlatList")[0];
  const sourceRow = sourceList.props.data.find(row => row.kind === "project");
  e.sourceCard = sourceList.props.renderItem({ item: sourceRow });
  button(e.h, "動画閲覧").onPress(); e.render();
  e.card = () => walk(e.h.tree, node => node.type === "FlatList")[0].props.renderItem({ item: e.project });
  e.open = () => { button({ tree: e.card() }, "⚙️").onPress(); e.render(); };
  return e;
}
const viewingEditModal = e => walk(e.h.tree, node => node.type === "Modal" && node.props.visible &&
  textOf(node).includes("プロジェクトの編集"))[0];
const viewingDeleteConfirmation = e => e.alerts.at(-1)[2].find(item => item.text === "削除する");

for (const os of ["android", "ios"]) {
  test(`${os}: a guardian cannot see coach videos but retains their existing playlist positions`, async () => {
    const e = viewingEditorEnvironment(os, "guardian", { canEditTags: true });
    e.props.projects = [video("hidden", { participants: "coach", title: "限定映像" }), ...e.props.projects];
    e.project = { ...e.project, videoIds: ["hidden", "a"] };
    e.props.highlightProjects = [e.project];
    e.render();
    assert.doesNotMatch(textOf(e.card()), /限定映像/);
    e.open();
    assert.doesNotMatch(textOf(viewingEditModal(e)), /限定映像/);
    button({ tree: viewingEditModal(e) }, "b動画リンクあり").onPress(); e.render();
    const save = button({ tree: viewingEditModal(e) }, "変更を保存").onPress();
    assert.deepEqual(plain(e.writes[0].args[2].videoIds), ["hidden", "a", "b"]);
    e.writes[0].resolve(); await save; e.render();
    e.h.unmount();
  });

  test(`${os}: either permission enables viewing edits, but videos without a creator require tag editing for members and guardians`, () => {
    for (const role of ["member", "guardian"]) {
      for (const [canUploadVideos, canEditTags] of [[false, false], [true, false], [false, true], [true, true]]) {
        const e = viewingEditorEnvironment(os, role, { canUploadVideos, canEditTags });
        const gears = walk(e.card(), node => node.type === "TouchableOpacity" && textOf(node) === "⚙️");
        assert.equal(gears.length, canUploadVideos || canEditTags ? 1 : 0, `${role}: ${canUploadVideos}/${canEditTags}`);
        assert.equal(walk(e.sourceCard, node => node.type === "TouchableOpacity" && textOf(node) === "⚙️").length, canEditTags ? 1 : 0);
        if (gears.length) {
          gears[0].props.onPress(); e.render();
          assert.ok(viewingEditModal(e));
          assert.ok(button({ tree: viewingEditModal(e) }, "🗑️ このプロジェクトを削除する"));
        }
        e.h.unmount();
      }
    }
    for (const [role, allowed] of [["owner", true], ["admin", true], ["staff", true], ["captain", true], ["unknown", false]]) {
      const e = viewingEditorEnvironment(os, role, { canUploadVideos: false, canEditTags: false });
      assert.equal(walk(e.card(), node => node.type === "TouchableOpacity" && textOf(node) === "⚙️").length, allowed ? 1 : 0);
      e.h.unmount();
    }
  });

  for (const [role, flags] of [["member", { canUploadVideos: true }], ["guardian", { canEditTags: true }], ["captain", {}]]) {
    test(`${os}: ${role} can edit and delete another creator's viewing project, retaining failed drafts and source data`, async () => {
      const e = viewingEditorEnvironment(os, role, flags), sourceBefore = plain(e.props.projects);
      e.open();
      walk(viewingEditModal(e), node => node.type === "TextInput")[0].props.onChangeText("更新した閲覧プロジェクト");
      const addVideo = walk(viewingEditModal(e), node => node.type === "TouchableOpacity" && textOf(node) === "b動画リンクあり")[0];
      assert.ok(addVideo); addVideo.props.onPress(); e.render();
      const failed = button({ tree: viewingEditModal(e) }, "変更を保存").onPress(); e.render();
      assert.equal(e.writes[0].kind, "viewing-update");
      assert.deepEqual(plain(e.writes[0].args), ["team", "viewing", { title: "更新した閲覧プロジェクト", videoIds: ["a", "b"] }]);
      assert.equal(button({ tree: viewingEditModal(e) }, "保存中...").disabled, true);
      e.writes[0].reject(new Error("offline")); await failed; e.render();
      assert.equal(walk(viewingEditModal(e), node => node.type === "TextInput")[0].props.value, "更新した閲覧プロジェクト");
      const saved = button({ tree: viewingEditModal(e) }, "変更を保存").onPress();
      e.writes[1].resolve(); await saved; e.render(); assert.equal(viewingEditModal(e), undefined);

      e.open(); button({ tree: viewingEditModal(e) }, "🗑️ このプロジェクトを削除する").onPress();
      assert.equal(e.writes.length, 2, "confirmation must precede the deletion");
      assert.equal(e.alerts.at(-1)[2].find(item => item.text === "キャンセル").style, "cancel");
      const failedDelete = viewingDeleteConfirmation(e).onPress();
      assert.deepEqual(plain(e.writes[2].args), ["team", "viewing"]);
      assert.equal(e.writes[2].kind, "viewing-delete");
      e.writes[2].reject(new Error("offline")); await failedDelete; e.render(); assert.ok(viewingEditModal(e));
      button({ tree: viewingEditModal(e) }, "🗑️ このプロジェクトを削除する").onPress();
      const deleted = viewingDeleteConfirmation(e).onPress(); e.writes[3].resolve(); await deleted; e.render();
      assert.equal(viewingEditModal(e), undefined);
      assert.deepEqual(plain(e.props.projects), sourceBefore);
      assert.equal(e.writes.every(write => write.kind?.startsWith("viewing-")), true);
      e.h.unmount();
    });
  }

  test(`${os}: revoked permissions block a stale edit entry and saving an already open editor`, async () => {
    const e = viewingEditorEnvironment(os, "member", { canUploadVideos: true });
    const staleEntry = button({ tree: e.card() }, "⚙️").onPress;
    e.props.userProfiles.self.canUploadVideos = false; e.render(); staleEntry(); e.render();
    assert.equal(viewingEditModal(e), undefined);
    e.props.userProfiles.self.canEditTags = true; e.render(); e.open();
    const staleSave = button({ tree: viewingEditModal(e) }, "変更を保存").onPress;
    e.props.userProfiles.self.canEditTags = false; e.render(); await staleSave();
    assert.equal(e.writes.length, 0); assert.equal(e.alerts.at(-1)[0], "編集できません");
    e.h.unmount();
  });

  test(`${os}: delete confirmation rechecks permissions, team and screen lifetime before writing`, async () => {
    for (const invalidate of [
      e => { e.props.userProfiles.self.canEditTags = false; e.render(); },
      e => e.setTeam("other-team"), e => e.setFocused(false), e => e.h.unmount(),
    ]) {
      const e = viewingEditorEnvironment(os, "guardian", { canEditTags: true });
      e.open(); button({ tree: viewingEditModal(e) }, "🗑️ このプロジェクトを削除する").onPress();
      const confirm = viewingDeleteConfirmation(e).onPress;
      invalidate(e); await confirm();
      assert.equal(e.writes.length, 0); assert.equal(e.alerts.at(-1)[0], "編集できません");
      e.h.unmount();
    }
  });
}
