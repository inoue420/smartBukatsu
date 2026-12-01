const assert = require("node:assert/strict");
const test = require("node:test");
const { CAPTURE_PROJECT, CAPTURE_PORTS } = require("../../src/config/captureEnvironment");

test("local Firebase creates, restores, links and reauthenticates Google and Apple mock identities", {
  skip: process.env.CAPTURE_VERIFY_SOCIAL_AUTH !== "1",
}, async () => {
  const endpoint = `127.0.0.1:${CAPTURE_PORTS.auth}`;
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, endpoint);
  assert.equal(process.env.GCLOUD_PROJECT, CAPTURE_PROJECT);
  const { initializeApp, deleteApp } = require("firebase/app");
  const { getAuth, connectAuthEmulator, GoogleAuthProvider, OAuthProvider, signInWithCredential, signOut,
    linkWithCredential, reauthenticateWithCredential } = require("firebase/auth");
  const { captureSocialIdentity } = require("../../src/config/captureSocialAuth");
  const app = initializeApp({ apiKey: "capture-emulator-only", projectId: CAPTURE_PROJECT }, "capture-social-auth-test");
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${endpoint}`, { disableWarnings: true });
  const apple = index => new OAuthProvider("apple.com").credential({ idToken: captureSocialIdentity("apple.com", index, auth).idToken });
  const google = index => GoogleAuthProvider.credential(captureSocialIdentity("google.com", index, auth).idToken);
  try {
    const appleUser = (await signInWithCredential(auth, apple(1))).user;
    assert.equal(appleUser.emailVerified, true);
    assert.equal(appleUser.providerData[0].providerId, "apple.com");
    await signOut(auth);
    const restored = (await signInWithCredential(auth, apple(1))).user;
    assert.equal(restored.uid, appleUser.uid);
    assert.equal((await reauthenticateWithCredential(restored, apple(1))).user.uid, restored.uid);

    await signOut(auth);
    const googleUser = (await signInWithCredential(auth, google(0))).user;
    assert.equal(googleUser.emailVerified, true);
    assert.notEqual(googleUser.uid, appleUser.uid);
    await assert.rejects(linkWithCredential(googleUser, apple(1)), { code: "auth/credential-already-in-use" });
    assert.equal(auth.currentUser.uid, googleUser.uid);
    assert.equal((await linkWithCredential(googleUser, apple(0))).user.uid, googleUser.uid);
    await signOut(auth);
    assert.equal((await signInWithCredential(auth, apple(0))).user.uid, googleUser.uid);
    assert.equal((await reauthenticateWithCredential(auth.currentUser, google(0))).user.uid, googleUser.uid);
  } finally {
    await signOut(auth);
    await deleteApp(app);
  }
});
