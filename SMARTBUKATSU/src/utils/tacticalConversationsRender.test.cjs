const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const babel = require("@babel/core");

const source = readFileSync(join(__dirname, "../screens/TacticalConversationsScreen.js"), "utf8");
const compiled = babel.transformSync(`${source}\nmodule.exports.screens = { Composer, Conversation, ConversationList };`, {
  babelrc: false, configFile: false, plugins: ["@babel/plugin-transform-react-jsx", "@babel/plugin-transform-modules-commonjs"],
}).code;

const scene = (id) => ({ projectId: id, tagId: "tag", viewingProjectId: "review", sourceUrl: "https://example.test/video",
  projectTitle: `試合${id}`, label: "得点", start: 5, end: 12, comment: "" });
const profiles = { player: { uid: "player", role: "member", name: "部員" },
  captain: { uid: "captain", role: "captain", name: "キャプテン" },
  teacher: { uid: "teacher", role: "admin", name: "山田" }, staff: { uid: "staff", role: "staff", name: "コーチ" } };

function mount(name, props, services) {
  const slots = [], frames = new Map(), timers = new Map();
  let index, effects, tree, changed, uuid = 0, frame = 0, timer = 0;
  const same = (previous, next) => previous?.length === next?.length && next?.every((value, i) => Object.is(value, previous[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useRef(initial) { const slot = index++; return slots[slot] ||= { current: initial }; },
    useState(initial) {
      const slot = index++;
      slots[slot] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[slot].value, (next) => {
        const value = typeof next === "function" ? next(slots[slot].value) : next;
        if (!Object.is(slots[slot].value, value)) { slots[slot].value = value; changed = true; }
      }];
    },
    useMemo(create, deps) {
      const slot = index++;
      if (!same(slots[slot]?.deps, deps)) slots[slot] = { deps, value: create() };
      return slots[slot].value;
    },
    useEffect(effect, deps) {
      const slot = index++, previous = slots[slot];
      if (same(previous?.deps, deps)) return;
      slots[slot] = { deps };
      effects.push(() => { previous?.cleanup?.(); slots[slot].cleanup = effect(); });
    },
  };
  const native = new Proxy({ Platform: { OS: "ios" }, StyleSheet: { create: (styles) => styles, absoluteFillObject: {} },
    Alert: { alert() {} }, Keyboard: { dismiss() {} } }, { get: (object, name) => object[name] || name });
  const modules = {
    react, "react-native": native, "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" },
    "@react-navigation/native": { useIsFocused: () => true, usePreventRemove() {} },
    "expo-crypto": { randomUUID: () => `request-${++uuid}-id` },
    "../components/TacticalClipPlayer": "TacticalClipPlayer", "../utils/tacticalNotes": require("./tacticalNotes"),
    "../services/tacticalConversationService": services,
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: (entry) => {
    assert.ok(entry in modules, entry); return modules[entry];
  }, setTimeout: (callback, delay) => { timers.set(++timer, { callback, delay }); return timer; },
  clearTimeout: (id) => timers.delete(id), requestAnimationFrame: (callback) => {
    frames.set(++frame, callback); return frame;
  }, cancelAnimationFrame: (callback) => frames.delete(callback) });
  const render = () => {
    let iterations = 0;
    do {
      assert.ok(iterations++ < 15, "component did not settle");
      index = 0; changed = false; effects = [];
      tree = module.exports.screens[name](props);
      effects.forEach((effect) => effect());
    } while (changed);
  };
  function find(predicate, node = tree) {
    if (!node || typeof node !== "object") return null;
    if (!Array.isArray(node) && predicate(node)) return node;
    for (const child of Array.isArray(node) ? node : node.children) {
      if (child == null) continue;
      const result = find(predicate, child);
      if (result) return result;
    }
    return null;
  }
  render();
  return { render, find, props,
    button: (title) => find((node) => node.props.title === title)?.props,
    input: (label) => find((node) => node.props.accessibilityLabel === label)?.props,
    unmount: () => slots.forEach((slot) => slot?.cleanup?.()),
    flushFrames() { for (const callback of frames.values()) callback(); frames.clear(); render(); },
    async runTimer(delay) {
      const entry = [...timers].find(([, value]) => value.delay === delay);
      assert.ok(entry, `timer ${delay}ms not found`);
      timers.delete(entry[0]);
      await entry[1].callback();
      render();
    },
  };
}

