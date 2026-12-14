const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { INVITE_PAGE, PENDING_KEY, REFERRER_KEY, parseInvitationUrl, parseInstallInvitation,
  invitationMessage, createInvitationManager } = require("../utils/teamInvitation");
const { load, renderHarness, fillImports, appHarness } = require("../../scripts/calendarWeekStartTestHarness.cjs");
const idle = () => {}, tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function environment(overrides = {}, values = []) {
  const saved = new Map(values);
  const storage = { getItem: async key => saved.get(key) || null,
    setItem: async (key, value) => saved.set(key, value), removeItem: async key => saved.delete(key) };
  let receive;
  const manager = createInvitationManager({ storage, getInitialURL: async () => null,
    subscribeUrls: callback => { receive = callback; return idle; }, ...overrides });
  return { manager, saved, storage, receive: url => receive(url) };
}

test("only this app's invitation URLs are accepted; code case is preserved", () => {
  for (const url of [`${INVITE_PAGE}?code=Ab12Cd`, "smartbukatsu://invite?code=Ab12Cd",
    `${INVITE_PAGE}?code=%41b12Cd&step=download`]) assert.equal(parseInvitationUrl(url), "Ab12Cd");
  for (const url of ["https://other.invalid/smartbukatsu/invite/?code=Ab12Cd", "http://sharprise.jp/smartbukatsu/invite/?code=Ab12Cd",
    "https://sharprise.jp.evil.invalid/smartbukatsu/invite/?code=Ab12Cd", "smartbukatsu://admin?code=Ab12Cd",
    `${INVITE_PAGE}?code=Ab12Cd&code=Xy98Za`, `${INVITE_PAGE}?code=Ab12Cd&broken=%XX`,
    `${INVITE_PAGE}?code=Ab12Cd#fragment`, `${INVITE_PAGE}?code=too-long`, "smartbukatsu-dev://invite?code=Ab12Cd"])
    assert.equal(parseInvitationUrl(url), "");
  assert.equal(parseInvitationUrl("smartbukatsu-dev://invite?code=Ab12Cd", true), "Ab12Cd");
  assert.equal(parseInstallInvitation("utm_source=invite&invite_code=Ab12Cd"), "Ab12Cd");
  assert.equal(parseInstallInvitation("invite_code=Ab12Cd&invite_code=Xy98Za"), "");
});

test("share text contains both actionable links, fallback code and registration guidance", () => {
  const message = invitationMessage("Synthetic team", "Ab12Cd");
  const urls = message.match(/https:\/\/[^\s]+/g);
  assert.deepEqual(urls, [
    "https://sharprise.jp/smartbukatsu/install/?code=Ab12Cd",
    `${INVITE_PAGE}?code=Ab12Cd`
  ]);
  assert.equal(parseInvitationUrl(urls[0]), "");
  assert.equal(parseInvitationUrl(urls[1]), "Ab12Cd");
  assert.match(message, /① アプリをインストール/);
  assert.match(message, /このメッセージに戻って②を押してください/);
  assert.match(message, /② チームに参加する/);
  assert.match(message, /「アプリを開いて参加する」/);
  assert.match(message, /確認メール/); assert.match(message, /招待コード：Ab12Cd/);
  assert.match(message, /Google・Apple・メール/);
  assert.throws(() => invitationMessage("Synthetic", "読み込み中..."));
});

test("an invitation survives relaunch and is removed only after explicit completion/cancellation", async () => {
  const first = environment(); await first.manager.initialize();
  first.receive(`${INVITE_PAGE}?code=Ab12Cd`); await first.manager.flush();
  const second = environment({}, [...first.saved]); await second.manager.initialize();
  const pending = second.manager.getSnapshot().pendingInvitation;
  assert.equal(pending.code, "Ab12Cd");
  assert.equal(second.manager.clearInvitation("stale-id"), false);
  assert.equal(second.manager.getSnapshot().pendingInvitation.code, "Ab12Cd");
  assert.equal(second.manager.clearInvitation(pending.id), true); await second.manager.flush();
  assert.equal(second.saved.has(PENDING_KEY), false);
  first.manager.dispose(); second.manager.dispose();
});

