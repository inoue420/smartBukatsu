import { useEffect, useRef } from "react";
import * as ScreenOrientation from "expo-screen-orientation";

export function useVideoFullscreenOrientation(focused) {
  const unlockTimer = useRef(null);
  const request = useRef(0);

  const cancelUnlock = () => {
    request.current += 1;
    clearTimeout(unlockTimer.current);
    unlockTimer.current = null;
    return request.current;
  };

  useEffect(() => {
    ScreenOrientation.unlockAsync().catch(() => {});
    return () => {
      cancelUnlock();
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!focused) cancelUnlock();
  }, [focused]);

  const openLandscape = () => {
    cancelUnlock();
    return ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT);
  };

  const closeLandscape = async () => {
    const closingRequest = cancelUnlock();
    try {
      await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      if (request.current !== closingRequest) return;
      unlockTimer.current = setTimeout(() => {
        if (request.current !== closingRequest) return;
        unlockTimer.current = null;
        ScreenOrientation.unlockAsync().catch(() => {});
      }, 2000);
    } catch {}
  };

  return { openLandscape, closeLandscape };
}
