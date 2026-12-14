const INVITE_PAGE = "https://sharprise.jp/smartbukatsu/invite/";
const INSTALL_PAGE = "https://sharprise.jp/smartbukatsu/install/";
const PENDING_KEY = "@smartbukatsu/pending-invitation/v1";
const REFERRER_KEY = "@smartbukatsu/install-invitation-checked/v1";

function normalizeInviteCode(value) {
  const code = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9]{6}$/.test(code) ? code : "";
}

function queryCode(query, key) {
  try {
    const values = query.split("&").map(part => {
      const index = part.indexOf("=");
      return [decodeURIComponent(index < 0 ? part : part.slice(0, index)),
        decodeURIComponent(index < 0 ? "" : part.slice(index + 1))];
    }).filter(([name]) => name === key);
    return values.length === 1 ? normalizeInviteCode(values[0][1]) : "";
  } catch {
    return "";
  }
}

function parseInvitationUrl(value, development = false) {
  if (typeof value !== "string" || value.length > 2048) return "";
  const match = value.match(/^(https:\/\/sharprise\.jp\/smartbukatsu\/invite\/?|smartbukatsu:\/\/invite\/?|smartbukatsu-dev:\/\/invite\/?)\?([^#]*)$/);
  if (!match || (!development && match[1].startsWith("smartbukatsu-dev:"))) return "";
  return queryCode(match[2], "code");
}

function parseInstallInvitation(value) {
  return typeof value === "string" && value.length <= 2048
    ? queryCode(value, "invite_code") : "";
}

function invitationMessage(teamName, input) {
  const code = normalizeInviteCode(input);
  if (!code) throw new Error("招待コードを読み込んでからお試しください。");
  const name = String(teamName || "チーム").replace(/[\r\n]/g, " ").trim();
  const installLink = `${INSTALL_PAGE}?code=${code}`;
  const joinLink = `${INVITE_PAGE}?code=${code}`;
  return `${name}から、SMARTBUKATSUへの招待です。\n\n` +
    "すでにアプリをお使いの方は②から進めます。\n\n" +
    `① アプリをインストール\n${installLink}\nインストール後は、このメッセージに戻って②を押してください。\n\n` +
    `② チームに参加する\n${joinLink}\n` +
    "ブラウザで開いた場合は「アプリを開いて参加する」を押してください。アプリが開くと招待コードが自動入力されます。\n\n" +
    "初めての方は、Google・Apple・メールのいずれかで登録できます。表示名と利用条件を確認してください。メール確認を求められた場合は、確認メールのリンクを開いてアプリに戻ってください。\n\n" +
    `自動入力されない場合の招待コード：${code}\n` +
    "リンクで開けない場合はアプリを最新版に更新してください。LINE内で開けない場合は、メニューから外部ブラウザで開いてください。";
}

// Kept independent of native modules so startup/storage races can be tested offline.
function createInvitationManager({ storage, getInitialURL, subscribeUrls, readReferrer,
  development = false, now = Date.now, nativeTimeout = 2500 }) {
  let snapshot = { pendingInvitation: null, invitationReady: false, storageError: false };
  let generation = 0, sequence = 0, started, stopUrls;
  let writes = Promise.resolve();
  const listeners = new Set();
  const publish = changes => {
    snapshot = { ...snapshot, ...changes };
    listeners.forEach(listener => listener(snapshot));
  };
  const persist = operation => {
    writes = writes.then(operation)
      .catch(() => { publish({ storageError: true }); });
    return writes;
  };
  const accept = (code, fromInstallReferrer = false) => {
    generation += 1;
    const previous = snapshot.pendingInvitation;
    const pendingInvitation = previous?.code === code ? previous
      : { code, id: `${now()}-${++sequence}`, receivedAt: now() };
    persist(async () => {
      await storage.setItem(PENDING_KEY, JSON.stringify(pendingInvitation));
      if (fromInstallReferrer) await storage.setItem(REFERRER_KEY, "1");
    });
    if (pendingInvitation !== previous) publish({ pendingInvitation });
  };
  const receiveUrl = url => {
    const code = parseInvitationUrl(url, development);
    if (code) accept(code);
    return Boolean(code);
  };
  const bounded = operation => {
    let timer;
    return Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Native invitation lookup timed out")), nativeTimeout);
    })]).finally(() => clearTimeout(timer));
  };
  const clearInvitation = expectedId => {
    if (!expectedId || snapshot.pendingInvitation?.id !== expectedId) return false;
    generation += 1;
    persist(() => storage.removeItem(PENDING_KEY));
    publish({ pendingInvitation: null });
    return true;
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    receiveUrl,
    clearInvitation,
    completeInvitation(expectedId, code) {
      if (snapshot.pendingInvitation?.code === normalizeInviteCode(code)) {
        clearInvitation(expectedId);
      }
      return snapshot.pendingInvitation;
    },
    initialize() {
      if (started) return started;
      const initialGeneration = generation;
      stopUrls = subscribeUrls?.(receiveUrl);
      started = (async () => {
        let saved, checked;
        try {
          [saved, checked] = await Promise.all([storage.getItem(PENDING_KEY), storage.getItem(REFERRER_KEY)]);
          if (saved && generation === initialGeneration) {
            const pending = JSON.parse(saved);
            if (normalizeInviteCode(pending?.code) && typeof pending.id === "string") {
              publish({ pendingInvitation: pending });
            }
          }
        } catch { publish({ storageError: true }); }
        try {
          const url = await bounded(getInitialURL);
          if (generation === initialGeneration && url) receiveUrl(url);
        } catch { /* The explicit link can still be tapped again. */ }
        if (readReferrer && !checked) {
          try {
            const referrer = await bounded(readReferrer);
            const code = parseInstallInvitation(referrer);
            if (code && generation === initialGeneration && !snapshot.pendingInvitation) {
              accept(code, true);
            } else {
              // A link or already saved invitation has priority over the install referrer.
              persist(() => storage.setItem(REFERRER_KEY, "1"));
            }
          } catch { /* Retry on the next app launch if the Play service was unavailable. */ }
        }
        publish({ invitationReady: true });
      })();
      return started;
    },
    flush: () => writes,
    dispose() { stopUrls?.(); listeners.clear(); },
  };
}

module.exports = { INVITE_PAGE, PENDING_KEY, REFERRER_KEY, normalizeInviteCode,
  parseInvitationUrl, parseInstallInvitation, invitationMessage, createInvitationManager };