test("a live invitation wins over a delayed initial link, saved code and install referrer", async () => {
  const initial = deferred();
  const env = environment({ getInitialURL: () => initial.promise, readReferrer: async () => "invite_code=Old123" },
    [[PENDING_KEY, JSON.stringify({ code: "Old456", id: "saved" })]]);
  const starting = env.manager.initialize(); await tick();
  env.receive(`${INVITE_PAGE}?code=New789`); initial.resolve(`${INVITE_PAGE}?code=Old789`);
  await starting; await env.manager.flush();
  assert.equal(env.manager.getSnapshot().pendingInvitation.code, "New789");
  assert.equal(env.saved.get(REFERRER_KEY), "1"); env.manager.dispose();
});

test("Play invitation is consumed once and never resurrects after a completed join", async () => {
  let calls = 0; const readReferrer = async () => { calls++; return "invite_code=Ab12Cd"; };
  const first = environment({ readReferrer }); await first.manager.initialize();
  first.manager.clearInvitation(first.manager.getSnapshot().pendingInvitation.id); await first.manager.flush();
  const next = environment({ readReferrer }, [...first.saved]); await next.manager.initialize();
  assert.equal(calls, 1); assert.equal(next.manager.getSnapshot().pendingInvitation, null);
  first.manager.dispose(); next.manager.dispose();
});

test("opening the same invitation again keeps the identity used by an in-progress signup", async () => {
  const first = environment();
  await first.manager.initialize();
  first.receive(`${INVITE_PAGE}?code=Ab12Cd`);
  const original = first.manager.getSnapshot().pendingInvitation;
  first.receive("smartbukatsu://invite?code=Ab12Cd");
  assert.deepEqual(first.manager.getSnapshot().pendingInvitation, original);
  assert.deepEqual(first.manager.completeInvitation(original.id, "Ax99Cd"), original);
  assert.equal(first.manager.completeInvitation(original.id, "Ab12Cd"), null);
  await first.manager.flush();
  assert.equal(first.saved.has(PENDING_KEY), false);
  first.manager.dispose();
});

test("Play retains the opportunity to restore an invite if the initial save fails", async () => {
  const readReferrer = async () => "invite_code=Ab12Cd";
  const first = environment({ readReferrer });
  first.storage.setItem = async () => { throw new Error("storage unavailable"); };
  await first.manager.initialize();
  await first.manager.flush();
  assert.equal(first.manager.getSnapshot().pendingInvitation.code, "Ab12Cd");
  assert.equal(first.saved.has(REFERRER_KEY), false);
  first.manager.dispose();

  const next = environment({ readReferrer }, [...first.saved]);
  await next.manager.initialize();
  await next.manager.flush();
  assert.equal(next.manager.getSnapshot().pendingInvitation.code, "Ab12Cd");
  assert.equal(next.saved.get(REFERRER_KEY), "1");
  next.manager.dispose();
});

test("failed or timed out Play lookup leaves normal login available and can retry next launch", async () => {
  for (const readReferrer of [async () => { throw new Error("offline"); }, () => new Promise(idle)]) {
    const env = environment({ readReferrer, nativeTimeout: 10 }); await env.manager.initialize();
    assert.equal(env.manager.getSnapshot().invitationReady, true); assert.equal(env.saved.has(REFERRER_KEY), false);
    assert.equal(env.manager.getSnapshot().pendingInvitation, null); env.manager.dispose();
  }
});

test("queued persistence cannot restore a cleared code, and an old completion cannot clear a new invite", async () => {
  const write = deferred(), env = environment(); let first = true;
  env.storage.setItem = async (key, value) => { if (first) { first = false; await write.promise; } env.saved.set(key, value); };
  await env.manager.initialize(); env.receive(`${INVITE_PAGE}?code=Ab12Cd`);
  const old = env.manager.getSnapshot().pendingInvitation.id;
  env.receive(`${INVITE_PAGE}?code=Xy98Za`);
  assert.equal(env.manager.clearInvitation(old), false);
  env.manager.clearInvitation(env.manager.getSnapshot().pendingInvitation.id);
  write.resolve(); await env.manager.flush(); assert.equal(env.saved.has(PENDING_KEY), false); env.manager.dispose();
});

