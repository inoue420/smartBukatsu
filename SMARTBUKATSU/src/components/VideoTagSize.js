import React, { useSyncExternalStore } from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "video.tagSize";
const DEFAULT_SIZE = "large";
const sizes = {
  large: { label: "大" },
  medium: { label: "中", fontSize: 11, viewingFontSize: 12, paddingHorizontal: 6, landscapePaddingHorizontal: 4, paddingVertical: 4, gap: 4, minHeight: 32, minWidth: 34 },
  small: { label: "小", fontSize: 9, viewingFontSize: 9, paddingHorizontal: 4, landscapePaddingHorizontal: 3, paddingVertical: 3, gap: 3, minHeight: 28, minWidth: 30 },
};
const sizeOrder = Object.keys(sizes);
const listeners = new Set();
let currentSize = DEFAULT_SIZE;
let loadStarted = false;
let hasSelected = false;
let pendingWrite = Promise.resolve();

function updateSize(size) {
  if (size === currentSize) return;
  currentSize = size;
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  if (!loadStarted) {
    loadStarted = true;
    AsyncStorage.getItem(STORAGE_KEY).then((saved) => {
      if (!hasSelected && Object.hasOwn(sizes, saved)) updateSize(saved);
    }).catch(() => {
      loadStarted = false;
    });
  }
  return () => { listeners.delete(listener); };
}

function getNextSize(size) {
  return sizeOrder[(sizeOrder.indexOf(size) + 1) % sizeOrder.length];
}

function cycleSize() {
  const next = getNextSize(currentSize);
  hasSelected = true;
  updateSize(next);
  // Persist rapid selections in the order in which the user made them.
  pendingWrite = pendingWrite
    .then(() => AsyncStorage.setItem(STORAGE_KEY, next))
    .catch(() => { console.warn("タグサイズの設定を端末に保存できませんでした。"); });
}

const getSize = () => currentSize;
const getDefaultSize = () => DEFAULT_SIZE;

export function useVideoTagSize() {
  const size = useSyncExternalStore(subscribe, getSize, getDefaultSize);
  return { size, cycleSize };
}

export function getCompactTagLayout(size, { viewing = false, landscape = false } = {}) {
  const preset = sizes[size];
  if (!preset?.gap) return null;
  const { fontSize, viewingFontSize, gap, minHeight, minWidth, paddingHorizontal, landscapePaddingHorizontal, paddingVertical } = preset;
  return {
    gap,
    button: {
      minHeight, minWidth, paddingVertical,
      paddingHorizontal: landscape ? landscapePaddingHorizontal : paddingHorizontal,
      justifyContent: "center",
    },
    text: { fontSize: viewing ? viewingFontSize : fontSize },
  };
}

export function VideoTagSizeButton({ dark = false, style }) {
  const { size, cycleSize } = useVideoTagSize();
  const label = sizes[size].label;
  const nextLabel = sizes[getNextSize(size)].label;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`タグサイズ ${label}`}
      accessibilityHint={`タグサイズを「${nextLabel}」に切り替えます`}
      onPress={cycleSize}
      style={[styles.button, dark && styles.darkButton, style]}
    >
      <Text style={[styles.buttonText, dark && styles.darkButtonText]}>タグサイズ {label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: { alignSelf: "flex-start", minHeight: 32, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 8, borderRadius: 6, backgroundColor: "#e2e8f0" },
  darkButton: { backgroundColor: "#334155" },
  buttonText: { color: "#075985", fontSize: 12, fontWeight: "bold" },
  darkButtonText: { color: "#e2e8f0" },
});
