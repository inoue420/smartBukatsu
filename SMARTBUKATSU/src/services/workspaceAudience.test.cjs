const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { transformSync } = require("@babel/core"), { parse } = require("@babel/parser");
const root = path.join(__dirname, "../.."), idle = () => {};
const audience = require("../../functions/workspaceAudience");

// Render the actual screens and invoke their handlers. Firebase/native modules
// are replaced; this suite never starts an app or connects to a service.
function screenHarness(screen, options = {}) {
  const slots = [], writes = [], alerts = [], migrations = [], audienceSyncs = [];
  let cursor = 0, effects = [], dirty = true, tree, Component;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    Fragment: "Fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[i].value, (change) => { const next = typeof change === "function" ? change(slots[i].value) : change;
        if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(value) { const i = cursor++; return slots[i] ||= { current: value }; },
    useMemo(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { value: fn(), deps }; return slots[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) {
      slots[i] = { deps }; if (screen === "WorkspaceHomeScreen") effects.push(fn); } },
  };
  const profiles = {
    Coach: { uid: "coach", name: "Coach", role: "staff" },
    Member: { uid: "member", name: "Member", role: "member", grade: "1年生", position: "GK" },
    Captain: { uid: "captain", name: "Captain", role: "captain", grade: "2年生" },
    ...options.profiles,
  };
  const uid = options.uid || "coach";
  const props = { currentUser: Object.values(profiles).find((p) => p.uid === uid).name, currentUserUid: uid,
    isAdmin: false, activeTeamId: "team", grades: options.grades || ["1年生", "2年生"], positions: ["GK", "CB"], userProfiles: profiles,
    clubMembers: Object.keys(profiles), posts: [], notices: [], setPosts: idle, setNotices: idle,
    setUserProfiles: idle, alertThresholds: {}, setAlertThresholds: idle, navigation: { navigate: idle, goBack: idle }, optimize: options.optimize ?? true };
  const file = path.join(root, "src/screens", screen + ".js"), source = fs.readFileSync(file, "utf8"), modules = {};
  for (const declaration of parse(source, { sourceType: "module", plugins: ["jsx"] }).program.body.filter((node) => node.type === "ImportDeclaration")) {
    modules[declaration.source.value] = { __esModule: true, default: declaration.source.value };
    for (const specifier of declaration.specifiers) if (specifier.imported) modules[declaration.source.value][specifier.imported.name] = idle;
  }
  const native = new Proxy({ StyleSheet: { create: (value) => value }, Platform: { OS: options.os || "android" },
    Alert: { alert: (...args) => alerts.push(args) }, Keyboard: { dismiss: idle } }, { get: (target, key) => target[key] || key });
  Object.assign(modules, {
    react: { __esModule: true, default: react, ...react }, "react-native": native,
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" }, "@react-navigation/native": { useFocusEffect: idle },
    "../AuthContext": { useAuth: () => ({ activeTeamId: "team", user: { uid }, teamIds: [] }) },
    "../NotificationContext": { useNotifications: () => ({ unreadTotal: 0 }) },
    "../firebase": { db: "demo", auth: { currentUser: { uid } } },
    "firebase/firestore": { doc: (...args) => args, updateDoc: async (ref, data) => { writes.push({ ref, data }); } },
    "../ads/AdManager": { useAds: () => ({ diagnostics: {} }) },
    "../ads/adDiagnostics": { formatAdDiagnostics: () => "" },
    "../ads/adSettings": { DEFAULT_INTERSTITIAL_SETTINGS: {}, normalizeInterstitialSettings: (value) => value },
    "../constants/sportsCategories": { CUSTOM_SPORT_OPTIONS: [], SPORT_CATEGORIES: [], getCategoryLabel: () => "", getSportsForCategory: () => [] },
    "../hooks/useWorkspaceReactions": { useWorkspaceReactions: () => ({ ownReactions: {} }) },
    "expo-image-picker": { launchImageLibraryAsync: async () => ({ assets: [{ uri: "local" }] }) },
    "../services/workspacePostAttachmentService": {
      newImagePostId: () => options.nextId(), submitWorkspaceImages: options.submitImages,
    },
    "../utils/contentModeration": { inspectUserContent: () => ({ blocked: false, warnings: [] }) },
    "../utils/workspaceReactions": require("../utils/workspaceReactions"),
    "../../functions/workspaceAudience": audience,
    "../utils/workspaceChannel": require('../utils/workspaceChannel'),
    "../services/workspaceChannelService": { saveWorkspaceChannel: async (team, next, before, fallback) => {
      if (options.saveChannel) return options.saveChannel(team, next, before, fallback);
      const current = options.channels?.length ? options.channels : fallback;
      const channels = before ? current.map(channel => channel.id === next.id ? next : channel) : [...current, next];
      options.channels = channels;writes.push({ ref: ['demo','teams',team], data: { channels } });return channels;
    } },
    "../services/firestoreSubscription": { firestoreDiagnosticsEnabled: () => false,
      measuredOnSnapshot: (_name, _ref, next) => { next({ exists: () => true, data: () => ({ channels: options.channels || [] }) }); return idle; } },
  });
  Object.assign(modules["../services/firestoreService"], {
    validateUserContent: async () => ({ warnings: [] }),
    markWorkspacePostRead: async (...args) => writes.push(args),
    getWorkspacePostsForAudienceSync: async () => options.syncPosts || [],
    updateWorkspacePostAudiences: async (team, updates) => { audienceSyncs.push({ team, updates }); },
    ensureGeneralChannelMemberAudience: async (team) => { migrations.push(team); return false; },
    updateMemberRoleConfig: async (team, memberUid, data) => {
      if (options.failSave) throw new Error("Synthetic save failure"); writes.push({ team, uid: memberUid, data });
    }, updateMemberProfile: async (...args) => writes.push({ profile: args }),
  });
  const module = { exports: {} }, code = transformSync(source, { cwd: root, configFile: false, babelrc: false,
    plugins: ["@babel/plugin-transform-react-jsx", "@babel/plugin-transform-modules-commonjs"] }).code;
  vm.runInNewContext(code, { module, exports: module.exports, require: (name) => { assert.ok(name in modules, name); return modules[name]; },
    global: {}, console, setInterval: () => 1, clearInterval: idle, setTimeout: () => 1, clearTimeout: idle });
  Component = module.exports.default;
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== "object") return node;
    if (node.type === "Modal" && !node.props.visible) return null;
    if (typeof node.type === "function") return expand(node.type({ ...node.props, children: node.children }));
    return { ...node, children: node.children.map(expand) };
  };
  const render = () => { let passes = 0; do { assert.ok(++passes < 30); dirty = false; cursor = 0; effects = [];
    tree = expand(Component(props)); effects.forEach((fn) => fn()); } while (dirty); return tree; };
  const collect = (predicate, node) => {
    if (!node || typeof node !== "object") return [];
    return [...(predicate(node) ? [node] : []), ...(Array.isArray(node) ? node : node.children || []).flatMap((child) => collect(predicate, child))];
  };
  const all = (predicate) => collect(predicate, tree);
  const textOf = (node) => Array.isArray(node) ? node.map(textOf).join("") : node && typeof node === "object"
    ? (node.children || []).map(textOf).join("") : typeof node === "string" || typeof node === "number" ? String(node) : "";
  const text = (node = tree) => textOf(node);
  const button = (label) => { const result = all((node) => node.type === "TouchableOpacity" && text(node).startsWith(label))[0]; assert.ok(result, `Missing button: ${label}`); return result; };
  render();
  return { writes, alerts, migrations, audienceSyncs, props, render, all, text, button,
    async press(label) { const result = button(label); assert.ok(!result.props.disabled, `Disabled: ${label}`); await result.props.onPress(); render(); },
    change(placeholder, value) { const input = all((node) => node.type === "TextInput" && node.props.placeholder === placeholder)[0]; assert.ok(input); input.props.onChangeText(value); render(); } };
}

