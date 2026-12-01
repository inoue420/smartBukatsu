import Constants from "expo-constants";
import * as Application from "expo-application";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Alert, Platform, TurboModuleRegistry } from "react-native";
import {
  EmailAuthProvider, GoogleAuthProvider, OAuthProvider, linkWithCredential,
  reauthenticateWithCredential, signInWithCredential,
} from "firebase/auth";
import { auth, isCaptureEnvironment } from "../firebase";

export const PASSWORD = "password";
export const GOOGLE = "google.com";
export const APPLE = "apple.com";
export const authMethodLabels = { [PASSWORD]: "メール・パスワード", [GOOGLE]: "Google", [APPLE]: "Apple" };
const settings = Constants.expoConfig?.extra?.socialAuth;
export const captureSocialAuthEnabled = Boolean(isCaptureEnvironment && Platform.OS === "android" &&
  Constants.expoConfig?.extra?.captureSocialAuth === true);
let activeProviderRequest = false;

function authError(code) {
  return Object.assign(new Error(code), { code });
}

export function hasAuthMethod(user, providerId) {
  return Boolean(user?.providerData?.some(provider => provider.providerId === providerId));
}

export function availableSocialMethods() {
  if (isCaptureEnvironment) return captureSocialAuthEnabled ? [GOOGLE, APPLE] : [];
  if (!settings?.enabled) return [];
  const methods = [];
  if (Platform.OS === "ios" && requireOptionalNativeModule("ExpoAppleAuthentication")) methods.push(APPLE);
  if (settings.googleWebClientId && (Platform.OS === "android" || (Platform.OS === "ios" && settings.googleIosClientId)) &&
      TurboModuleRegistry.get("RNGoogleSignin")) methods.push(GOOGLE);
  if (Platform.OS === "android" && settings.androidAppleReturnUri) methods.push(APPLE);
  return methods;
}

async function acquireCaptureCredential(method) {
  const { canUseCaptureSocialAuth, captureSocialIdentity, captureSocialLabels } = require("../config/captureSocialAuth");
  if (!canUseCaptureSocialAuth(auth)) throw authError("social-auth/capture-emulator-required");
  const index = await new Promise(resolve => Alert.alert(
    `${authMethodLabels[method]}のモック認証`,
    "ローカルの架空ユーザーを選んでください。",
    [{ text: "キャンセル", style: "cancel", onPress: () => resolve(null) },
      ...captureSocialLabels(method).map((text, index) => ({ text, onPress: () => resolve(index) }))],
    { cancelable: true, onDismiss: () => resolve(null) },
  ));
  if (index === null) return null;
  const { idToken, suggestedName } = captureSocialIdentity(method, index, auth);
  const credential = method === GOOGLE ? GoogleAuthProvider.credential(idToken) : new OAuthProvider(APPLE).credential({ idToken });
  return { credential, suggestedName };
}

export function reauthenticationMethods(user, requireApple = false) {
  const available = availableSocialMethods();
  if (requireApple) return available.includes(APPLE) && hasAuthMethod(user, APPLE) ? [APPLE] : [];
  return [PASSWORD, ...available].filter(method => hasAuthMethod(user, method));
}

async function acquireSocialCredential(method) {
  if (!availableSocialMethods().includes(method)) throw authError("social-auth/unavailable");
  if (activeProviderRequest) throw authError("social-auth/in-progress");
  activeProviderRequest = true;
  try {
    if (captureSocialAuthEnabled) return await acquireCaptureCredential(method);
    if (method === GOOGLE) {
      const { GoogleSignin } = require("@react-native-google-signin/google-signin");
      GoogleSignin.configure({ webClientId: settings.googleWebClientId, iosClientId: settings.googleIosClientId });
      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      // Clear the native provider's selection so the user can switch Google accounts.
      // Firebase's user and Google API consents are unaffected.
      await GoogleSignin.signOut();
      const response = await GoogleSignin.signIn();
      if (response.type === "cancelled") return null;
      if (!response.data?.idToken) throw authError("social-auth/missing-credential");
      return { credential: GoogleAuthProvider.credential(response.data.idToken) };
    }

    if (Platform.OS === "android") {
      const { requestAndroidAppleCredential } = require("./androidAppleSignIn");
      const proof = await requestAndroidAppleCredential(settings.androidAppleReturnUri, auth.currentUser);
      if (!proof) return null;
      const credential = new OAuthProvider(APPLE).credential({ idToken: proof.identityToken, rawNonce: proof.rawNonce });
      return { credential, appleAuthorizationCode: proof.code, applePlatform: "android", suggestedName: proof.suggestedName };
    }

    const apple = require("expo-apple-authentication");
    const { CryptoDigestAlgorithm, digestStringAsync, randomUUID } = require("expo-crypto");
    const state = randomUUID();
    const rawNonce = randomUUID();
    const response = await apple.signInAsync({
      state,
      nonce: await digestStringAsync(CryptoDigestAlgorithm.SHA256, rawNonce),
      requestedScopes: [apple.AppleAuthenticationScope.FULL_NAME, apple.AppleAuthenticationScope.EMAIL],
    });
    if (response.state !== state || !response.identityToken) throw authError("social-auth/invalid-response");
    const credential = new OAuthProvider(APPLE).credential({ idToken: response.identityToken, rawNonce });
    const suggestedName = [response.fullName?.familyName, response.fullName?.givenName].filter(Boolean).join(" ");
    return { credential, appleAuthorizationCode: response.authorizationCode, applePlatform: "ios",
      appleIosClientId: Application.applicationId, suggestedName };
  } catch (error) {
    if (error?.code === "ERR_REQUEST_CANCELED" || error?.code === "SIGN_IN_CANCELLED") return null;
    throw error;
  } finally {
    activeProviderRequest = false;
  }
}

