const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("../../scripts/calendarWeekStartTestHarness.cjs");

function setup(os, { linked = [], enabled = true, native = true, androidApple = false, capture = false,
  captureFlag = capture, captureEmulator = true, mockChoice = 1, applicationId = "com.sharprise.smartbukatsu.dev" } = {}) {
  const events = [];
  const current = { uid: "account", email: "user@synthetic.invalid", providerData: linked.map(providerId => ({ providerId })),
    async getIdToken(force) { events.push(["token", force]); } };
  const auth = { currentUser: linked.length ? current : null, ...(captureEmulator ? {
    app: { options: { projectId: "demo-smartbukatsu-capture" } },
    emulatorConfig: { host: "127.0.0.1", port: 9098, protocol: "http" },
  } : {}) };
  const state = { google: { type: "success", data: { idToken: "synthetic-google" } }, reauthUser: current };
  const service = load("src/services/socialAuth.js", {
    "expo-constants": { expoConfig: { extra: { captureSocialAuth: captureFlag, socialAuth: { enabled, googleWebClientId: "web", googleIosClientId: "ios",
      androidAppleReturnUri: androidApple ? "smartbukatsu-dev://apple-auth" : undefined } } } },
    "expo-application": { applicationId },
    "expo-modules-core": { requireOptionalNativeModule: () => native },
    "react-native": { Platform: { OS: os }, TurboModuleRegistry: { get: () => native },
      Alert: { alert: (_title, _message, actions) => actions[mockChoice].onPress() } },
    "../firebase": { auth, isCaptureEnvironment: capture },
    "../config/captureSocialAuth": require("../config/captureSocialAuth"),
    "firebase/auth": {
      EmailAuthProvider: { credential: () => ({ provider: "password" }) },
      GoogleAuthProvider: { credential: idToken => ({ provider: "google.com", idToken }) },
      OAuthProvider: class { constructor(provider) { this.provider = provider; } credential(input) { return { provider: this.provider, ...input }; } },
      signInWithCredential: async (session, proof) => { events.push(["signIn", proof]); session.currentUser = current; return { user: current }; },
      reauthenticateWithCredential: async (user, proof) => { assert.equal(user, current); events.push(["reauth", proof]); return { user: state.reauthUser }; },
      linkWithCredential: async (user, proof) => {
        assert.equal(user, current);
        events.push(["link", proof]);
        if (state.linkError) throw state.linkError;
        user.providerData.push({ providerId: proof.provider });
        return { user };
      },
    },
    "@react-native-google-signin/google-signin": { GoogleSignin: {
      configure(options) { events.push(["googleConfigure", options]); },
      async hasPlayServices() {},
      async signOut() { events.push(["googleForgetSelection"]); },
      async signIn() { return state.google; },
    } },
    "expo-crypto": { CryptoDigestAlgorithm: { SHA256: "SHA256" },
      randomUUID: (() => { let n = 0; return () => `synthetic-random-${++n}`; })(),
      digestStringAsync: async (algorithm, nonce) => `${algorithm}:${nonce}` },
    "expo-apple-authentication": { AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
      async signInAsync(options) {
        events.push(["apple", options]);
        return { state: state.badState ? "changed" : options.state, identityToken: "synthetic-apple",
          authorizationCode: "synthetic-authorization", fullName: { givenName: "Test", familyName: "User" } };
      } },
    "./androidAppleSignIn": { requestAndroidAppleCredential: async (uri, user) => {
      assert.equal(uri, "smartbukatsu-dev://apple-auth");
      assert.equal(user, auth.currentUser);
      return { identityToken: "synthetic-apple", rawNonce: "synthetic-raw-nonce", code: "synthetic-authorization" };
    } },
  });
  return { ...service, current, auth, state, events };
}

test("Google exchanges minimal credentials and allows account selection on both OSes", async () => {
  for (const os of ["android", "ios"]) {
    const a = setup(os);
    assert.equal((await a.signInWithSocialMethod(a.GOOGLE)).uid, "account");
    assert.equal(a.auth.currentUser, a.current);
    assert.deepEqual(a.events.map(event => event[0]), ["googleConfigure", "googleForgetSelection", "signIn"]);
    assert.deepEqual(Object.keys(a.events[0][1]).sort(), ["iosClientId", "webClientId"]);
  }
  assert.equal(setup("ios", { enabled: false }).availableSocialMethods().length, 0);
  assert.equal(setup("ios", { native: false }).availableSocialMethods().length, 0);
  assert.equal(setup("ios", { linked: ["password"], enabled: false }).reauthenticationMethods({ providerData: [{ providerId: "password" }] })[0], "password");
});

test("Apple uses a hashed nonce and rejects an unexpected state before touching Firebase", async () => {
  const a = setup("ios");
  a.state.badState = true;
  await assert.rejects(a.signInWithSocialMethod(a.APPLE), { code: "social-auth/invalid-response" });
  assert.equal(a.auth.currentUser, null);
  a.state.badState = false;
  const result = await a.signInWithSocialMethod(a.APPLE);
  assert.equal(result.suggestedName, "User Test");
  const [, options] = a.events.at(-2);
  const [, credential] = a.events.at(-1);
  assert.equal(options.nonce, `SHA256:${credential.rawNonce}`);
  assert.notEqual(options.state, credential.rawNonce);
  assert.notEqual(a.events[0][1].state, options.state);
});

