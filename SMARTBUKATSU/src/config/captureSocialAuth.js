const { CAPTURE_PROJECT, CAPTURE_PORTS } = require("./captureEnvironment");

const identities = {
  "google.com": [
    { sub: "capture-google-a", name: "GoogleサンプルA", email: "google-a@capture.invalid", label: "Google A" },
    { sub: "capture-google-b", name: "GoogleサンプルB", email: "google-b@capture.invalid", label: "Google B" },
  ],
  "apple.com": [
    { sub: "capture-apple-public", name: "AppleサンプルA", email: "apple-a@capture.invalid", label: "実メール相当" },
    { sub: "capture-apple-private", name: "AppleサンプルB", email: "apple-b@relay.capture.invalid", label: "非公開メール相当" },
  ],
};

function canUseCaptureSocialAuth(auth) {
  const emulator = auth?.emulatorConfig;
  return auth?.app?.options?.projectId === CAPTURE_PROJECT && emulator?.host === "127.0.0.1" &&
    emulator?.port === CAPTURE_PORTS.auth && emulator?.protocol === "http";
}

function captureSocialIdentity(method, index, auth) {
  if (!canUseCaptureSocialAuth(auth)) throw new Error("モック認証にはローカルのAuth Emulatorが必要です。");
  const identity = identities[method]?.[index];
  if (!identity) throw new Error("架空ユーザーを選択してください。");
  const { sub, email, name } = identity;
  return { idToken: JSON.stringify({ sub, email, name, email_verified: true }), suggestedName: name };
}

const captureSocialLabels = method => identities[method]?.map(({ label }) => label) ?? [];

module.exports = { canUseCaptureSocialAuth, captureSocialIdentity, captureSocialLabels };