test("corrupt storage and storage write failure retain usable in-memory invitations", async () => {
  const env = environment({}, [[PENDING_KEY, "{broken"]]); await env.manager.initialize();
  env.storage.setItem = async () => { throw new Error("storage full"); };
  env.receive(`${INVITE_PAGE}?code=Ab12Cd`); await env.manager.flush();
  assert.equal(env.manager.getSnapshot().storageError, true);
  assert.equal(env.manager.getSnapshot().pendingInvitation.code, "Ab12Cd"); env.manager.dispose();
});

function screenEnvironment(screen, initial = {}, services = {}, os = "android") {
  const h = renderHarness(), alerts = [], cleared = [], joined = [], navigations = [], shares = [];
  let invitation = { invitationReady: true, pendingInvitation: { code: "Ab12Cd", id: "invite-1" }, ...initial };
  let auth = { user: { uid: "synthetic" }, activeTeamId: "a", teamIds: [], userName: "Synthetic", ...services.auth };
  auth.joinAndSelectTeam = async (...args) => { joined.push(args); return services.join ? services.join(...args) : { teamId: "new-team" }; };
  auth.selectTeam = async teamId => { navigations.push(teamId); };
  const clearInvitation = id => {
    cleared.push(id); if (invitation.pendingInvitation?.id !== id) return false;
    invitation = { ...invitation, pendingInvitation: null }; h.update(); return true;
  };
  const native = Object.fromEntries(["ActivityIndicator", "View", "Text", "TextInput", "TouchableOpacity", "ScrollView", "Modal", "KeyboardAvoidingView", "Switch"].map(n => [n, n]));
  Object.assign(native, { StyleSheet: { create: value => value }, Platform: { OS: os }, Alert: { alert: (...args) => alerts.push(args) },
    Share: { share: async payload => shares.push(payload) }, Clipboard: { setString: idle } });
  const modules = { react: h.react, "react-native": native, "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" },
    "@react-navigation/native": { useFocusEffect: fn => h.react.useEffect(fn, [fn]) },
    "../AuthContext": { useAuth: () => ({ ...auth, signIn: services.signIn || idle, signUp: services.signUp || idle }) },
    "../hooks/useTeamInvitation": {
      useTeamInvitation: () => ({ ...invitation, clearInvitation }),
      completeTeamInvitation(id, code) {
        if (invitation.pendingInvitation?.id === id && invitation.pendingInvitation?.code === code) clearInvitation(id);
        return invitation.pendingInvitation;
      },
    },
    "../NotificationContext": { useNotifications: () => ({ unreadByTeam: {} }) },
    "../firebase": { auth: { currentUser: { uid: "synthetic" } }, db: "synthetic" },
    "firebase/firestore": { doc: (_db, _collection, id) => id,
      getDoc: services.getDoc || (async id => ({ exists: () => true, data: () => ({ name: `Team ${id}` }) })) },
    "../services/firestoreService": { getUserTeams: async () => services.teams || [], getMaxTeamsForMemberships: () => 5, SHARP_RISE_MAX_TEAMS_PER_USER: 100,
      getTeamInviteCode: async () => "Ab12Cd", subscribeTeamData: () => idle, ...services.firestore },
    "../constants/sportsCategories": require("../constants/sportsCategories"),
    "../legal": { MINIMUM_USER_AGE: 13, SMARTBUKATSU_PRIVACY_URL: "https://example.invalid/privacy", SMARTBUKATSU_TERMS_URL: "https://example.invalid/terms" },
    "../ads/AdManager": { useAds: () => ({ diagnostics: {} }) }, "../ads/adSettings": require("../ads/adSettings"), "../services/firestoreSubscription": {},
    "../ads/adDiagnostics": { formatAdDiagnostics: () => "" }, "../../functions/workspaceAudience": require("../../functions/workspaceAudience"),
    "expo-clipboard": { setStringAsync: async () => true } };
  if (services.socialMethods) {
    modules["../services/socialAuth"] = {
      availableSocialMethods: () => services.socialMethods,
      captureSocialAuthEnabled: true,
      authMethodLabels: { "google.com": "Google", "apple.com": "Apple" },
      signInWithSocialMethod: services.signInWithSocialMethod || idle,
    };
  }
  const file = `src/screens/${screen}.js`; fillImports(file, modules);
  if (screen === "LoginScreen" || screen === "RegistrationProfileScreen") {
    const consentModule = load("src/components/RegistrationConsentFields.js", modules);
    modules["../components/RegistrationConsentFields"] = consentModule;
    const createElement = h.react.default.createElement;
    h.react.default.createElement = (type, props, ...children) => type === consentModule.default
      ? type(props) : createElement(type, props, ...children);
  }
  const Component = load(file, modules).default;
  h.mount(() => Component({ navigation: { canGoBack: () => false, getState: () => ({ routeNames: [] }) },
    currentUser: "Synthetic", currentUserUid: "synthetic", userProfiles: { Synthetic: { uid: "synthetic", role: services.role || "admin" } },
    grades: [], positions: [], clubMembers: [], alertThresholds: {} }));
  const button = label => h.find(n => n.type === "TouchableOpacity" && h.text(n).includes(label));
  return { h, alerts, cleared, joined, navigations, shares, button,
    input: placeholder => h.find(n => n.type === "TextInput" && n.props.placeholder?.startsWith(placeholder)),
    press(label) { button(label).props.onPress(); h.render(); },
    changeInvite(value) { invitation = { ...invitation, ...value }; h.update(); },
    changeAuth(value) { auth = { ...auth, ...value }; h.update(); } };
}