test("linking reauthenticates the current UID and keeps it after successful linking or a provider conflict", async () => {
  const a = setup("ios", { linked: ["password"] });
  a.state.linkError = { code: "auth/credential-already-in-use" };
  await assert.rejects(a.linkSocialMethod(a.current, a.GOOGLE, a.PASSWORD, "synthetic-password"), { code: "auth/credential-already-in-use" });
  assert.equal(a.auth.currentUser, a.current);
  assert.deepEqual(a.current.providerData, [{ providerId: "password" }]);
  assert.deepEqual(a.events.map(event => event[0]), ["reauth", "token", "googleConfigure", "googleForgetSelection", "link"]);
  a.state.linkError = null;
  assert.equal(await a.linkSocialMethod(a.current, a.GOOGLE, a.PASSWORD, "synthetic-password"), true);
  assert.equal(a.current.uid, "account");
  assert.equal(a.hasAuthMethod(a.current, a.GOOGLE), true);
  await assert.rejects(a.linkSocialMethod(a.current, a.APPLE, a.GOOGLE, "", false), { code: "social-auth/consent-required" });
});

test("cancellation, a different reauthenticated UID or account switch cannot link or authorize deletion", async () => {
  const a = setup("android", { linked: ["google.com"] });
  a.state.google = { type: "cancelled" };
  assert.equal(await a.reauthenticateAccount(a.current, a.GOOGLE), null);
  a.state.google = { type: "success", data: { idToken: "synthetic" } };
  a.state.reauthUser = { uid: "other" };
  await assert.rejects(a.reauthenticateAccount(a.current, a.GOOGLE), { code: "auth/user-mismatch" });
  a.state.reauthUser = a.current;
  await a.reauthenticateAccount(a.current, a.GOOGLE);
  a.current.getIdToken = async () => { a.auth.currentUser = { uid: "other" }; };
  await assert.rejects(a.reauthenticateAccount(a.current, a.GOOGLE), { code: "auth/user-mismatch" });
  assert.equal(a.events.some(event => event[0] === "link" || event[0] === "signIn"), false);
  assert.equal(a.availableSocialMethods().includes(a.APPLE), false);
});

test("iOS Apple reauthentication reports the native app identifier for account deletion", async () => {
  for (const applicationId of ["com.sharprise.smartbukatsu.dev", "com.sharprise.smartbukatsu"]) {
    const a = setup("ios", { linked: ["apple.com"], applicationId });
    const proof = await a.reauthenticateAccount(a.current, a.APPLE);
    assert.equal(proof.applePlatform, "ios");
    assert.equal(proof.appleIosClientId, applicationId);
    assert.equal(proof.appleAuthorizationCode, "synthetic-authorization");
  }
});

test("Android Apple uses the existing Firebase provider for sign-in, linking and reauthentication", async () => {
  const login = setup("android", { androidApple: true });
  assert.equal((await login.signInWithSocialMethod(login.APPLE)).uid, "account");
  assert.equal(login.events.at(-1)[1].provider, login.APPLE);
  const linked = setup("android", { androidApple: true, linked: ["password"] });
  assert.equal(await linked.linkSocialMethod(linked.current, linked.APPLE, linked.PASSWORD, "synthetic-password", true), true);
  assert.equal(linked.auth.currentUser, linked.current);
  const proof = await linked.reauthenticateAccount(linked.current, linked.APPLE);
  assert.equal(proof.applePlatform, "android");
  assert.equal(proof.appleAuthorizationCode, "synthetic-authorization");
});

test("Capture uses synthetic identities through Firebase without invoking Google or Apple native flows", async () => {
  const a = setup("android", { capture: true, enabled: false, native: false, mockChoice: 2 });
  assert.equal(a.captureSocialAuthEnabled, true);
  assert.equal((await a.signInWithSocialMethod(a.APPLE)).suggestedName, "AppleサンプルB");
  assert.equal(a.events.length, 1);
  assert.equal(a.events[0][0], "signIn");
  assert.equal(a.events[0][1].provider, a.APPLE);
  assert.equal(JSON.parse(a.events[0][1].idToken).sub, "capture-apple-private");
  const b = setup("android", { capture: true, enabled: false, native: false, linked: ["password"] });
  assert.equal(await b.linkSocialMethod(b.current, b.GOOGLE, b.PASSWORD, "synthetic-password"), true);
  assert.equal(b.auth.currentUser, b.current);
  assert.equal(JSON.parse(b.events.at(-1)[1].idToken).sub, "capture-google-a");
});

test("Capture cancellation and invalid scope never send a synthetic credential", async () => {
  const cancelled = setup("android", { capture: true, mockChoice: 0 });
  assert.equal(await cancelled.signInWithSocialMethod(cancelled.GOOGLE), false);
  assert.equal(cancelled.events.length, 0);
  const noEmulator = setup("android", { capture: true, captureEmulator: false });
  await assert.rejects(noEmulator.signInWithSocialMethod(noEmulator.APPLE), { code: "social-auth/capture-emulator-required" });
  assert.equal(noEmulator.events.length, 0);
  assert.equal(setup("android", { captureFlag: true, capture: false }).captureSocialAuthEnabled, false);
  assert.equal(setup("ios", { capture: true }).availableSocialMethods().length, 0);
  assert.equal(setup("android", { capture: true, captureFlag: false }).availableSocialMethods().length, 0);
});
