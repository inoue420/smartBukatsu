const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function inspectVideoUrl(value) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\/[^\s/?#]/i.test(input) || /[\s\\]/.test(input)) return null;

  let url;
  try {
    // React Native's URL hostname and pathname accessors expect a lowercase scheme.
    url = new URL(input.replace(/^https?/i, scheme => scheme.toLowerCase()));
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;

  const shortLink = host === "youtu.be" || host === "www.youtu.be";
  const isYouTube = shortLink || /(^|\.)youtube(?:-nocookie)?\.com$/.test(host);
  if (isYouTube) {
    const path = url.pathname.replace(/\/$/, "");
    const candidate = shortLink ? path.slice(1) : path === "/watch" ? url.searchParams.get("v")
      : path.match(/^\/(?:v|embed|live|shorts|u\/\w+)\/([^/]+)$/)?.[1];
    const youtubeVideoId = YOUTUBE_ID.test(candidate ?? "") ? candidate : null;
    return { youtubeVideoId, canRegister: youtubeVideoId !== null };
  }

  const isVimeoHome = (host === "vimeo.com" || host === "www.vimeo.com") && url.pathname === "/";
  return { youtubeVideoId: null, canRegister: !isVimeoHome };
}

module.exports = { inspectVideoUrl };