for (const os of ["android", "ios"]) test(`${os}: email signup stays collapsed and requires an explicit role`, () => {
  const s = screenEnvironment("LoginScreen", { pendingInvitation: null }, { socialMethods: ["google.com", "apple.com"] }, os);
  assert.ok(s.button("Googleのモックで続ける"));
  assert.ok(s.button("Appleのモックで続ける"));
  assert.equal(s.button("メールアドレスで続ける").props.accessibilityState.expanded, false);
  assert.equal(s.button("新規登録"), undefined);
  assert.equal(s.input("email@example.com"), undefined);

  s.press("メールアドレスで続ける");
  assert.equal(s.button("新規登録").props.accessibilityState.selected, true);
  assert.equal(s.button("部員として参加").props.accessibilityState.selected, false);
  assert.equal(s.button("管理者として作成").props.accessibilityState.selected, false);
  assert.equal(s.input("例: 山田"), undefined);
  assert.equal(s.input("email@example.com"), undefined);
  assert.equal(s.button("登録して始める"), undefined);

  s.press("管理者として作成");
  assert.ok(s.input("例: ○○高校"));
  assert.ok(s.input("email@example.com"));
  assert.ok(s.button("登録して始める"));
  assert.equal(s.input("例: aB3xY7"), undefined);

  s.press("部員として参加");
  assert.ok(s.input("例: aB3xY7"));
  assert.equal(s.input("例: ○○高校"), undefined);
  s.press("メールアドレスで続ける");
  assert.equal(s.input("例: aB3xY7"), undefined);
  assert.ok(s.button("Googleのモックで続ける"));
  s.press("メールアドレスで続ける");
  assert.ok(s.input("例: aB3xY7"));
  s.h.unmount();
});

for (const os of ["android", "ios"]) test(`${os}: member signup retains the invitation code across tab changes`, () => {
  let signIns = 0; const s = screenEnvironment("LoginScreen", {}, { signIn: () => signIns++ }, os);
  assert.equal(s.button("部員として参加"), undefined);
  s.press("メールアドレスで続ける");
  assert.equal(s.input("例: aB3xY7"), undefined);
  s.press("部員として参加");
  assert.equal(s.input("例: aB3xY7").props.value, "Ab12Cd");
  s.press("ログイン");
  assert.equal(s.input("例: aB3xY7"), undefined);
  assert.ok(s.input("email@example.com"));
  assert.ok(s.button("パスワードを忘れた方はこちら"));
  assert.equal(signIns, 0);

  s.press("新規登録");
  assert.equal(s.input("例: aB3xY7"), undefined);
  s.press("部員として参加");
  assert.equal(s.input("例: aB3xY7").props.value, "Ab12Cd");
  s.press("この招待を取り消す");
  assert.deepEqual(s.cleared, ["invite-1"]);
  s.h.unmount();
});

test("receiving a link during email login keeps the user's chosen tab", () => {
  const s = screenEnvironment("LoginScreen", { pendingInvitation: null });
  s.press("メールアドレスで続ける");
  s.press("ログイン");
  s.input("email@example.com").props.onChangeText("synthetic@example.invalid"); s.h.render();
  s.changeInvite({ pendingInvitation: { id: "invite-2", code: "Xy98Za" } });
  assert.equal(s.button("ログイン").props.accessibilityState.selected, true);
  assert.equal(s.input("email@example.com").props.value, "synthetic@example.invalid");
  s.press("新規登録");
  assert.equal(s.input("例: aB3xY7"), undefined);
  s.press("部員として参加");
  assert.equal(s.input("例: aB3xY7").props.value, "Xy98Za");
  s.h.unmount();
});

