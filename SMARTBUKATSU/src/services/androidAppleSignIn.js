import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytesAsync } from "expo-crypto";
import { openAuthSessionAsync } from "expo-web-browser";
import { httpsCallable } from "firebase/functions";
import { auth, cloudFunctions } from "../firebase";

export async function requestAndroidAppleCredential(returnUri, expectedUser) {
  const randomValue = async () => Array.from(await getRandomBytesAsync(32), byte => byte.toString(16).padStart(2, "0")).join("");
  const checkUser = () => {
    if (auth.currentUser !== expectedUser) throw Object.assign(new Error("auth/user-mismatch"), { code: "auth/user-mismatch" });
  };
  const [rawNonce, verifier] = await Promise.all([randomValue(), randomValue()]);
  const [nonceHash, verifierHash] = await Promise.all([rawNonce, verifier].map(value => digestStringAsync(CryptoDigestAlgorithm.SHA256, value)));
  checkUser();
  const begin = httpsCallable(cloudFunctions, "beginAndroidAppleSignIn");
  const { data } = await begin({ nonceHash, verifierHash, returnUri });
  checkUser();
  if (typeof data?.state !== "string" || !data.authorizationUrl?.startsWith("https://appleid.apple.com/auth/authorize?")) {
    throw new Error("social-auth/invalid-response");
  }

  const result = await openAuthSessionAsync(data.authorizationUrl, returnUri);
  checkUser();
  if (result.type === "cancel" || result.type === "dismiss") return null;
  if (result.type !== "success") throw new Error("social-auth/browser-unavailable");
  if (result.url === `${returnUri}?result=cancelled`) return null;
  if (result.url !== returnUri) throw new Error("social-auth/invalid-response");

  const finish = httpsCallable(cloudFunctions, "finishAndroidAppleSignIn");
  const { data: proof } = await finish({ state: data.state, verifier });
  checkUser();
  if (!proof?.identityToken || !proof.code) throw new Error("social-auth/invalid-response");
  return { ...proof, rawNonce };
}