test("a member selects scenes and retries a failed teacher question with the same request ID", async () => {
  const calls = [], sent = [], pushes = [];
  const route = { key: "video-questions", params: {} };
  const screen = mount("Composer", { kind: "teacher", uid: "player", teamId: "team", profiles, route,
    navigation: { push: (...args) => pushes.push(args), setParams: (params) => Object.assign(route.params, params) },
    onSent: (id) => sent.push(id) }, { createTacticalConversation: async (teamId, args) => {
    calls.push({ teamId, args });
    if (calls.length === 1) throw new Error("一時的な通信エラー");
    return { conversationId: "question" };
  } });
  assert.equal(screen.button("山田先生に送る").disabled, true);
  assert.equal(screen.button("コーチ"), undefined);
  screen.button("動画閲覧から場面を選ぶ").onPress();
  assert.equal(pushes[0][0], "ProjectList");
  assert.equal(pushes[0][1].notePicker.purpose, "conversation");
  route.params.noteAttachmentResult = { teamId: "team", purpose: "conversation", sourceId: "review", clips: [scene("a"), scene("b")] };
  screen.render();
  screen.input("場面1のコメント").onChangeText("ここを見てください。");
  screen.render();
  const send = screen.button("山田先生に送る").onPress;
  await Promise.all([send(), send()]); screen.render();
  assert.equal(calls.length, 1);
  assert.equal(screen.input("場面1のコメント").value, "ここを見てください。");
  assert.ok(screen.find((node) => node.children.includes("一時的な通信エラー")));
  await screen.button("山田先生に送る").onPress();
  assert.equal(calls[1].args.requestId, calls[0].args.requestId);
  assert.deepEqual(calls[1].args.clips.map((clip) => clip.projectId), calls[0].args.clips.map((clip) => clip.projectId));
  assert.equal(calls[1].args.recipientUid, "teacher");
  assert.deepEqual(sent, ["question"]);
  screen.unmount();
});

test("an open player conversation keeps a scene reply draft through playback and a team setting change", async () => {
  let receive;
  const calls = [];
  const data = { id: "question", authorUid: "player", recipientUid: "captain", kind: "player",
    description: "質問", clips: [scene("a"), scene("b")], latestSequence: 1, authorReadThrough: 1, recipientReadThrough: 0 };
  const screen = mount("Conversation", { teamId: "team", uid: "player", profiles, currentUser: "部員", opened: { id: data.id },
    playerConversationsEnabled: true, settingsReady: true, navigation: {}, onExit() {} }, {
    subscribeTacticalConversation: (_team, _id, next) => { receive = next; return () => {}; },
    readInitialConversationHistory: async () => ({ items: [], anchor: 1, through: 1 }),
    subscribeConversationSources() {},
    replyTacticalConversation: async (teamId, args) => { calls.push({ teamId, args }); return { sequence: 2 }; },
  });
  receive(data); screen.render(); await Promise.resolve(); screen.render();
  const scroll = screen.find((node) => node.type === "ScrollView" && node.props.ref);
  const restored = [];
  scroll.props.ref.current = { scrollTo: ({ y }) => restored.push(y) };
  scroll.props.onScroll({ nativeEvent: { contentOffset: { y: 132 } } });
  const secondScene = screen.find((node) => node.props.key === JSON.stringify(["b", "tag"]));
  screen.find((node) => node.props.title === "この場面に返信", secondScene).props.onPress(); screen.render();
  screen.input("返信").onChangeText("場面を見返してから返信します。"); screen.render();
  screen.find((node) => node.props.title === "場面を再生", secondScene).props.onPress(); screen.render();
  const player = screen.find((node) => node.type === "TacticalClipPlayer");
  assert.equal(player.props.notePlaybackState.clipKey, JSON.stringify(["b", "tag"]));
  assert.equal(player.props.notePlaybackState.positionSeconds, 5);
  player.props.onClose(); screen.render(); screen.flushFrames();
  assert.equal(screen.input("返信").value, "場面を見返してから返信します。");
  assert.equal(restored.at(-1), 132);
  screen.props.playerConversationsEnabled = false; screen.render();
  assert.equal(screen.button("返信を送る").disabled, true);
  assert.equal(screen.input("返信").editable, false);
  assert.equal(screen.input("返信").value, "場面を見返してから返信します。");
  screen.props.playerConversationsEnabled = true; screen.render();
  await screen.button("返信を送る").onPress();
  assert.equal(calls[0].args.clipIndex, 1);
  assert.equal(calls[0].args.text, "場面を見返してから返信します。");
  screen.unmount();
});

test("an open conversation list hides private previews when the peer leaves the team", async () => {
  const screen = mount("ConversationList", { teamId: "team", profiles, role: "member", navigation: {} }, {
    listTacticalConversations: async () => ({ items: [
      { id: "question", peerUid: "teacher", heading: "質問の見出し", latestReplyPreview: "返信の抜粋" },
      { id: "second", peerUid: "captain", heading: "別の会話" },
    ], nextCursor: null }),
  });
  await new Promise(setImmediate); screen.render();
  const includes = (value) => Boolean(screen.find((node) => node.children.includes(value)));
  assert.equal(includes("質問の見出し"), true);
  assert.equal(includes("返信の抜粋"), true);
  screen.props.profiles = { player: profiles.player, captain: profiles.captain };
  screen.render();
  assert.equal(includes("質問の見出し"), false);
  assert.equal(includes("返信の抜粋"), false);
  assert.equal(includes("別の会話"), true);
  screen.unmount();
});