test("the first registration profile labels the name field お名前(表示名)", () => {
  const s = screenEnvironment("RegistrationProfileScreen");
  assert.ok(s.h.find(node => node.type === "Text" && s.h.text(node) === "お名前(表示名)"));
  s.h.unmount();
});

test("received code fills team participation without joining; failed join preserves invitation", async () => {
  const s = screenEnvironment("TeamSelectScreen", {}, { join: async () => { throw new Error("invalid invite"); } });
  await tick(); s.h.render(); assert.equal(s.input("例:").props.value, "Ab12Cd"); assert.equal(s.joined.length, 0);
  await s.button("参加する").props.onPress(); s.h.render();
  assert.equal(s.joined.length, 1); assert.deepEqual(s.cleared, []); assert.equal(s.input("例:").props.value, "Ab12Cd"); s.h.unmount();
});

for (const [os, method, label] of [
  ["android", "google.com", "Google"], ["android", "apple.com", "Apple"],
  ["ios", "google.com", "Google"], ["ios", "apple.com", "Apple"],
]) test(`${os}: ${label} signup keeps its received invitation through consent and participation`, async () => {
  const source = environment(os === "android" ? { readReferrer: async () => "invite_code=Ab12Cd" }
    : { getInitialURL: async () => `${INVITE_PAGE}?code=Ab12Cd` });
  await source.manager.initialize();
  const invitation = source.manager.getSnapshot();
  const methods = [];
  const login = screenEnvironment("LoginScreen", invitation, {
    socialMethods: [method], signInWithSocialMethod: async value => { methods.push(value); },
  }, os);
  await login.button(`${label}のモックで続ける`).props.onPress();
  assert.deepEqual(methods, [method]);
  login.h.unmount();

  const user = { uid: "social", providerData: [{ providerId: method }] };
  const a = appHarness(invitation);
  const route = name => a.h.find(node => node.type === "Screen" && node.props.name === name);
  a.change({ user, activeTeamId: null, registrationProfile: { status: "required" } });
  assert.ok(route("RegistrationProfile"));
  assert.equal(route("TeamSelect"), undefined);
  const profile = screenEnvironment("RegistrationProfileScreen", invitation, { auth: { user } }, os);
  assert.match(profile.h.text(profile.h.render()), /Ab12Cd.*チーム参加画面に引き継がれます/);
  profile.h.unmount();

  a.change({ registrationProfile: null });
  assert.ok(route("TeamSelect"));
  const team = screenEnvironment("TeamSelectScreen", invitation, {}, os);
  await tick(); team.h.render();
  assert.equal(team.input("例:").props.value, "Ab12Cd");
  assert.deepEqual(team.joined, []);
  await team.button("参加する").props.onPress();
  assert.equal(team.joined[0][0], "Ab12Cd");
  assert.deepEqual(team.cleared, [invitation.pendingInvitation.id]);
  team.h.unmount(); a.h.unmount();
  await source.manager.flush(); source.manager.dispose();
});

test("signup still requires both consents; the invitation remains until verified registration completes", async () => {
  const signups = [], s = screenEnvironment("LoginScreen", {}, { signUp: async (...args) => signups.push(args) });
  s.press("メールアドレスで続ける");
  s.press("部員として参加");
  for (const [placeholder, value] of [["例: 山田", "Synthetic"], ["email@example.com", "synthetic@example.invalid"], ["パスワード", "synthetic-password"]]) {
    s.input(placeholder).props.onChangeText(value); s.h.render();
  }
  await s.button("登録して始める").props.onPress(); assert.equal(signups.length, 0); assert.equal(s.cleared.length, 0);
  const checkboxes = s.h.all(n => n.props.accessibilityRole === "checkbox");
  checkboxes[0].props.onPress(); s.h.render(); await s.button("登録して始める").props.onPress(); assert.equal(signups.length, 0);
  s.h.all(n => n.props.accessibilityRole === "checkbox")[1].props.onPress(); s.h.render();
  await s.button("登録して始める").props.onPress();
  assert.equal(signups.length, 1); assert.equal(signups[0][2].inviteCode, "Ab12Cd"); assert.equal(signups[0][2].role, "member");
  assert.equal(signups[0][2].legalConsent.termsAccepted, true); assert.deepEqual(s.cleared, []);
  assert.equal(signups[0][2].invitationId, "invite-1");
  s.input("例: aB3xY7").props.onChangeText("Xy98Za"); s.h.render();
  await s.button("登録して始める").props.onPress();
  assert.equal(signups[1][2].inviteCode, "Xy98Za");
  assert.equal(signups[1][2].invitationId, "");
  assert.match(s.alerts.at(-1)[0], /確認メール/); s.h.unmount();
});

