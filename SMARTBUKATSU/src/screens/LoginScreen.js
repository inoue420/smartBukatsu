import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Modal, // ★ 追加：ポップアップ表示用
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "../AuthContext";
import { useTeamInvitation } from "../hooks/useTeamInvitation";
import {
  CUSTOM_SPORT_OPTIONS,
  SPORT_CATEGORIES,
  getSportsForCategory,
} from "../constants/sportsCategories";
import { MINIMUM_USER_AGE } from "../legal";
import RegistrationConsentFields from "../components/RegistrationConsentFields";
import { APPLE, GOOGLE, authMethodLabels, availableSocialMethods, captureSocialAuthEnabled, signInWithSocialMethod, socialAuthErrorMessage } from "../services/socialAuth";

const LoginScreen = () => {
  const { signIn, signUp, resetPassword, setNameSuggestion } = useAuth();
  const { pendingInvitation, clearInvitation, storageError } = useTeamInvitation();
  const [isEmailOpen, setIsEmailOpen] = useState(false);
  const [isLogin, setIsLogin] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const authBusy = useRef(false);
  const socialMethods = availableSocialMethods();

  // 共通の入力項目
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // 新規登録用の入力項目
  const [userName, setUserName] = useState("");
  const [role, setRole] = useState(null);
  const [teamName, setTeamName] = useState(""); // 管理者用
  const [sportCategory, setSportCategory] = useState("");
  const [sportName, setSportName] = useState("");
  const [customSportName, setCustomSportName] = useState("");
  const [inviteCode, setInviteCode] = useState(""); // 部員用
  const [eligibilityConfirmed, setEligibilityConfirmed] = useState(false);
  const [legalAccepted, setLegalAccepted] = useState(false);

  useEffect(() => {
    if (!pendingInvitation) return;
    setInviteCode(pendingInvitation.code);
  }, [pendingInvitation?.id]);

  // ★ 追加：パスワードリセット用の状態
  const [isResetModalVisible, setIsResetModalVisible] = useState(false);
  const [resetEmail, setResetEmail] = useState("");

  const handleAuth = async () => {
    if (authBusy.current || (!isLogin && role === null)) return;
    const submittedInviteCode = inviteCode.trim();
    // 1. バリデーション（入力チェック）
    if (!email || !password) {
      return Alert.alert(
        "エラー",
        "メールアドレスとパスワードを入力してください。",
      );
    }

    if (!isLogin) {
      if (!userName.trim()) {
        return Alert.alert("エラー", "お名前（表示名）を入力してください。");
      }
      if (role === "admin" && !teamName.trim()) {
        return Alert.alert("エラー", "作成するチーム名を入力してください。");
      }
      if (role === "admin" && (!sportCategory || !sportName)) {
        return Alert.alert("エラー", "スポーツの分類と競技を選択してください。");
      }
      if (
        role === "admin" &&
        CUSTOM_SPORT_OPTIONS.has(sportName) &&
        !customSportName.trim()
      ) {
        return Alert.alert("エラー", "競技名を入力してください。");
      }
      if (role === "member" && !submittedInviteCode) {
        return Alert.alert("エラー", "招待コードを入力してください。");
      }
      if (!eligibilityConfirmed) {
        return Alert.alert(
          "年齢・同意条件の確認",
          `${MINIMUM_USER_AGE}歳以上であることと、18歳未満の場合の同意条件を確認してください。`,
        );
      }
      if (!legalAccepted) {
        return Alert.alert(
          "利用条件の確認",
          "利用規約とプライバシーポリシーを確認し、同意してください。",
        );
      }
    }

    authBusy.current = true;
    setIsLoading(true);
    try {
      if (isLogin) {
        // === ログイン処理 ===
        await signIn(email, password);
      } else {
        // === 新規登録処理（1ページ完結） ===
        await signUp(
          email,
          password,
          {
            role,
            userName: userName.trim(),
            teamName: teamName.trim(),
            sport: {
              category: sportCategory,
              name: sportName,
              customName: customSportName.trim(),
            },
            inviteCode: submittedInviteCode,
            legalConsent: {
              minimumAgeConfirmed: true,
              minorConsentRequirementAcknowledged: true,
              termsAccepted: true,
              privacyPolicyAcknowledged: true,
            },
            invitationId: role === "member" && pendingInvitation?.code === submittedInviteCode
              ? pendingInvitation.id : "",
          },
        );

        Alert.alert(
          "確認メールを送信しました",
          "メール内のリンクを開いてメールアドレスを確認してください。",
        );
      }
    } catch (error) {
      let errorMsg = "エラーが発生しました。";
      if (
        error.message.includes("invalid-credential") ||
        error.message.includes("invalid-email")
      ) {
        errorMsg = "メールアドレスまたはパスワードが間違っています。";
      } else if (error.message.includes("email-already-in-use")) {
        errorMsg = "このメールアドレスは既に登録されています。既存アカウントでログイン後、ホーム上部のチーム名から新しいチームを追加してください。";
      } else if (error.message.includes("weak-password")) {
        errorMsg = "パスワードは6文字以上で入力してください。";
      } else if (error.message.includes("無効な招待コード")) {
        errorMsg = "招待コードが間違っているか、無効になっています。";
      }
      Alert.alert("エラー", errorMsg);
    } finally {
      authBusy.current = false;
      setIsLoading(false);
    }
  };

  const handleSocialAuth = async method => {
    if (authBusy.current) return;
    authBusy.current = true;
    setIsLoading(true);
    try {
      const result = await signInWithSocialMethod(method);
      if (result?.suggestedName) setNameSuggestion(result);
    } catch (error) {
      Alert.alert("ログインできませんでした", socialAuthErrorMessage(error));
    } finally {
      authBusy.current = false;
      setIsLoading(false);
    }
  };

  // ★ 追加：パスワードリセットの送信処理
  const handlePasswordReset = async () => {
    if (!resetEmail.trim()) {
      return Alert.alert("エラー", "メールアドレスを入力してください。");
    }

    try {
      await resetPassword(resetEmail);
      Alert.alert(
        "メール送信完了",
        "パスワード再設定用のメールを送信しました。\nメール内のリンクから新しいパスワードを設定してください。",
      );
      setIsResetModalVisible(false);
      setResetEmail("");
    } catch (error) {
      let errorMsg =
        "メールの送信に失敗しました。時間をおいて再度お試しください。";
      if (error.code === "auth/user-not-found") {
        errorMsg = "このメールアドレスは登録されていません。";
      } else if (error.code === "auth/invalid-email") {
        errorMsg = "メールアドレスの形式が正しくありません。";
      }
      Alert.alert("エラー", errorMsg);
    }
  };

  const resetForm = () => {
    setEmail("");
    setPassword("");
    setUserName("");
    setRole(null);
    setTeamName("");
    setSportCategory("");
    setSportName("");
    setCustomSportName("");
    setInviteCode(pendingInvitation?.code || "");
    setEligibilityConfirmed(false);
    setLegalAccepted(false);
  };

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.keyboardView}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card}>
            <Text style={styles.appTitle}>スマート部活 📱</Text>

            {pendingInvitation && (
              <View style={{ marginBottom: 18 }}>
                <Text style={styles.label}>招待コードを受け取りました：{pendingInvitation.code}</Text>
                <Text>画面に表示されているGoogle・Apple・メールのどの方法でも、この招待で参加できます。メールで新規登録する方は「メールアドレスで続ける」を開き、「部員として参加」を選んでください。</Text>
                {storageError && <Text>端末へ保存できませんでした。アプリを閉じた場合は、招待リンクをもう一度押してください。</Text>}
                <TouchableOpacity disabled={isLoading} onPress={() => {
                  if (clearInvitation(pendingInvitation.id)) setInviteCode("");
                }}>
                  <Text style={[styles.label, { marginTop: 10 }]}>この招待を取り消す</Text>
                </TouchableOpacity>
              </View>
            )}

            {socialMethods.length > 0 && (
              <View style={styles.socialMethods}>
                <Text style={styles.socialHint}>{captureSocialAuthEnabled ? "ローカル検証用のモック認証" : "以前利用していた方は、以前と同じログイン方法・アカウントを選択してください。"}</Text>
                {socialMethods.map(method => {
                  if (captureSocialAuthEnabled) {
                    return <TouchableOpacity key={method} accessibilityRole="button" disabled={isLoading}
                      onPress={() => handleSocialAuth(method)} style={styles.mockAuthButton}>
                      <Text style={styles.mockAuthLabel}>{authMethodLabels[method]}のモックで続ける</Text>
                    </TouchableOpacity>;
                  }
                  if (method === APPLE && Platform.OS === "android") {
                    return <TouchableOpacity key={method} accessibilityRole="button" accessibilityLabel="Appleで続ける"
                      disabled={isLoading} onPress={() => handleSocialAuth(method)} style={{ opacity: isLoading ? 0.6 : 1 }}>
                      <Image style={styles.appleButton} resizeMode="contain" source={require("../../assets/apple-continue-ja.png")} />
                    </TouchableOpacity>;
                  }
                  if (method === APPLE) {
                    const { AppleAuthenticationButton, AppleAuthenticationButtonStyle, AppleAuthenticationButtonType } = require("expo-apple-authentication");
                    return <AppleAuthenticationButton key={method} style={styles.appleButton}
                      buttonStyle={AppleAuthenticationButtonStyle.BLACK} buttonType={AppleAuthenticationButtonType.CONTINUE}
                      cornerRadius={6} onPress={() => handleSocialAuth(method)} />;
                  }
                  const { GoogleSigninButton } = require("@react-native-google-signin/google-signin");
                  return <GoogleSigninButton key={GOOGLE} size={GoogleSigninButton.Size.Wide} disabled={isLoading}
                    style={styles.googleButton} onPress={() => handleSocialAuth(method)} />;
                })}
              </View>
            )}

            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="メールアドレスで続ける"
              accessibilityState={{ expanded: isEmailOpen, disabled: isLoading }}
              disabled={isLoading}
              onPress={() => setIsEmailOpen(open => !open)}
              style={styles.emailToggle}
            >
              <Text style={styles.emailToggleText}>
                メールアドレスで続ける {isEmailOpen ? "▴" : "▾"}
              </Text>
            </TouchableOpacity>

            {isEmailOpen && (
              <>
                {/* タブ切り替え */}
                <View style={styles.tabContainer}>
                  <TouchableOpacity
                    style={[styles.tabButton, isLogin && styles.tabButtonActive]}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isLogin }}
                    onPress={() => {
                      setIsLogin(true);
                      resetForm();
                    }}
                  >
                    <Text style={[styles.tabText, isLogin && styles.tabTextActive]}>
                      ログイン
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.tabButton, !isLogin && styles.tabButtonActive]}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: !isLogin }}
                    onPress={() => {
                      setIsLogin(false);
                      resetForm();
                    }}
                  >
                    <Text
                      style={[styles.tabText, !isLogin && styles.tabTextActive]}
                    >
                      新規登録
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* ====== 新規登録のみ表示するエリア ====== */}
                {!isLogin && (
                  <View style={styles.signupSection}>
                    <Text style={styles.label}>役割を選択</Text>
                    <View style={styles.roleToggleContainer}>
                      <TouchableOpacity
                        style={[
                          styles.roleBtn,
                          role === "member" && styles.roleBtnActive,
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: role === "member" }}
                        onPress={() => setRole("member")}
                      >
                        <Text
                          style={[
                            styles.roleBtnText,
                            role === "member" && { color: "#fff" },
                          ]}
                        >
                          👤 部員として参加
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          styles.roleBtn,
                          role === "admin" && styles.roleBtnActive,
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: role === "admin" }}
                        onPress={() => setRole("admin")}
                      >
                        <Text
                          style={[
                            styles.roleBtnText,
                            role === "admin" && { color: "#fff" },
                          ]}
                        >
                          👑 管理者として作成
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {role !== null && (
                      <>
                        <Text style={styles.label}>お名前 (表示名)</Text>
                        <TextInput
                          style={styles.input}
                          placeholder="例: 山田 太郎"
                          value={userName}
                          onChangeText={setUserName}
                        />

                        {role === "admin" ? (
                          <>
                            <Text style={styles.label}>新しく作成するチーム名</Text>
                            <TextInput
                              style={styles.input}
                              placeholder="例: ○○高校 男子バレー部"
                              value={teamName}
                              onChangeText={setTeamName}
                            />
                            <Text style={styles.label}>スポーツカテゴリ</Text>
                            <View style={styles.choiceWrap}>
                              {SPORT_CATEGORIES.map((category) => (
                                <TouchableOpacity
                                  key={category.id}
                                  style={[
                                    styles.choiceBtn,
                                    sportCategory === category.id &&
                                      styles.choiceBtnActive,
                                  ]}
                                  onPress={() => {
                                    setSportCategory(category.id);
                                    setSportName("");
                                    setCustomSportName("");
                                  }}
                                >
                                  <Text
                                    style={[
                                      styles.choiceText,
                                      sportCategory === category.id &&
                                        styles.choiceTextActive,
                                    ]}
                                  >
                                    {category.label}
                                  </Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                            {sportCategory && (
                              <>
                                <Text style={styles.label}>競技</Text>
                                <View style={styles.choiceWrap}>
                                  {getSportsForCategory(sportCategory).map((sport) => (
                                    <TouchableOpacity
                                      key={sport}
                                      style={[
                                        styles.choiceBtn,
                                        sportName === sport && styles.choiceBtnActive,
                                      ]}
                                      onPress={() => {
                                        setSportName(sport);
                                        setCustomSportName("");
                                      }}
                                    >
                                      <Text
                                        style={[
                                          styles.choiceText,
                                          sportName === sport &&
                                            styles.choiceTextActive,
                                        ]}
                                      >
                                        {sport}
                                      </Text>
                                    </TouchableOpacity>
                                  ))}
                                </View>
                              </>
                            )}
                            {CUSTOM_SPORT_OPTIONS.has(sportName) && (
                              <TextInput
                                style={styles.input}
                                placeholder="競技名を入力"
                                value={customSportName}
                                onChangeText={setCustomSportName}
                              />
                            )}
                          </>
                        ) : (
                          <>
                            <Text style={styles.label}>チームの招待コード</Text>
                            <TextInput
                              style={styles.input}
                              placeholder="例: aB3xY7（大文字・小文字を区別）"
                              value={inviteCode}
                              onChangeText={setInviteCode}
                              autoCapitalize="none"
                              autoCorrect={false}
                            />
                          </>
                        )}
                      </>
                    )}
                  </View>
                )}

                {/* ====== 共通エリア (ログイン / 新規登録) ====== */}
                {(isLogin || role !== null) && (
                  <>
                    <Text style={styles.label}>メールアドレス</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="email@example.com"
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete={isLogin ? "username" : "email"}
                      textContentType={isLogin ? "username" : "emailAddress"}
                      importantForAutofill="yes"
                    />

                    <Text style={styles.label}>
                      パスワード {!isLogin && "(6文字以上)"}
                    </Text>
                    <TextInput
                      style={styles.input}
                      placeholder="パスワード"
                      value={password}
                      onChangeText={setPassword}
                      secureTextEntry
                      autoComplete={isLogin ? "current-password" : "new-password"}
                      textContentType={isLogin ? "password" : "newPassword"}
                      passwordRules={isLogin ? undefined : "minlength: 6;"}
                      importantForAutofill="yes"
                    />

                    {!isLogin && (
                      <RegistrationConsentFields
                        eligibilityConfirmed={eligibilityConfirmed}
                        setEligibilityConfirmed={setEligibilityConfirmed}
                        legalAccepted={legalAccepted}
                        setLegalAccepted={setLegalAccepted}
                      />
                    )}

                    {!isLoading && (
                      <TouchableOpacity
                        style={styles.submitButton}
                        onPress={handleAuth}
                      >
                        <Text style={styles.submitButtonText}>
                          {isLogin ? "ログイン" : "登録して始める"}
                        </Text>
                      </TouchableOpacity>
                    )}

                    {/* ★ 追加：パスワードを忘れた場合のリンク（ログイン時のみ表示） */}
                    {isLogin && !isLoading && (
                      <TouchableOpacity
                        style={{ marginTop: 20, alignItems: "center" }}
                        onPress={() => {
                          setResetEmail(email); // 入力途中のメールアドレスがあれば引き継ぐ
                          setIsResetModalVisible(true);
                        }}
                      >
                        <Text
                          style={{ color: "#27ae60", fontWeight: "bold", fontSize: 13 }}
                        >
                          パスワードを忘れた方はこちら
                        </Text>
                      </TouchableOpacity>
                    )}
                  </>
                )}
              </>
            )}
            {isLoading && (
              <ActivityIndicator
                size="large"
                color="#27ae60"
                style={{ marginTop: 20 }}
              />
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* ★ 追加：パスワードリセット用モーダル */}
      <Modal
        visible={isResetModalVisible}
        transparent={true}
        animationType="fade"
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>パスワードの再設定</Text>
            <Text style={styles.modalText}>
              登録したメールアドレスを入力してください。再設定用のリンクをお送りします。
            </Text>
            <TextInput
              style={styles.modalInput}
              placeholder="email@example.com"
              value={resetEmail}
              onChangeText={setResetEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              importantForAutofill="yes"
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => {
                  setIsResetModalVisible(false);
                  setResetEmail("");
                }}
              >
                <Text style={styles.modalCancelText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalSubmitBtn}
                onPress={handlePasswordReset}
              >
                <Text style={styles.modalSubmitText}>送信する</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  socialMethods: { gap: 8, marginBottom: 12, alignItems: "center" },
  mockAuthButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, borderWidth: 1, borderColor: "#b8c6bb", borderRadius: 8 },
  mockAuthLabel: { color: "#217842", fontWeight: "bold" },
  socialHint: { color: "#444", fontSize: 13, lineHeight: 19, textAlign: "center" },
  emailToggle: { minHeight: 44, justifyContent: "center", alignItems: "center", marginBottom: 12, borderWidth: 1, borderColor: "#b8c6bb", borderRadius: 8 },
  emailToggleText: { color: "#217842", fontWeight: "bold" },
  appleButton: { width: 230, maxWidth: "100%", height: 44 },
  googleButton: { width: 230, maxWidth: "100%", height: 48 },
  container: { flex: 1, backgroundColor: "#27ae60" },
  keyboardView: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 20,
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 20,
    padding: 25,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 5,
  },
  appTitle: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#333",
    textAlign: "center",
    marginBottom: 20,
  },
  tabContainer: {
    flexDirection: "row",
    marginBottom: 25,
    backgroundColor: "#f0f2f5",
    borderRadius: 10,
    padding: 4,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 8,
  },
  tabButtonActive: {
    backgroundColor: "#fff",
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 2,
  },
  tabText: { fontSize: 14, fontWeight: "bold", color: "#888" },
  tabTextActive: { color: "#27ae60" },

  signupSection: {
    marginBottom: 10,
  },
  roleToggleContainer: {
    flexDirection: "row",
    marginBottom: 15,
    gap: 10,
  },
  roleBtn: {
    flex: 1,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    alignItems: "center",
    backgroundColor: "#f9f9f9",
  },
  roleBtnActive: {
    backgroundColor: "#27ae60",
    borderColor: "#27ae60",
  },
  roleBtnText: {
    fontSize: 13,
    fontWeight: "bold",
    color: "#666",
  },
  choiceWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 15,
  },
  choiceBtn: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#f9f9f9",
  },
  choiceBtnActive: {
    backgroundColor: "#27ae60",
    borderColor: "#27ae60",
  },
  choiceText: {
    fontSize: 13,
    color: "#666",
  },
  choiceTextActive: {
    color: "#fff",
    fontWeight: "bold",
  },

  label: {
    fontSize: 13,
    fontWeight: "bold",
    color: "#555",
    marginBottom: 8,
  },
  input: {
    backgroundColor: "#f5f5f5",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    padding: 12,
    fontSize: 15,
    marginBottom: 15,
    color: "#333",
  },
  submitButton: {
    backgroundColor: "#27ae60",
    paddingVertical: 15,
    borderRadius: 10,
    alignItems: "center",
    marginTop: 10,
  },
  submitButtonText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
  },

  // ★ 追加：モーダル用のスタイル
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContent: {
    width: "85%",
    backgroundColor: "#fff",
    padding: 25,
    borderRadius: 12,
    elevation: 5,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 10,
    color: "#333",
    textAlign: "center",
  },
  modalText: {
    fontSize: 13,
    color: "#666",
    marginBottom: 20,
    lineHeight: 18,
  },
  modalInput: {
    backgroundColor: "#f5f5f5",
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 8,
    padding: 12,
    fontSize: 15,
    marginBottom: 20,
  },
  modalButtons: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  modalCancelBtn: {
    paddingVertical: 10,
    paddingHorizontal: 15,
    marginRight: 10,
  },
  modalCancelText: {
    color: "#888",
    fontWeight: "bold",
    fontSize: 14,
  },
  modalSubmitBtn: {
    backgroundColor: "#27ae60",
    paddingVertical: 10,
    paddingHorizontal: 15,
    borderRadius: 8,
  },
  modalSubmitText: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 14,
  },
});

export default LoginScreen;
