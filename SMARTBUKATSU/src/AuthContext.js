import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { setWorkspaceCacheAccount } from "./services/workspaceImageCache";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut as fbSignOut,
} from "firebase/auth";
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
} from "firebase/firestore";
import { setPushRegistrationSession, unregisterPushTokenForCurrentDevice } from "./services/notificationService";
import { measuredOnSnapshot } from "./services/firestoreSubscription";
import { auth, db } from "./firebase";
import {
  createTeam,
  createRegistrationTeamIdentity,
  executeRegistration,
  joinTeamWithInvite,
  saveRegistrationProfile,
  switchActiveTeam,
} from "./services/firestoreService";
import { createPendingRegistrationStore } from "./utils/pendingRegistration";
import { subscribeAdAgeProfile } from "./services/adAgeProfileService";
import { needsRegistrationProfile } from "./utils/registrationProfile";
import { completeTeamInvitation } from "./hooks/useTeamInvitation";

const AuthContext = createContext(null);
const registrationStore = createPendingRegistrationStore(AsyncStorage);
const TEAM_ACCESS_TIMEOUT_MS = 10000;

async function checkCreatedTeamMembership(uid, teamId) {
  let timer;
  try {
    const snapshot = await Promise.race([
      getDocFromServer(doc(db, "teams", teamId, "members", uid)),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), TEAM_ACCESS_TIMEOUT_MS); }),
    ]);
    if (!snapshot || snapshot.metadata?.fromCache || snapshot.metadata?.hasPendingWrites) return { status: "retry" };
    return snapshot.exists()
      ? { status: "ready", data: snapshot.data() || {} }
      : { status: "denied" };
  } catch (error) {
    return { status: error?.code === "permission-denied" ? "denied" : "retry" };
  } finally {
    clearTimeout(timer);
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [userName, setUserName] = useState(""); // ★追加：ユーザー名を保持
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState(null);
  const [teamIds, setTeamIds] = useState([]);
  const [blockedUserUids, setBlockedUserUids] = useState([]);
  const [membershipProfile, setMembershipProfile] = useState(null);
  const [adAgeConfirmation, setAdAgeConfirmation] = useState(null);
  const [hasSelectedTeam, setHasSelectedTeam] = useState(false);
  const [teamAccessFailure, setTeamAccessFailure] = useState(null);
  const [emailVerificationRequired, setEmailVerificationRequired] =
    useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [pendingRegistration, setPendingRegistration] = useState(null);
  const [registrationReady, setRegistrationReady] = useState(false);
  const [registrationReadFailed, setRegistrationReadFailed] = useState(false);
  const [verificationRequested, setVerificationRequested] = useState(false);
  const [registrationProfile, setRegistrationProfile] = useState(null);
  const [nameSuggestion, setNameSuggestion] = useState(null);
  const verificationActionRef = useRef(null);
  const authFlowRef = useRef(null);
  const authUserRef = useRef(null);
  const teamSwitchRef = useRef(null);
  const teamCreationRef = useRef(null);
  const serverTeamIdRef = useRef(null);
  const activeTeamIdRef = useRef(null);
  const blockedTeamIdRef = useRef(null);
  const [isTeamSwitching, setIsTeamSwitching] = useState(false);
  const [createdTeamAccess, setCreatedTeamAccess] = useState(null);

  const updateActiveTeam = teamId => {
    if (activeTeamIdRef.current === teamId) return;
    activeTeamIdRef.current = teamId;
    setMembershipProfile(null);
    setActiveTeamId(teamId);
  };
  const clearTeamAccessFailure = () => {
    blockedTeamIdRef.current = null;
    setTeamAccessFailure(null);
  };

  // Firebaseの認証状態を監視
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setWorkspaceCacheAccount(u?.uid);
      authUserRef.current = u || null;
      setPushRegistrationSession(u?.uid);
      teamSwitchRef.current = null;
      teamCreationRef.current = null;
      serverTeamIdRef.current = null;
      setCreatedTeamAccess(null);
      setIsTeamSwitching(false);
      setUser(u || null);
      setNameSuggestion(suggestion => suggestion?.uid === u?.uid ? suggestion : null);
      setIsEmailVerified(Boolean(u?.emailVerified));
      setPendingRegistration(null);
      setRegistrationProfile(null);
      setRegistrationReady(false);
      setRegistrationReadFailed(false);
      setVerificationRequested(false);
      verificationActionRef.current = null;
      setMembershipProfile(null);
      setAdAgeConfirmation(null);
      updateActiveTeam(null);
      setTeamIds([]);
      setBlockedUserUids([]);
      setUserName(""); // リセット
      setHasSelectedTeam(false);
      clearTeamAccessFailure();

      if (!u?.uid) {
        setEmailVerificationRequired(false);
        setLoading(false);
        return;
      }

      const isSigningUp = authFlowRef.current === "signup";
      setLoading(true);
      try {
        let draft = null;
        let readFailed = false;
        try {
          draft = await registrationStore.read(u.uid);
        } catch {
          readFailed = true;
          console.log("端末内の登録情報を読み取れませんでした。");
        }
        if (authUserRef.current !== u) return;
        setPendingRegistration(draft);
        const ref = doc(db, "users", u.uid);
        const snap = await getDoc(ref);
        if (authUserRef.current !== u) return;
        const profile = snap.exists() ? snap.data() : null;
        readFailed ||= snap.metadata?.fromCache === true;
        setEmailVerificationRequired(!profile || profile.emailVerificationRequired === true);
        if (!isSigningUp && !draft && !readFailed && needsRegistrationProfile(u, profile)) {
          setRegistrationProfile({ status: "required", name: profile?.name || "" });
        }
        setRegistrationReadFailed(readFailed);
        setRegistrationReady(!readFailed);
      } catch {
        if (authUserRef.current === u) {
          setRegistrationReadFailed(true);
          setEmailVerificationRequired(true);
          if (!isSigningUp) setRegistrationProfile({ status: "failed" });
        }
      } finally {
        if (authUserRef.current === u) setLoading(false);
      }
    });
    return () => unsub();
  }, []);

  // ユーザーの所属チームIDと「表示名（name）」を取得
  useEffect(() => {
    if (!user?.uid) return;
    const ref = doc(db, "users", user.uid);
    let active = true;
    const unsub = measuredOnSnapshot("authUser", ref, (snap) => {
      if (!active || authUserRef.current?.uid !== user.uid) return;
      const data = snap.data() || {};
      if (snap.exists()) {
        setEmailVerificationRequired(
          data.emailVerificationRequired === true,
        );
      }
      const t = typeof data.activeTeamId === "string" ? data.activeTeamId : "";
      const ids = Array.isArray(data.teamIds)
        ? data.teamIds.filter((id) => typeof id === "string" && id)
        : [];
      const normalizedTeamIds = [...new Set([...ids, ...(t ? [t] : [])])];
      const normalizedBlockedUserUids = Array.isArray(data.blockedUserUids)
        ? [
            ...new Set(
              data.blockedUserUids.filter(
                (uid) => typeof uid === "string" && uid && uid !== user.uid,
              ),
            ),
          ]
        : [];

      setTeamIds(normalizedTeamIds);
      setBlockedUserUids(normalizedBlockedUserUids);
      const creation = teamCreationRef.current;
      const serverSnapshot = !snap.metadata?.hasPendingWrites && !snap.metadata?.fromCache;
      if (serverSnapshot) {
        serverTeamIdRef.current = t;
        if (creation?.result) creation.serverTeamId = t;
      }
      // A user snapshot can reflect the local batch before Firestore commits it.
      if (!creation && !snap.metadata?.hasPendingWrites && t !== blockedTeamIdRef.current &&
          (serverSnapshot || serverTeamIdRef.current === null)) {
        if (serverSnapshot && t) clearTeamAccessFailure();
        updateActiveTeam(t || null);
      }
      // ★取得した名前をセット（名前がなければメールアドレスを表示）
      setUserName(data.name || user.email || "ゲスト");

      if (!creation && serverSnapshot && !t && normalizedTeamIds.length === 1 &&
          normalizedTeamIds[0] !== blockedTeamIdRef.current) {
        setDoc(ref, { activeTeamId: normalizedTeamIds[0] }, { merge: true });
      }
    }, undefined, { includeMetadataChanges: true });
    return () => { active = false; unsub(); };
  }, [user?.uid]);

  const confirmedMembership = membershipProfile?.teamId === activeTeamId &&
    membershipProfile?.uid === user?.uid ? membershipProfile.data : null;
  const role = confirmedMembership?.role || null;

  // The user profile supplies a selection. The member document grants entry.
  useEffect(() => {
    if (!user?.uid || !activeTeamId) return;
    const ref = doc(db, "teams", activeTeamId, "members", user.uid);
    let active = true;
    const isCurrent = () => active && authUserRef.current === user &&
      activeTeamIdRef.current === activeTeamId;
    let timer;
    const handleAccessFailure = status => {
      if (!isCurrent()) return;
      clearTimeout(timer);
      blockedTeamIdRef.current = activeTeamId;
      updateActiveTeam(null);
      setHasSelectedTeam(false);
      setTeamAccessFailure(status);
    };
    if (!confirmedMembership) timer = setTimeout(() => handleAccessFailure("retry"), TEAM_ACCESS_TIMEOUT_MS);
    const unsub = measuredOnSnapshot(
      "authMembership",
      ref,
      (snap) => {
        if (!isCurrent() || snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;
        if (!snap.exists()) {
          handleAccessFailure("denied");
          return;
        }
        clearTimeout(timer);
        const data = snap.data() || {};
        setMembershipProfile({ teamId: activeTeamId, uid: user.uid, data: { ...data, uid: user.uid } });
      },
      (error) => {
        handleAccessFailure(error?.code === "permission-denied" ? "denied" : "retry");
      },
      { includeMetadataChanges: true },
    );
    return () => { active = false; clearTimeout(timer); unsub(); };
  }, [user?.uid, activeTeamId]);

  const api = useMemo(() => {
    const applyTeamSelection = (teamId, membership) => {
      updateActiveTeam(teamId);
      if (membership) {
        setMembershipProfile({ teamId, uid: user.uid, data: { ...membership, uid: user.uid } });
      }
      setHasSelectedTeam(Boolean(teamId));
      clearTeamAccessFailure();
      setCreatedTeamAccess(null);
    };
    const saveCreatedTeam = async (current, save) => {
      const previous = teamCreationRef.current;
      const creation = { user: current, result: null };
      teamCreationRef.current = creation;
      try {
        creation.result = await save();
        return creation;
      } catch (error) {
        if (teamCreationRef.current === creation) teamCreationRef.current = previous;
        throw error;
      }
    };
    const confirmCreatedTeam = async creation => {
      const { user: current, result } = creation;
      const ensureCurrent = () => {
        if (auth.currentUser !== current || authUserRef.current !== current ||
            teamCreationRef.current !== creation) {
          throw new Error("ログイン状態が変わりました。チームを選び直してください。");
        }
      };
      ensureCurrent();
      setCreatedTeamAccess({ ...result, status: "checking" });
      const { status, data } = await checkCreatedTeamMembership(current.uid, result.teamId);
      ensureCurrent();
      if (status === "ready") {
        const selectedTeamId = (creation.serverTeamId ?? result.teamId) || null;
        teamCreationRef.current = null;
        serverTeamIdRef.current = selectedTeamId || "";
        applyTeamSelection(selectedTeamId, selectedTeamId === result.teamId ? data : null);
        return { ...result, status, selectedTeamId };
      }
      setCreatedTeamAccess({ ...result, status });
      return { ...result, status };
    };
    const signIn = async (email, password) => {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    };
    const signUp = async (
      email,
      password,
      {
        role: registrationRole,
        userName: registrationUserName,
        teamName,
        sport,
        inviteCode,
        legalConsent,
        invitationId,
      },
    ) => {
      authFlowRef.current = "signup";
      setEmailVerificationRequired(true);
      setIsEmailVerified(false);
      setLoading(true);

      try {
        const userCredential = await createUserWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        const ensureSignupCurrent = () => {
          if (auth.currentUser !== userCredential.user) throw new Error("ログイン状態が変わりました。もう一度ログインしてください。");
        };
        ensureSignupCurrent();
        const saveProfile = () => executeRegistration(
          userCredential.user.uid, registrationRole, registrationUserName, teamName, inviteCode,
          { emailVerificationRequired: true, legalConsent, sport, deferTeam: true },
        );
        let draft;
        try {
          draft = await registrationStore.save(userCredential.user.uid, {
            role: registrationRole, userName: registrationUserName, teamName, sport,
            inviteCode, legalConsent, invitationId,
            ...(registrationRole === "admin" ? createRegistrationTeamIdentity() : {}),
          });
        } catch {
          // Preserve consent even when this device cannot retain team inputs.
          // Verification can then proceed with team details re-entered afterwards.
          ensureSignupCurrent();
          await saveProfile();
          ensureSignupCurrent();
          throw new Error("登録情報を端末に保存できませんでした。確認メールを再送してメール確認を終えた後、チーム情報を再入力してください。");
        }
        ensureSignupCurrent();
        setPendingRegistration(draft);
        await saveProfile();
        ensureSignupCurrent();
        const savedDraft = await registrationStore.save(userCredential.user.uid, { ...draft, profileSaved: true });
        ensureSignupCurrent();
        setPendingRegistration(savedDraft);
        await sendEmailVerification(userCredential.user);
        return userCredential;
      } catch (error) {
        if (!auth.currentUser) {
          setEmailVerificationRequired(false);
          setLoading(false);
        }
        throw error;
      } finally {
        authFlowRef.current = null;
        setLoading(false);
      }
    };
    const resetPassword = async (email) => {
      await sendPasswordResetEmail(auth, email.trim());
    };
    const signOut = async () => {
      const current = auth.currentUser;
      try {
        await unregisterPushTokenForCurrentDevice();
      } catch {
        console.log("ログアウト前の通知端末解除に失敗しました。");
      }
      try {
        if (auth.currentUser === current) await fbSignOut(auth);
      } catch (error) {
        setPushRegistrationSession(auth.currentUser?.uid);
        throw error;
      }
    };
    const resendVerificationEmail = async () => {
      if (!auth.currentUser) {
        throw new Error("ログイン中のユーザーを確認できませんでした。");
      }
      await sendEmailVerification(auth.currentUser);
    };
    const retryRegistrationProfile = async () => {
      const current = auth.currentUser;
      if (!current || authUserRef.current !== current) return;
      let draft;
      try {
        draft = await registrationStore.read(current.uid);
      } catch {
        throw new Error("端末内の登録情報を確認できませんでした。時間をおいてもう一度お試しください。");
      }
      if (auth.currentUser !== current || authUserRef.current !== current) return;
      const snap = await getDocFromServer(doc(db, "users", current.uid));
      if (auth.currentUser !== current || authUserRef.current !== current) return;
      const profile = snap.exists() ? snap.data() : null;
      const required = !draft && needsRegistrationProfile(current, profile);
      setPendingRegistration(draft);
      setEmailVerificationRequired(!profile || profile.emailVerificationRequired === true);
      setRegistrationProfile(required ? { status: "required", name: profile?.name || "" } : null);
      setRegistrationReady(true);
      setRegistrationReadFailed(false);
      return { draft, required };
    };
    const completeRegistrationProfile = async (name, consent) => {
      const current = auth.currentUser;
      if (!current || authUserRef.current !== current || registrationProfile?.status !== "required") {
        throw new Error("登録状態を確認できませんでした。");
      }
      const confirmedName = await saveRegistrationProfile(current.uid, name, consent);
      if (auth.currentUser !== current || authUserRef.current !== current) return;
      setUserName(confirmedName);
      setEmailVerificationRequired(true);
      setRegistrationProfile(null);
      if (!current.emailVerified) {
        // The verification screen offers retry even if this first send fails.
        try { await sendEmailVerification(current); }
        catch { console.log("初回の確認メールを送信できませんでした。"); }
      }
    };
    const refreshEmailVerification = () => {
      const current = auth.currentUser;
      if (!current) {
        throw new Error("ログイン中のユーザーを確認できませんでした。");
      }
      if (verificationActionRef.current) return verificationActionRef.current.promise || Promise.reject(new Error("登録処理の完了までお待ちください。"));
      const action = { user: current };
      verificationActionRef.current = action;
      const ensureCurrent = () => {
        if (authUserRef.current !== current || auth.currentUser !== current) {
          throw new Error("ログイン状態が変わりました。もう一度ログインしてください。");
        }
      };
      action.promise = (async () => {
        try {
          await reload(current);
          ensureCurrent();
          if (!current.emailVerified) {
            setIsEmailVerified(false);
            return false;
          }
          // reload() alone does not force the token used by Rules/callables to refresh.
          await current.getIdToken(true);
          ensureCurrent();
          const draft = await registrationStore.read(current.uid);
          ensureCurrent();
          setIsEmailVerified(true);
          if (draft) setPendingRegistration(draft);
          if (draft) {
            if (!draft.profileSaved) {
              await executeRegistration(current.uid, draft.role, draft.userName, draft.teamName, draft.inviteCode,
                { emailVerificationRequired: true, legalConsent: draft.legalConsent, sport: draft.sport, deferTeam: true });
              ensureCurrent();
              await registrationStore.save(current.uid, { ...draft, profileSaved: true });
            }
            ensureCurrent();
            let creation = null;
            if (draft.role === "admin") {
              const saved = teamCreationRef.current;
              creation = saved?.user === current && saved.result?.teamId === draft.teamId
                ? saved
                : await saveCreatedTeam(current,
                  () => createTeam(current.uid, draft.teamName, draft.userName, draft.sport, draft));
            }
            const result = creation?.result ||
              await joinTeamWithInvite(current.uid, draft.inviteCode, draft.userName);
            ensureCurrent();
            try {
              await registrationStore.remove(current.uid);
            } catch (error) {
              ensureCurrent();
              if (creation) setCreatedTeamAccess({ ...result, status: "retry" });
              throw error;
            }
            ensureCurrent();
            if (draft.role === "member" && draft.invitationId) {
              completeTeamInvitation(draft.invitationId, draft.inviteCode);
            }
            if (creation) await confirmCreatedTeam(creation);
            else applyTeamSelection(result.teamId);
            setPendingRegistration(null);
          }
          if (!draft && registrationReadFailed) {
            await retryRegistrationProfile();
            ensureCurrent();
          }
          setRegistrationReady(true);
          setRegistrationReadFailed(false);
          setVerificationRequested(false);
          setIsEmailVerified(true);
          return true;
        } finally {
          if (verificationActionRef.current === action) verificationActionRef.current = null;
        }
      })();
      return action.promise;
    };
    const restartTeamRegistration = async () => {
      const current = auth.currentUser;
      if (!current?.emailVerified || authUserRef.current !== current) {
        throw new Error("先にメールアドレスの確認を完了してください。");
      }
      if (verificationActionRef.current) throw new Error("登録処理の完了までお待ちください。");
      if (teamCreationRef.current?.result && pendingRegistration?.role === "admin") {
        throw new Error("チームは作成済みです。登録の完了をもう一度お試しください。");
      }
      const action = {};
      verificationActionRef.current = action;
      const ensureCurrent = () => {
        if (auth.currentUser !== current || authUserRef.current !== current) throw new Error("ログイン状態が変わりました。");
      };
      try {
        await current.getIdToken(true);
        ensureCurrent();
        const draft = await registrationStore.read(current.uid);
        ensureCurrent();
        if (draft && !draft.profileSaved) {
          await executeRegistration(current.uid, draft.role, draft.userName, draft.teamName, draft.inviteCode,
            { emailVerificationRequired: true, legalConsent: draft.legalConsent, sport: draft.sport, deferTeam: true });
          ensureCurrent();
        }
        await registrationStore.remove(current.uid);
        ensureCurrent();
        setPendingRegistration(null);
        if (registrationReadFailed) {
          await retryRegistrationProfile();
          ensureCurrent();
        }
        setIsEmailVerified(true);
        setRegistrationReady(true);
        setRegistrationReadFailed(false);
        setVerificationRequested(false);
      } finally {
        if (verificationActionRef.current === action) verificationActionRef.current = null;
      }
    };
    const runTeamSelection = async (save, confirm = false) => {
      if (!user?.uid || authUserRef.current !== user) {
        throw new Error("ユーザー情報を確認できませんでした。");
      }
      if (teamSwitchRef.current) {
        throw new Error("チームを切り替え中です。完了するまでお待ちください。");
      }
      const request = { uid: user.uid };
      teamSwitchRef.current = request;
      setIsTeamSwitching(true);
      try {
        const result = await save(user.uid);
        if (teamSwitchRef.current !== request) {
          throw new Error("ログイン状態が変わりました。チームを選び直してください。");
        }
        if (confirm) return await confirmCreatedTeam(result);
        // Reflect a successful save without waiting for the listener's render.
        teamCreationRef.current = null;
        applyTeamSelection(result.teamId);
        return result;
      } finally {
        if (teamSwitchRef.current === request) {
          teamSwitchRef.current = null;
          setIsTeamSwitching(false);
        }
      }
    };
    const retryCreatedTeam = () => runTeamSelection(async () => {
      const creation = teamCreationRef.current;
      if (!creation?.result) {
        throw new Error("作成したチームを確認できませんでした。");
      }
      return creation;
    }, true);
    const selectTeam = async teamId => {
      const creation = teamCreationRef.current;
      if (teamId === creation?.result?.teamId) {
        const result = await retryCreatedTeam();
        if (result.status !== "ready" || result.selectedTeamId !== teamId) {
          throw new Error("このチームへの所属を確認できませんでした。");
        }
        return result;
      }
      return runTeamSelection(async (uid) => {
        await switchActiveTeam(uid, teamId);
        return { teamId };
      });
    };
    // These operations have already persisted membership and activeTeamId.
    const runVerifiedTeamSelection = (save, confirm = false) => runTeamSelection(async (uid) => {
      if (registrationProfile) throw new Error("先に初回登録を完了してください。");
      if (auth.currentUser?.emailVerified !== true) {
        setVerificationRequested(true);
        throw new Error("メールアドレスの確認後、チームへの参加・作成をもう一度お試しください。");
      }
      if (registrationReadFailed) {
        const recovered = await retryRegistrationProfile();
        if (!recovered) {
          throw new Error("ログイン状態が変わりました。もう一度ログインしてください。");
        }
        if (recovered.draft) throw new Error("完了していない登録があります。確認画面で登録を完了してください。");
        if (recovered.required) throw new Error("先に初回登録を完了してください。");
      } else {
        if (!registrationReady) throw new Error("登録状態を確認しています。時間をおいてもう一度お試しください。");
        if (pendingRegistration) throw new Error("完了していない登録があります。確認画面で登録を完了してください。");
      }
      return save(uid);
    }, confirm);
    const createAndSelectTeam = (teamName, name, sport) =>
      runVerifiedTeamSelection(uid => {
        if (createdTeamAccess?.status === "retry") {
          throw new Error("作成済みチームの所属確認をもう一度お試しください。");
        }
        return saveCreatedTeam(user, () => createTeam(uid, teamName, name, sport));
      }, true);
    const joinAndSelectTeam = (inviteCode, name) =>
      runVerifiedTeamSelection((uid) => joinTeamWithInvite(uid, inviteCode, name));
    return {
      user,
      userName, // ★追加：Contextで名前を配信
      loading,
      activeTeamId,
      activeTeamMembershipPending: Boolean(activeTeamId && !confirmedMembership),
      isTeamSwitching,
      createdTeamAccess,
      retryCreatedTeam,
      teamIds,
      blockedUserUids,
      role,
      adProfileResolved: Boolean(user?.uid && adAgeConfirmation?.uid === user.uid),
      adMinimumAgeConfirmed: Boolean(user?.uid && adAgeConfirmation?.uid === user.uid &&
        adAgeConfirmation.minimumAgeConfirmed),
      adAdultConfirmed: Boolean(user?.uid && adAgeConfirmation?.uid === user.uid &&
        adAgeConfirmation.adultConfirmed),
      currentMemberProfile: confirmedMembership,
      isAdmin: role === "admin" || role === "owner", // ownerも管理者として扱うように強化
      teamSelectionRequired:
        Boolean(createdTeamAccess || teamAccessFailure) || (teamIds.length > 1 && !hasSelectedTeam),
      teamAccessFailure,
      emailVerificationRequired,
      isEmailVerified,
      pendingRegistration,
      registrationProfile,
      suggestedName: nameSuggestion?.uid === user?.uid ? nameSuggestion?.suggestedName : undefined,
      setNameSuggestion,
      retryRegistrationProfile,
      completeRegistrationProfile,
      emailVerificationPending:
        Boolean(user) && ((!registrationReady && !(registrationReadFailed && teamIds.length > 0)) || Boolean(pendingRegistration) ||
          ((emailVerificationRequired || verificationRequested) && !isEmailVerified)),
      selectTeam,
      createAndSelectTeam,
      joinAndSelectTeam,
      signIn,
      signUp,
      resetPassword,
      signOut,
      resendVerificationEmail,
      refreshEmailVerification,
      restartTeamRegistration,
    };
  }, [
    user,
    userName,
    loading,
    activeTeamId,
    isTeamSwitching,
    createdTeamAccess,
    teamIds,
    blockedUserUids,
    role,
    adAgeConfirmation,
    confirmedMembership,
    hasSelectedTeam,
    emailVerificationRequired,
    isEmailVerified,
    pendingRegistration,
    registrationReady,
    registrationProfile,
    nameSuggestion,
    registrationReadFailed,
    verificationRequested,
    teamAccessFailure,
  ]);

  useEffect(() => {
    if (!user?.uid || loading || api.emailVerificationPending || registrationProfile) return undefined;
    let active = true;
    setAdAgeConfirmation(null);
    const stop = subscribeAdAgeProfile(user.uid, profile => {
      if (active && authUserRef.current === user) {
        setAdAgeConfirmation(profile ? { uid: user.uid, ...profile } : null);
      }
    });
    return () => { active = false; stop(); };
  }, [user, loading, api.emailVerificationPending, registrationProfile]);

  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
