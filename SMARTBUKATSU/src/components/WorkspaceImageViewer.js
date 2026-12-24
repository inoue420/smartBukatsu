import React from "react";
import { Modal, View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import ZoomableImage from "./ZoomableImage";

export default function WorkspaceImageViewer({ image, close, onLoad, onError }) {
  return (
    <Modal visible onRequestClose={close} animationType="fade">
      <SafeAreaView style={{ flex: 1, backgroundColor: "#101820" }}>
        <TouchableOpacity onPress={close} style={{ padding: 18, alignSelf: "flex-end" }}>
          <Text style={{ color: "white", fontSize: 17 }}>閉じる　×</Text>
        </TouchableOpacity>
        {image ? <ZoomableImage uri={image} onLoad={onLoad} onError={onError} style={{ flex: 1 }} /> :
          <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color="white" /></View>}
      </SafeAreaView>
    </Modal>
  );
}
