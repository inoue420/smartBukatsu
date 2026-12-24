import * as fs from "expo-file-system/legacy";

const root = fs.cacheDirectory && fs.cacheDirectory + "workspaceImages/";
const index = root + "index.json";
const lifetime = 30 * 86400000;
const limit = 100 * 1024 * 1024;
const valid = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
let entries;
let queue = Promise.resolve();
let account;
let epoch = 0;

// Serialize file/index changes, never network requests. The directory is disposable.
function enqueue(work) {
  const task = queue.then(work);
  queue = task.catch(() => { entries = undefined; });
  return task;
}

async function remove(name) {
  await fs.deleteAsync(root + name, { idempotent: true });
  entries.delete(name);
}

async function flush() {
  await fs.writeAsStringAsync(index, JSON.stringify([...entries]));
}

async function prune(extra = 0) {
  const now = Date.now();
  let total = extra;
  const oldest = [...entries].sort((a, b) => a[1].used - b[1].used);
  for (const [name, item] of oldest) {
    if (item.expires <= now || item.used <= now - lifetime || (account !== undefined && item.uid !== account)) {
      await remove(name);
    } else total += item.size;
  }
  for (const [name, item] of oldest) {
    if (total <= limit) break;
    if (!entries.has(name)) continue;
    await remove(name);
    total -= item.size;
  }
}

async function open() {
  if (entries) return;
  await fs.makeDirectoryAsync(root, { intermediates: true });
  const names = new Set(await fs.readDirectoryAsync(root));
  try {
    entries = new Map(JSON.parse(await fs.readAsStringAsync(index)));
    for (const [name, item] of entries) {
      if (!names.has(name) || !/^[a-zA-Z0-9_-]+\.jpg$/.test(name) || !valid(item.uid) ||
          !Number.isFinite(item.used) || !Number.isFinite(item.expires) ||
          !(item.size > 0 && Number.isSafeInteger(item.size))) entries.delete(name);
    }
  } catch {
    entries = new Map();
  }
  for (const name of names) {
    if (name !== "index.json" && !entries.has(name)) await fs.deleteAsync(root + name, { idempotent: true });
  }
  await prune();
  await flush();
}

export function setWorkspaceCacheAccount(uid) {
  const next = uid || null;
  if (account !== next) epoch++;
  account = next;
  if (!root) return;
  return enqueue(async () => {
    if (!next) {
      entries = undefined;
      await fs.deleteAsync(root, { idempotent: true });
    } else {
      await open();
      await prune();
      await flush();
    }
  }).catch(() => {});
}

export function pruneWorkspaceImages() {
  if (root && entries) return enqueue(async () => {
    const size = entries.size;
    await prune();
    if (size !== entries.size) await flush();
  }).catch(() => {});
}

const inflight = new Map();
export function cachedImages({ uid, teamId, postId, ids, small, expires, refresh }, fetchMissing) {
  const generation = epoch;
  const current = () => generation === epoch && (account === undefined || uid === account) && expires > Date.now();
  const parts = [uid, teamId, postId];
  const cacheable = root && [...parts, ...ids].every(valid);
  const nameOf = id => [...parts, id, small ? "thumb" : "full"].map(s => s.length + "-" + s).join("_") + ".jpg";
  const key = JSON.stringify([generation, ...parts, ids, small, refresh, expires]);
  if (inflight.has(key)) return inflight.get(key);
  const task = (async () => {
    if (!current()) throw new Error("inactive");
    const result = Object.create(null);
    if (cacheable) await enqueue(async () => {
      await open();
      for (const id of ids) {
        const name = nameOf(id), item = entries.get(name);
        if (!item) continue;
        const info = await fs.getInfoAsync(root + name);
        if (refresh || !info.exists || info.size !== item.size || item.used <= Date.now() - lifetime ||
            item.expires <= Date.now()) {
          await remove(name);
          continue;
        }
        item.used = Date.now();
        result[id] = root + name;
      }
      await flush();
    }).catch(() => {});
    const missing = ids.filter(id => !result[id]);
    if (missing.length && current()) {
      const images = await fetchMissing(missing).catch(error => {
        if (!Object.keys(result).length || error?.code === "functions/permission-denied" ||
            error?.code === "functions/unauthenticated") throw error;
        return {};
      });
      for (const id of missing) {
        if (!current()) throw new Error("inactive");
        const data = images[id];
        if (!data) continue;
        result[id] = "data:image/jpeg;base64," + data;
        if (cacheable) await enqueue(async () => {
          if (!current()) return;
          await open();
          const name = nameOf(id);
          await fs.writeAsStringAsync(root + name, data, { encoding: "base64" });
          const info = await fs.getInfoAsync(root + name);
          if (!info.exists || !info.size) throw new Error("cache-write");
          entries.delete(name);
          await prune(info.size);
          entries.set(name, { uid, used: Date.now(), expires, size: info.size });
          await flush();
          result[id] = root + name;
        }).catch(() => {});
      }
    }
    if (!current()) throw new Error("inactive");
    return result;
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}