test("the assigned teacher can complete the question from its heading after one save", async () => {
  let receive, finish;
  const calls = [];
  const data = { id: "question", authorUid: "player", recipientUid: "teacher", kind: "teacher",
    description: "質問", clips: [scene("a")], latestSequence: 2, authorReadThrough: 1, recipientReadThrough: 0 };
  const screen = mount("Conversation", { teamId: "team", uid: "teacher", profiles, opened: { id: data.id }, navigation: {} }, {
    subscribeTacticalConversation: (_team, _id, next) => { receive = next; return () => {}; },
    readInitialConversationHistory: async () => ({ items: [], anchor: 1, through: 0 }),
    completeTacticalConversation: (...args) => { calls.push(args); return new Promise((resolve) => { finish = resolve; }); },
  });
  receive(data); screen.render(); await new Promise(setImmediate); screen.render();
  const heading = screen.find((node) => node.children?.some((child) => child?.children?.includes("の質問")) &&
    node.children?.some((child) => child?.props?.title === "対応完了"));
  assert.ok(heading);
  const press = screen.button("対応完了").onPress;
  const pending = press();
  await press(); screen.render();
  assert.deepEqual(calls, [["team", "question", 2]]);
  assert.equal(screen.button("更新中…").disabled, true);
  receive({ ...data, teacherCompletedAt: {} });
  finish(); await pending; screen.render();
  assert.ok(screen.find((node) => node.type === "Text" && node.children.includes("対応完了")));
  assert.equal(screen.button("対応完了"), undefined);
  receive({ ...data, latestSequence: 3 }); screen.render();
  assert.ok(screen.button("対応完了"));
  screen.props.uid = "player"; screen.render();
  assert.equal(screen.button("対応完了"), undefined);
  screen.unmount();
});

test("the teacher can switch between all, unanswered and completed questions", async () => {
  const pending = { id: "pending", peerUid: "player", heading: "未返信の質問", awaitingTeacherReply: true };
  const completed = { id: "completed", peerUid: "captain", heading: "完了した質問", completed: true };
  const calls = [];
  const screen = mount("ConversationList", { teamId: "team", profiles, role: "admin", navigation: {} }, {
    listTacticalConversations: async (_team, { completedOnly, unansweredOnly }) => {
      calls.push([completedOnly, unansweredOnly]);
      return { items: completedOnly ? [completed] : unansweredOnly ? [pending] : [pending, completed], nextCursor: null };
    },
  });
  const settle = async () => { await new Promise(setImmediate); screen.render(); };
  const shown = (title) => Boolean(screen.find((node) => node.children.includes(title)));
  await settle();
  screen.button("対応完了").onPress(); screen.render(); await settle();
  assert.equal(screen.button("対応完了").selected, true);
  assert.equal(shown("完了した質問"), true);
  assert.equal(shown("未返信の質問"), false);
  screen.button("未返信").onPress(); screen.render(); await settle();
  assert.equal(shown("完了した質問"), false);
  assert.equal(shown("未返信の質問"), true);
  assert.deepEqual(calls, [[false, false], [true, false], [false, true]]);
  screen.unmount();
});

test("a visible question retries an interrupted read update without reopening the conversation", async () => {
  let receive;
  const attempts = [];
  const data = { id: "question", authorUid: "player", recipientUid: "teacher", kind: "teacher",
    description: "質問", clips: [scene("a")], latestSequence: 1, authorReadThrough: 1, recipientReadThrough: 0 };
  const screen = mount("Conversation", { teamId: "team", uid: "teacher", profiles, opened: { id: data.id }, navigation: {} }, {
    subscribeTacticalConversation: (_team, _id, next) => { receive = next; return () => {}; },
    readInitialConversationHistory: async () => ({ items: [], anchor: 1, through: 0 }),
    async markTacticalConversationRead(_team, _id, throughSequence) {
      attempts.push(throughSequence);
      if (attempts.length === 1) throw Object.assign(new Error("temporary"), { code: "functions/unavailable" });
      return { readThrough: throughSequence };
    },
  });
  receive(data); screen.render(); await new Promise(setImmediate); screen.render();
  const scroll = screen.find((node) => node.type === "ScrollView" && node.props.ref);
  scroll.props.ref.current = { scrollTo() {} };
  scroll.props.onLayout({ nativeEvent: { layout: { height: 500 } } });
  screen.find((node) => node.type === "View" && node.props.onLayout).props.onLayout({ nativeEvent: { layout: { y: 14 } } });
  screen.flushFrames();
  await screen.runTimer(300);
  await screen.runTimer(1000);
  assert.deepEqual(attempts, [1, 1]);
  screen.unmount();
});