test("a failed signup retains the received code for a retry", async () => {
  const s = screenEnvironment("LoginScreen", {}, { signUp: async () => { throw new Error("synthetic signup failure"); } });
  s.press("メールアドレスで続ける");
  s.press("部員として参加");
  for (const [placeholder, value] of [["例: 山田", "Synthetic"], ["email@example.com", "synthetic@example.invalid"], ["パスワード", "synthetic-password"]]) {
    s.input(placeholder).props.onChangeText(value); s.h.render();
  }
  s.h.all(n => n.props.accessibilityRole === "checkbox").forEach(n => n.props.onPress()); s.h.render();
  await s.button("登録して始める").props.onPress(); assert.equal(s.cleared.length, 0);
  assert.equal(s.input("例: aB3xY7").props.value, "Ab12Cd"); s.h.unmount();
});

test("join completion clears the invitation, while a newer invite survives an older join result", async () => {
  for (const newer of [false, true]) {
    const result = deferred(), s = screenEnvironment("TeamSelectScreen", {}, { join: () => result.promise });
    await tick(); s.h.render(); const joining = s.button("参加する").props.onPress();
    if (newer) s.changeInvite({ pendingInvitation: { code: "Xy98Za", id: "invite-2" } });
    result.resolve({ teamId: "joined" }); await joining; s.h.render();
    assert.equal(s.input("例:").props.value, newer ? "Xy98Za" : "");
    assert.deepEqual(s.cleared, newer ? [] : ["invite-1"]); s.h.unmount();
  }
});

test("a different manual code or a link received during a manual join preserves the unused invitation", async () => {
  for (const initiallyReceived of [true, false]) {
    const invite = { id: "invite-2", code: "Xy98Za" }, result = deferred();
    const s = screenEnvironment("TeamSelectScreen", { pendingInvitation: initiallyReceived ? invite : null },
      { join: () => result.promise });
    await tick(); s.h.render();
    s.input("例:").props.onChangeText("Ab12Cd"); s.h.render();
    const joining = s.button("参加する").props.onPress();
    if (!initiallyReceived) s.changeInvite({ pendingInvitation: invite });
    result.resolve({ teamId: "joined" }); await joining; s.h.render();
    assert.equal(s.joined[0][0], "Ab12Cd");
    assert.equal(s.input("例:").props.value, "Xy98Za");
    assert.deepEqual(s.cleared, []);
    s.h.unmount();
  }
});

test("an already joined team can be opened from an invite even at the membership limit", async () => {
  const s = screenEnvironment("TeamSelectScreen", {}, { auth: { teamIds: ["a", "b", "c", "d", "e"] }, teams: [{ id: "a", inviteCode: "Ab12Cd" }] });
  await tick(); s.h.render(); assert.equal(s.button("参加する").props.disabled, false);
  await s.button("参加する").props.onPress(); assert.deepEqual(s.navigations, ["a"]); assert.equal(s.joined.length, 0); s.h.unmount();
});

test("pending invitation routes existing users to participation while preserving the email verification gate", () => {
  const s = appHarness({ invitationReady: true, pendingInvitation: { code: "Ab12Cd", id: "pending" } });
  const screenNames = () => s.h.all(n => n.type === "Screen").map(n => n.props.name);
  assert.ok(screenNames().includes("TeamSelect")); assert.ok(!screenNames().includes("WorkspaceHome"));
  s.change({ emailVerificationPending: true }); assert.ok(screenNames().includes("EmailVerification"));
  s.change({ user: null }); assert.ok(screenNames().includes("Login")); s.h.unmount();
});

