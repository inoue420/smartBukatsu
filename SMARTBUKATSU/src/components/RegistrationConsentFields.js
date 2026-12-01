import React from "react";
import { Alert, Linking, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { MINIMUM_USER_AGE, SMARTBUKATSU_PRIVACY_URL, SMARTBUKATSU_TERMS_URL } from "../legal";

export default function RegistrationConsentFields({
  eligibilityConfirmed, setEligibilityConfirmed, legalAccepted, setLegalAccepted,
}) {
  const openLegalPage = async (url, pageName) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        "ページを開けません",
        `${pageName}を開けませんでした。通信環境をご確認ください。`,
      );
    }
  };
  return (
    <View style={styles.consentContainer}>
      <TouchableOpacity
        style={styles.consentRow}
        onPress={() => setEligibilityConfirmed((value) => !value)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: eligibilityConfirmed }}
      >
        <View
          style={[
            styles.checkbox,
            eligibilityConfirmed && styles.checkboxChecked,
          ]}
        >
          {eligibilityConfirmed && (
            <Text style={styles.checkboxMark}>✓</Text>
          )}
        </View>
        <Text style={styles.consentText}>
          私は{MINIMUM_USER_AGE}
          歳以上です。18歳未満の場合は、保護者または所属団体責任者の同意・管理のもとで利用します。
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.consentRow}
        onPress={() => setLegalAccepted((value) => !value)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: legalAccepted }}
      >
        <View
          style={[
            styles.checkbox,
            legalAccepted && styles.checkboxChecked,
          ]}
        >
          {legalAccepted && <Text style={styles.checkboxMark}>✓</Text>}
        </View>
        <Text style={styles.consentText}>
          利用規約とプライバシーポリシーに同意します。
        </Text>
      </TouchableOpacity>

      <View style={styles.legalLinksRow}>
        <TouchableOpacity
          onPress={() =>
            openLegalPage(SMARTBUKATSU_TERMS_URL, "利用規約")
          }
        >
          <Text style={styles.legalLink}>利用規約を確認</Text>
        </TouchableOpacity>
        <Text style={styles.legalLinkSeparator}>／</Text>
        <TouchableOpacity
          onPress={() =>
            openLegalPage(
              SMARTBUKATSU_PRIVACY_URL,
              "プライバシーポリシー",
            )
          }
        >
          <Text style={styles.legalLink}>
            プライバシーポリシーを確認
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  consentContainer: {
    marginTop: 2,
    marginBottom: 4,
    padding: 12,
    backgroundColor: "#f7fbf8",
    borderWidth: 1,
    borderColor: "#d6eadc",
    borderRadius: 10,
  },
  consentRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginBottom: 12,
  },
  checkbox: {
    width: 22,
    height: 22,
    marginRight: 10,
    borderWidth: 1,
    borderColor: "#9aa5a0",
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
  },
  checkboxChecked: {
    backgroundColor: "#27ae60",
    borderColor: "#27ae60",
  },
  checkboxMark: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 15,
    lineHeight: 18,
  },
  consentText: {
    flex: 1,
    color: "#444",
    fontSize: 12,
    lineHeight: 18,
  },
  legalLinksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
  },
  legalLink: {
    color: "#1677c8",
    fontSize: 12,
    fontWeight: "bold",
    textDecorationLine: "underline",
  },
  legalLinkSeparator: {
    color: "#888",
    fontSize: 12,
  },
});