function requireCurrentUser(user, resultUser = user) {
  if (!user || auth.currentUser !== user || resultUser?.uid !== user.uid) {
    throw authError("auth/user-mismatch");
  }
}

export async function signInWithSocialMethod(method) {
  if (auth.currentUser) throw authError("auth/user-mismatch");
  const result = await acquireSocialCredential(method);
  if (!result) return false;
  if (auth.currentUser) throw authError("auth/user-mismatch");
  const { user } = await signInWithCredential(auth, result.credential);
  requireCurrentUser(user);
  return { uid: user.uid, suggestedName: result.suggestedName };
}

export async function reauthenticateAccount(user, method, password) {
  requireCurrentUser(user);
  if (!hasAuthMethod(user, method)) throw authError("auth/user-mismatch");
  const passwordEmail = user.providerData.find(provider => provider.providerId === PASSWORD)?.email || user.email;
  const proof = method === PASSWORD
    ? { credential: EmailAuthProvider.credential(passwordEmail, password) }
    : await acquireSocialCredential(method);
  if (!proof) return null;
  requireCurrentUser(user);
  const result = await reauthenticateWithCredential(user, proof.credential);
  requireCurrentUser(user, result.user);
  await user.getIdToken(true);
  requireCurrentUser(user);
  return { appleAuthorizationCode: proof.appleAuthorizationCode, applePlatform: proof.applePlatform,
    ...(proof.appleIosClientId ? { appleIosClientId: proof.appleIosClientId } : {}) };
}

export async function linkSocialMethod(user, method, reauthMethod, password, consent) {
  requireCurrentUser(user);
  if (hasAuthMethod(user, method)) throw authError("auth/provider-already-linked");
  if ((method === APPLE || hasAuthMethod(user, APPLE)) && !consent) throw authError("social-auth/consent-required");
  if (!(await reauthenticateAccount(user, reauthMethod, password))) return false;
  const proof = await acquireSocialCredential(method);
  if (!proof) return false;
  requireCurrentUser(user);
  const result = await linkWithCredential(user, proof.credential);
  requireCurrentUser(user, result.user);
  return true;
}

export function socialAuthErrorMessage(error) {
  switch (error?.code) {
    case "auth/account-exists-with-different-credential":
    case "auth/credential-already-in-use":
    case "auth/email-already-in-use":
      return "選択した認証情報は別のアカウントで使われています。以前のログイン方法・アカウントでログインしてください。解決しない場合は運営へお問い合わせください。";
    case "auth/user-mismatch":
    case "auth/invalid-credential":
    case "auth/wrong-password":
      return "本人確認に失敗しました。現在のアカウントに連携済みの方法と認証情報を確認してください。";
    case "auth/network-request-failed":
      return "通信状態を確認して、もう一度お試しください。";
    case "social-auth/in-progress":
      return "認証処理が完了するまでお待ちください。";
    case "social-auth/capture-emulator-required":
      return "ローカルのAuth Emulatorに接続してからお試しください。";
    default:
      return "認証を完了できませんでした。学校・家庭で管理されているアカウントの場合は、利用が許可された方法を選ぶか、保護者・管理者にご相談ください。";
  }
}