test("member profile shows assigned grade without a grade selector and preserves the position argument", async () => {
  const h = screenHarness("SettingsScreen", { uid: "member" });
  await h.press("👤 プロフィール設定");
  assert.match(h.text(), /学年・グループ：1年生（変更は管理者へ依頼してください）/);
  assert.equal(h.all((node) => node.type === "TouchableOpacity" && ["1年生", "2年生"].includes(h.text(node))).length, 0);
  await h.press("プロフィールを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes)), [{ profile: ["team", "member", "Member", "GK"] }]);
});

test("staff assign and clear grades from member management for members and captains", async () => {
  const h = screenHarness("SettingsScreen");
  await h.press("👥 部員リスト・権限・担当管理");
  const gradeButton = h.all((node) => node.props?.accessibilityLabel === "Memberの学年・グループを設定")[0];
  gradeButton.props.onPress(); h.render();
  await h.press("2年生"); await h.press("学年・グループを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0])), { team: "team", uid: "member", data: { grade: "1年生", grades: ["1年生", "2年生"] } });
  h.all((node) => node.props?.accessibilityLabel === "Captainの学年・グループを設定")[0].props.onPress(); h.render();
  await h.press("学年・グループを未設定にする"); await h.press("学年・グループを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[1])), { team: "team", uid: "captain", data: { grade: "", grades: [] } });
});

test("failed grade saves keep the modal open for retry", async () => {
  const h = screenHarness("SettingsScreen", { failSave: true });
  await h.press("👥 部員リスト・権限・担当管理");
  h.all((node) => node.props?.accessibilityLabel === "Memberの学年・グループを設定")[0].props.onPress(); h.render();
  await h.press("2年生"); await h.press("学年・グループを保存");
  assert.equal(h.writes.length, 0); assert.ok(h.button("学年・グループを保存"));
  assert.equal(h.button("1年生").props.accessibilityState.checked, true);
  assert.equal(h.button("2年生").props.accessibilityState.checked, true);
  assert.equal(h.alerts.at(-1)[0], "保存できませんでした");
});

for (const os of ["android", "ios"]) test(`${os}: staff retain, toggle and reopen multiple memberships`, async () => {
  const h = screenHarness("SettingsScreen", { os, grades: ["1年生", "2年生", "Aチーム"] });
  await h.press("👥 部員リスト・権限・担当管理");
  const open = () => { h.all((node) => node.props?.accessibilityLabel === "Memberの学年・グループを設定")[0].props.onPress(); h.render(); };
  open(); assert.equal(h.button("1年生").props.accessibilityState.checked, true);
  await h.press("Aチーム"); await h.press("2年生"); await h.press("2年生");
  await h.press("学年・グループを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0].data)), { grade: "1年生", grades: ["1年生", "Aチーム"] });
  h.props.userProfiles = { ...h.props.userProfiles, Member: { ...h.props.userProfiles.Member, ...h.writes[0].data } }; h.render();
  open(); assert.equal(h.button("Aチーム").props.accessibilityState.checked, true);
  await h.press("1年生"); await h.press("キャンセル");
  assert.equal(h.writes.length, 1); open();
  assert.equal(h.button("1年生").props.accessibilityState.checked, true);
  assert.equal(h.button("Aチーム").props.accessibilityState.checked, true);
});

test("member profile displays every assigned group and saving a position does not write memberships", async () => {
  const h = screenHarness("SettingsScreen", { uid: "member", profiles: {
    Member: { uid: "member", name: "Member", role: "member", grade: "1年生", grades: ["1年生", "Aチーム"], position: "GK" },
  } });
  await h.press("👤 プロフィール設定");
  assert.match(h.text(), /学年・グループ：1年生 \/ Aチーム（変更は管理者へ依頼してください）/);
  await h.press("プロフィールを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes)), [{ profile: ["team", "member", "Member", "GK"] }]);
});

test("deleted memberships are visible and removable without silently dropping them on save", async () => {
  const h = screenHarness("SettingsScreen", { grades: [], profiles: {
    Member: { uid: "member", name: "Member", role: "member", grades: ["旧グループ"] },
  } });
  await h.press("👥 部員リスト・権限・担当管理");
  h.all((node) => node.props?.accessibilityLabel === "Memberの学年・グループを設定")[0].props.onPress(); h.render();
  assert.match(h.text(), /旧グループ（削除済み）/);
  await h.press("学年・グループを保存"); assert.equal(h.writes.length, 0);
  await h.press("旧グループ（削除済み）"); await h.press("学年・グループを保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0].data)), { grade: "", grades: [] });
});

test("roster filters by a secondary membership and its editor preserves position selection", async () => {
  const h = screenHarness("RosterScreen", { grades: ["1年生", "2年生", "Aチーム"], profiles: {
    Member: { uid: "member", name: "Member", role: "member", grade: "1年生", grades: ["1年生", "Aチーム"], position: "GK" },
  } });
  await h.press("Aチーム");
  assert.match(h.text(), /選手名簿 \(1名\)/);
  assert.match(h.text(), /👤 Member/); assert.doesNotMatch(h.text(), /👤 Captain/);
  await h.press("👤 Member"); assert.match(h.text(), /1年生 \/ Aチーム/);
  const gradeOption = (label) => h.all((node) => node.props?.accessibilityRole === "checkbox" && h.text(node).startsWith(label))[0];
  gradeOption("2年生").props.onPress(); h.render();
  gradeOption("Aチーム").props.onPress(); h.render();
  h.all((node) => node.props?.accessibilityRole === "radio" && h.text(node) === "CB")[0].props.onPress(); h.render();
  await h.press("基本情報を保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0].data)), { grade: "1年生", grades: ["1年生", "2年生"], position: "CB" });
  await h.press("未設定"); await h.press("基本情報を保存");
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[1].data)), { grade: "", grades: [], position: "CB" });
});

test("roster members can view multiple memberships but cannot edit them", async () => {
  const h = screenHarness("RosterScreen", { uid: "member" });
  await h.press("👤 Member");
  assert.equal(h.all((node) => node.props?.accessibilityRole === "checkbox").length, 0);
  assert.equal(h.all((node) => node.type === "TouchableOpacity" && h.text(node).startsWith("基本情報を保存")).length, 0);
});

for (const os of ["android", "ios"]) test(os + ": photo failure retains draft, retry reuses ID and clears only after success", async () => {
  const calls = [];
  let next = 0;
  const h = screenHarness("WorkspaceHomeScreen", {
    os, nextId: () => String(++next),
    submitImages: async (data, assets) => {
      calls.push({ data, assets });
      if (calls.length === 1) throw new Error("offline");
    },
  });
  const attach = h.all(node => node.props?.accessibilityLabel === "写真を添付")[0];
  assert.equal(attach.props.accessibilityRole, "button");
  await attach.props.onPress();
  h.render();
  assert.equal(h.button("投稿").props.disabled, true);
  h.change("# 全体連絡 に新しく投稿する...", "message");
  await h.press("投稿");
  assert.match(h.text(), /画像 1\/3/);
  assert.equal(h.alerts.length, 1);
  await h.press("投稿");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].data.postId, calls[1].data.postId);
  assert.equal(calls[1].data.content, "message");
  assert.equal(calls[1].assets.length, 1);
  assert.doesNotMatch(h.text(), /画像 1\/3/);
  assert.equal(h.button("投稿").props.disabled, true);
});

function imageBoard(options = {}) {
  const channels = [{ id: "ch_1", name: "全体連絡" }, { id: "other", name: "別の連絡" }];
  const h = screenHarness("WorkspaceHomeScreen", { channels, nextId: () => "draft", ...options });
  h.props.posts = channels.map((channel, i) => ({
    channelId: channel.id, channel: channel.name, id: "post" + i, status: "sent",
    content: "content" + i, user: "Member", authorUid: "member", createdAt: Date.now(),
    readBy: [], readByUids: [], readTargetUids: ["coach"], visibleToUids: ["coach"],
    replies: [], reactions: {}, imageBatch: "images", attachments: [],
  }));
  h.props.navigation.setParams = params => { h.props.route.params = params; };
  h.render();
  h.menu = () => {
    h.all(node => node.props?.delayLongPress === 300)[0].props.onLongPress();
    h.render();
  };
  h.attach = async () => {
    await h.all(node => node.props?.accessibilityLabel === "写真を添付")[0].props.onPress();
    h.render();
  };
  return h;
}

test("notification navigation asks before dropping photos and clears the original quote only on approval", async () => {
  const h = imageBoard();
  h.menu();
  await h.press("↩️ リプライする");
  await h.attach();
  for (const confirm of [false, true]) {
    h.props.route = { params: { postId: "post1" } };
    h.render();
    const alert = h.alerts.at(-1);
    assert.match(alert[0], /添付画像/);
    assert.match(h.text(), /画像 1\/3/);
    assert.match(h.text(), /へのリプライ/);
    if (confirm) alert[2][1].onPress();
    h.render();
  }
  assert.doesNotMatch(h.text(), /画像 1\/3|へのリプライ/);
  assert.match(h.text(), /content1/);
});

test("while an image sends the menu and quote are locked; viewing a picture marks the card read", async () => {
  let finish;
  const h = imageBoard({ submitImages: () => new Promise(done => { finish = done; }) });
  assert.equal(h.writes.length, 0);
  h.all(n => n.type === "../components/WorkspacePostAttachments")[0].props.onViewed();
  assert.equal(h.writes[0][1], "post0");
  h.menu();
  await h.press("↩️ リプライする");
  await h.attach();
  h.change("# 全体連絡 に新しく投稿する...", "message");
  const sending = h.button("投稿").props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  h.render();
  h.menu();
  assert.ok(h.button("@ メンションする").props.disabled);
  assert.ok(h.button("↩️ リプライする").props.disabled);
  assert.ok(h.all(n => n.props?.accessibilityLabel === "リプライを解除")[0].props.disabled);
  finish();
  await sending;
});

test("secondary groups control the rendered channel tabs and explicit clearing hides them", () => {
  const h = screenHarness("WorkspaceHomeScreen", { uid: "member", channels: [
    { id: "group", name: "Aチーム専用", memberAudience: "grades", allowedRoleGroups: [], allowedGrades: ["Aチーム"] },
  ], profiles: { Member: { uid: "member", name: "Member", role: "member", grade: "1年生", grades: ["1年生", "Aチーム"] } } });
  assert.match(h.text(), /Aチーム専用/);
  h.props.userProfiles = { ...h.props.userProfiles, Member: { ...h.props.userProfiles.Member, grades: ["1年生"] } }; h.render();
  assert.doesNotMatch(h.text(), /Aチーム専用/);
  h.props.userProfiles = { ...h.props.userProfiles, Member: { ...h.props.userProfiles.Member, grade: "Aチーム", grades: [] } }; h.render();
  assert.doesNotMatch(h.text(), /Aチーム専用/);
});

test("optimization-off synchronization follows secondary memberships and ignores reordered selections", async () => {
  const h = screenHarness("WorkspaceHomeScreen", { optimize: false,
    channels: [{ id: "group", name: "Group", memberAudience: "grades", allowedGrades: ["Aチーム"], allowedRoleGroups: ["staff"] }],
    syncPosts: [{ id: "post", channelId: "group", authorUid: "coach" }],
  });
  await new Promise(setImmediate);
  assert.equal(h.audienceSyncs.at(-1).updates[0].audience.visibleToUids.includes("member"), false);
  const change = (grades) => { h.props.userProfiles = { ...h.props.userProfiles, Member: { ...h.props.userProfiles.Member, grades } }; h.render(); };
  change(["1年生", "Aチーム"]); await new Promise(setImmediate);
  assert.ok(h.audienceSyncs.at(-1).updates[0].audience.visibleToUids.includes("member"));
  const count = h.audienceSyncs.length;
  change(["Aチーム", "1年生"]); await new Promise(setImmediate);
  assert.equal(h.audienceSyncs.length, count);
  change(["1年生"]); await new Promise(setImmediate);
  assert.equal(h.audienceSyncs.at(-1).updates[0].audience.visibleToUids.includes("member"), false);
});

test("new channel saves selected grades and staff notification choices without legacy member roles", async () => {
  const h = screenHarness("WorkspaceHomeScreen");
  await h.press("＋ 追加"); h.change("例: 1年生専用", "First grade");
  assert.equal(h.all((node) => node.type === "TouchableOpacity" && h.text(node).startsWith("一般部員")).length, 0);
  await h.press("学年・グループごと");
  await h.press("2年生"); await h.press("Coach"); await h.press("作成する");
  const channel = h.writes[0].data.channels.at(-1);
  assert.equal(channel.shareScope, "grades");
  assert.deepEqual(Array.from(channel.allowedGrades), ["1年生"]);
  assert.deepEqual(Array.from(channel.allowedRoleGroups), ["staff"]);
  assert.deepEqual(Array.from(channel.notificationRecipientUids), ["coach"]);
});

test("opening or cancelling a legacy editor does not migrate it; saving explicitly selects all members", async () => {
  const channel = { id: "old", name: "Legacy", allowedRoleGroups: ["captain"], notificationRecipientUids: [] };
  const h = screenHarness("WorkspaceHomeScreen", { channels: [channel] });
  h.button("🔐 Legacy").props.onLongPress(); h.render();
  assert.equal(h.writes.length, 0); assert.match(h.text(), /保存するまでは現在の公開範囲を維持/);
  await h.press("キャンセル"); assert.equal(h.writes.length, 0);
  h.button("🔐 Legacy").props.onLongPress(); h.render();
  await h.press("保存する");
  assert.equal(h.writes[0].data.channels[0].memberAudience, "all");
  assert.deepEqual(Array.from(h.writes[0].data.channels[0].allowedRoleGroups), ["captain", "member"]);
  assert.deepEqual(Array.from(channel.allowedRoleGroups), ["captain"]);
});

test("the rendered channel tabs follow the assigned grade for members and captains, including unset grades", () => {
  const channel = { id: "grade", name: "First only", shareScope: "grades", allowedRoleGroups: [], allowedGrades: ["1年生"] };
  const h = screenHarness("WorkspaceHomeScreen", { uid: "member", channels: [channel] });
  assert.match(h.text(), /First only/);
  h.props.currentUserUid = "captain"; h.props.currentUser = "Captain"; h.render();
  assert.doesNotMatch(h.text(), /First only/);
  h.props.userProfiles = { ...h.props.userProfiles, Captain: { ...h.props.userProfiles.Captain, grade: "1年生" } }; h.render();
  assert.match(h.text(), /First only/);
  h.props.userProfiles = { ...h.props.userProfiles, Captain: { ...h.props.userProfiles.Captain, grade: "" } }; h.render();
  assert.doesNotMatch(h.text(), /First only/);
});

test("the editor refuses an empty audience and disables staff notification selection when staff are not public", async () => {
  const h = screenHarness("WorkspaceHomeScreen");
  await h.press("＋ 追加"); h.change("例: 1年生専用", "Empty audience");
  await h.press("スタッフ"); await h.press("部員");
  assert.equal(h.button("Coach").props.disabled, true);
  await h.press("作成する");
  assert.equal(h.writes.length, 0); assert.equal(h.alerts.at(-1)[0], "共有範囲");
});

test("a team with no grade list can save all members as the default and may still select staff-only", async () => {
  const h = screenHarness("WorkspaceHomeScreen", { grades: [] });
  await h.press("＋ 追加"); h.change("例: 1年生専用", "All members");
  assert.equal(h.button("部員全体").props.accessibilityState.checked, true);
  await h.press("作成する");
  assert.equal(h.writes[0].data.channels.at(-1).memberAudience, "all");
  assert.deepEqual(Array.from(h.writes[0].data.channels.at(-1).allowedRoleGroups), ["staff", "captain", "member"]);
  await h.press("＋ 追加"); h.change("例: 1年生専用", "Staff only");
  await h.press("部員"); await h.press("作成する");
  assert.equal(h.writes[1].data.channels.at(-1).memberAudience, "none");
  assert.deepEqual(Array.from(h.writes[1].data.channels.at(-1).allowedRoleGroups), ["staff"]);
});

test("staff opening the unmarked system General requests its one-time upgrade; members do not", () => {
  const channels = [{ id: "ch_1", name: "全体連絡", shareScope: "grades", allowedRoleGroups: ["staff"], allowedGrades: [] }];
  const staff = screenHarness("WorkspaceHomeScreen", { channels });
  assert.deepEqual(staff.migrations, ["team"]);
  staff.render(); assert.deepEqual(staff.migrations, ["team"]);
  const member = screenHarness("WorkspaceHomeScreen", { channels, uid: "member" });
  assert.match(member.text(), /全体連絡/); assert.equal(member.migrations.length, 0);
  const explicit = screenHarness("WorkspaceHomeScreen", { channels: [{ ...channels[0], memberAudience: "grades" }] });
  assert.equal(explicit.migrations.length, 0);
});

for (const os of ['android','ios']) for (const role of ['owner','admin','staff']) test(`${os}: ${role} renames a board while retaining legacy post keys and exact access settings`, async () => {
  const channel = { id: 'old', name: '1年生', allowedRoleGroups: ['captain'], notificationRecipientUids: ['coach'], allowedGrades: ['1年生'], custom: 'keep' };
  const h = screenHarness('WorkspaceHomeScreen', { os, channels: [channel], profiles: { Coach: { uid: 'coach', name: 'Coach', role } } });
  h.props.posts = [{ id: 'legacy', channel: '1年生', content: 'Old post remains', user: 'Coach', authorUid: 'coach', tags: [], replies: [] }];h.render();
  h.button('🔐 1年生').props.onLongPress();h.render();
  assert.equal(h.all(node => node.props?.accessibilityLabel === '掲示板名')[0].props.editable, true);
  h.change('例: 1年生専用',' 2年生 ');await h.press('保存する');
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes[0].data.channels[0])), { ...channel, displayName: '2年生' });
  assert.ok(h.button('🔐 2年生'));assert.match(h.text(), /Old post remains/);
  assert.equal(h.all(node => node.props?.placeholder?.startsWith('# 2年生 に')).length, 1);
  h.button('🔐 2年生').props.onLongPress();h.render();
  assert.equal(h.all(node => node.props?.accessibilityLabel === '掲示板名')[0].props.value, '2年生');
});
test('members, captains, guardians and alumni cannot open the board name editor', () => {
  for (const role of ['member','captain','guardian','alumni']) {
    const channel = { id: 'all', name: 'General', memberAudience: 'all', allowedRoleGroups: ['staff','captain','member','guardian'] };
    const h = screenHarness('WorkspaceHomeScreen', { channels: [channel], profiles: { Coach: { uid: 'coach', name: 'Coach', role } } });
    const tab = h.all(node => node.type === 'TouchableOpacity' && h.text(node).startsWith('🔐 General'))[0];
    tab?.props.onLongPress();h.render();
    assert.equal(h.all(node => node.props?.accessibilityLabel === '掲示板名').length, 0);assert.equal(h.writes.length, 0);
  }
});
test('renaming the system General preserves its identity, historical posts and delete protection', async () => {
  const general = { id: 'ch_1', name: '全体連絡', memberAudience: 'all', allowedRoleGroups: ['staff','captain','member'], isReadOnly: true };
  const h = screenHarness('WorkspaceHomeScreen', { channels: [general] });
  h.button('🔐 全体連絡').props.onLongPress();h.render();h.change('例: 1年生専用','チーム連絡');await h.press('保存する');
  assert.equal(h.writes[0].data.channels[0].id, 'ch_1');assert.equal(h.writes[0].data.channels[0].name, '全体連絡');
  h.button('🔐 チーム連絡').props.onLongPress();h.render();
  assert.equal(h.all(node => node.type === 'TouchableOpacity' && h.text(node).includes('このチャンネルを削除')).length, 0);
});
test('name-only edits do not restart the legacy audience scan', async () => {
  const channel = { id: 'group', name: 'Group', memberAudience: 'all', allowedRoleGroups: ['staff','captain','member'] };
  const h = screenHarness('WorkspaceHomeScreen', { optimize: false, channels: [channel], syncPosts: [] });
  await new Promise(setImmediate);const count = h.audienceSyncs.length;
  h.button('🔐 Group').props.onLongPress();h.render();h.change('例: 1年生専用','New label');await h.press('保存する');await new Promise(setImmediate);
  assert.equal(h.audienceSyncs.length, count);
});
test('failed board renames retain the editable name for retry and never update a later user scope', async () => {
  let fail = true, release;const pending = new Promise(resolve => { release = resolve; });
  const channel = { id: 'old', name: 'Legacy', memberAudience: 'all', allowedRoleGroups: ['staff','captain','member'] };
  const h = screenHarness('WorkspaceHomeScreen', { channels: [channel], saveChannel: async (_team, next) => { if (fail) throw new Error('offline');await pending;return [next]; } });
  h.button('🔐 Legacy').props.onLongPress();h.render();h.change('例: 1年生専用','New label');await h.press('保存する');
  assert.equal(h.all(node => node.props?.accessibilityLabel === '掲示板名')[0].props.value, 'New label');assert.equal(h.alerts.length, 1);
  fail = false;const saving = h.button('保存する').props.onPress();h.render();
  assert.equal(h.all(node => node.props?.accessibilityLabel === '掲示板名')[0].props.editable, false);
  h.props.currentUserUid = 'member';h.render();release();await saving;h.render();
  assert.doesNotMatch(h.text(), /New label/);assert.equal(h.alerts.length, 1);
});
