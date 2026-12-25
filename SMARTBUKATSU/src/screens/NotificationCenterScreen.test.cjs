const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { transformSync } = require("@babel/core");

// Render the screen's elements with synthetic hooks, without a device or Firebase.
const code = transformSync(fs.readFileSync(require.resolve("./NotificationCenterScreen.js"), "utf8"), {
  configFile: false, babelrc: false,
  plugins: ["@babel/plugin-transform-react-jsx", "@babel/plugin-transform-modules-commonjs"],
}).code;

function screen() {
  const state = [], calls = [], dialogs = [];
  let index, back, nodes;
  const context = {
    notifications: [{ id: "one" }, { id: "two" }, { id: "old", readAt: 123 }],
    unreadTotal: 3, preferencesReady: true, preferences: { masterEnabled: true },
    startNotificationList() {},
    async readNotifications(ids) { calls.push(ids); return ids?.length ?? 3; },
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useCallback: (fn, deps) => Object.assign(fn, { deps }), useEffect() {},
    useState(initial) {
      const key = index++;
      if (!(key in state)) state[key] = initial;
      return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
    },
    useRef(initial) { return React.useState({ current: initial })[0]; },
  };
  const dependencies = {
    react: React,
    "@react-navigation/native": { useFocusEffect(fn) {
      const previous = React.useRef(null);
      if (!previous.current || fn.deps.some((dep, i) => previous.current[i] !== dep)) fn();
      previous.current = fn.deps;
    } },
    "react-native-safe-area-context": { SafeAreaView: "SafeAreaView" },
    "react-native": {
      Platform: { OS: "android" }, StyleSheet: { create: value => value },
      BackHandler: { addEventListener: (_, fn) => { back = fn; } },
      Alert: { alert: (...args) => dialogs.push(args) },
      TouchableOpacity: "button",
    },
    "../NotificationContext": { useNotifications: () => context },
    "../notifications/notificationConfig": { getNotificationCategory: () => ({}) },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => dependencies[name] });
  const flatten = node => Array.isArray(node) ? node.flatMap(flatten)
    : node?.children ? [node, ...flatten(node.children)] : [node];
  function render() {
    index = 0;
    nodes = flatten(exports.default({ navigation: {} })).filter(node => node?.type === "button");
  }
  render();
  return { context, render, calls, dialogs, back: () => back(),
    button: label => nodes.find(node => flatten(node).includes(label))?.props,
    card: i => nodes.filter(node => node.props.accessibilityRole === "checkbox")[i].props };
}

test("all requires confirmation and zero unread disables both controls", async () => {
  const ui = screen();
  ui.button("すべて既読").onPress();
  assert.equal(ui.calls.length, 0);
  await ui.dialogs[0][2][1].onPress();
  assert.deepEqual(ui.calls, [null]);
  ui.context.unreadTotal = 0;
  ui.render();
  assert.ok(ui.button("すべて既読").disabled);
  assert.ok(ui.button("選択").disabled);
});

test("selection survives loading, skips read cards, toggles all and sends only checked IDs", async () => {
  const ui = screen();
  ui.button("選択").onPress();
  ui.render();
  assert.ok(ui.card(2).disabled);
  assert.equal(ui.button("削除"), undefined);
  ui.button("全選択").onPress();
  ui.render();
  ui.button("全解除").onPress();
  ui.render();
  assert.ok(ui.button("選択した0件を既読").disabled);
  ui.card(1).onPress();
  const original = ui.context.notifications;
  ui.context.notifications = [];
  ui.context.notificationListLoading = true;
  ui.render();
  ui.context.notifications = [...original, { id: "more" }];
  ui.context.notificationListLoading = false;
  ui.render();
  assert.ok(ui.card(1).accessibilityState.checked);
  await ui.button("選択した1件を既読").onPress();
  assert.deepEqual(Array.from(ui.calls[0]), ["two"]);
  assert.equal(ui.dialogs.length, 0);
});

test("Android back cancels without opening or marking a card", () => {
  const ui = screen();
  ui.button("選択").onPress();
  ui.render();
  ui.card(0).onPress();
  assert.equal(ui.back(), true);
  ui.render();
  assert.ok(ui.button("選択"));
  assert.equal(ui.calls.length, 0);
});