test("share waits for the matching team's name/code and ignores a previous team's late result", async () => {
  const slow = deferred(), s = screenEnvironment("SettingsScreen", { pendingInvitation: null }, {
    getDoc: id => id === "a" ? slow.promise : Promise.resolve({ exists: () => true, data: () => ({ name: "Team B" }) }) });
  const label = "部員を招待（LINE・メールなど）";
  assert.equal(s.button(label).props.disabled, true); s.changeAuth({ activeTeamId: "b" }); await tick(); s.h.render();
  slow.resolve({ exists: () => true, data: () => ({ name: "Team A" }) }); await tick(); s.h.render();
  assert.equal(s.button(label).props.disabled, false); await s.button(label).props.onPress();
  assert.match(s.shares[0].message, /^Team Bから/); s.h.unmount();
  const member = screenEnvironment("SettingsScreen", { pendingInvitation: null }, { role: "member" });
  assert.equal(member.button(label), undefined); member.h.unmount();
});

const website = process.env.SMARTBUKATSU_WEBSITE_ROOT;
function runInvitationPage(page, search, navigator = {}) {
  const html = fs.readFileSync(path.join(website, "smartbukatsu", page, "index.html"), "utf8");
  const script = fs.readFileSync(path.join(website, "smartbukatsu/invite/invite.js"), "utf8");
  const elements = new Map();
  const events = new Map();
  for (const [tag, id] of html.matchAll(/<[^>]+\sid="([^"]+)"[^>]*>/g)) {
    elements.set(id, {
      hidden: /\shidden[\s>]/.test(tag),
      href: tag.match(/\shref="([^"]+)"/)?.[1],
      addEventListener(event, listener) { events.set(`${id}:${event}`, listener); }
    });
  }
  const redirects = [];
  const location = { search, replace: url => redirects.push(url) };
  const element = id => elements.get(id);
  vm.runInNewContext(script, { URL, URLSearchParams, window: { location }, navigator,
    document: { getElementById: element, querySelector: () => null } });
  return { element, redirects, events };
}

test("the web participation page opens the app with the exact code and offers installation as a secondary link", { skip: !website }, async () => {
  const copied = [];
  const { element, redirects, events } = runInvitationPage("invite", "?code=Ab12Cd", {
    clipboard: { writeText: async code => copied.push(code) }
  });
  assert.deepEqual(redirects, []);
  assert.equal(element("android-store"), undefined);
  assert.equal(element("join-step").hidden, false);
  assert.equal(element("open-app").hidden, false);
  assert.equal(parseInvitationUrl(element("open-app").href), "Ab12Cd");
  assert.equal(element("install-link").href, "/smartbukatsu/install/?code=Ab12Cd");
  assert.equal(element("invite-code").textContent, "Ab12Cd");
  await events.get("copy-code:click")();
  assert.deepEqual(copied, ["Ab12Cd"]);
});

test("the store page passes the exact code only to Google Play and accepts legacy install links", { skip: !website }, () => {
  const legacy = runInvitationPage("invite", "?code=%41b12Cd&step=download");
  assert.deepEqual(legacy.redirects, ["/smartbukatsu/install/?code=Ab12Cd"]);
  assert.equal(legacy.element("open-app").hidden, true);

  const { element, redirects } = runInvitationPage("install", "?code=Ab12Cd");
  assert.deepEqual(redirects, []);
  assert.equal(element("open-app"), undefined);
  const androidStore = new URL(element("android-store").href);
  assert.equal(parseInstallInvitation(androidStore.searchParams.get("referrer")), "Ab12Cd");
  assert.equal(new URL(element("ios-store").href).search, "");
});

test("missing, malformed and duplicate codes leave store links usable and the app shortcut hidden", { skip: !website }, () => {
  for (const search of ["", "?code=%3Cscript%3E&step=download", "?code=Ab12Cd&code=Xy98Za&step=download"]) {
    const join = runInvitationPage("invite", search);
    assert.deepEqual(join.redirects, []);
    assert.equal(join.element("invite-error").hidden, false);
    assert.equal(join.element("open-app").hidden, true);
    assert.equal(join.element("install-link").href, "/smartbukatsu/install/");
    const install = runInvitationPage("install", search);
    assert.equal(new URL(install.element("android-store").href).searchParams.has("referrer"), false);
  }
});
