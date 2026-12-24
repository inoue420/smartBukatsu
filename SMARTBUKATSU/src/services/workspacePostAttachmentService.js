import { collection, doc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { auth, db, cloudFunctions } from "../firebase";
import * as fs from "expo-file-system/legacy";
import { cachedImages } from "./workspaceImageCache";

export const newImagePostId = () => "img_" + doc(collection(db, "workspaceImages")).id;

async function encode(asset, edge) {
  const { width, height, uri } = asset;
  const resize = width >= height ? { width: edge } : { height: edge };
  const result = await manipulateAsync(uri, Math.max(width, height) > edge ? [{ resize }] : [],
    { compress: 0.7, format: SaveFormat.JPEG, base64: true });
  if (fs.cacheDirectory && result.uri !== uri && result.uri?.startsWith(fs.cacheDirectory)) {
    await fs.deleteAsync(result.uri, { idempotent: true }).catch(() => {});
  }
  return result.base64;
}

export async function submitWorkspaceImages(data, assets, stillCurrent) {
  const images = [];
  for (const asset of assets) {
    const full = await encode(asset, 1600);
    if (!full || full.length > 4 * 1024 * 1024) throw new Error("image-size");
    images.push({ full, thumb: await encode(asset, 400) });
  }
  if (!stillCurrent() || auth.currentUser?.uid !== data.uid) throw new Error("scope");
  return httpsCallable(cloudFunctions, "submitWorkspaceImages", { timeout: 130000 })({ ...data, images });
}

export async function loadWorkspaceImages(options) {
  const { uid, teamId, postId, small } = options;
  if (!uid || auth.currentUser?.uid !== uid) throw new Error("inactive");
  const read = httpsCallable(cloudFunctions, "readWorkspaceImage");
  return cachedImages(options, async ids => {
    if (auth.currentUser?.uid !== uid) throw new Error("inactive");
    const single = imageId => read({ teamId, postId, small, imageId });
    // Older deployments only understand imageId. Use their first result too.
    const { data } = small && ids.length > 1
      ? await read({ teamId, postId, small, imageId: ids[0], imageIds: ids })
      : await single(ids[0]);
    if (data.images) return Object.fromEntries(data.images.map(item => [item.id, item.base64]));
    const images = { [ids[0]]: data.base64 };
    await Promise.all(ids.slice(1).map(async id => {
      images[id] = (await single(id)).data.base64;
    }));
    return images;
  });
}
