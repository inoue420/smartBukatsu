import React from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { authMethodLabels, PASSWORD } from "../services/socialAuth";

export default function AccountReauthenticationFields({ methods, method, setMethod, password, setPassword, busy }) {
  if (!methods.length) return <Text style={styles.description}>連携済みのログイン方法を利用できる端末で本人確認してください。</Text>;
  return (
    <View style={styles.fields}>
      <Text style={styles.description}>本人確認に使うログイン方法</Text>
      <View style={styles.methods}>
        {methods.map(id => (
          <TouchableOpacity key={id} accessibilityRole="radio" accessibilityState={{ checked: id === method }}
            style={[styles.method, id === method && styles.selected]} disabled={busy}
            onPress={() => { setMethod(id); setPassword(""); }}>
            <Text>{authMethodLabels[id]}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {method === PASSWORD && <TextInput style={styles.password} value={password} onChangeText={setPassword}
        accessibilityLabel="現在のパスワード" placeholder="現在のパスワード" secureTextEntry autoCapitalize="none"
        autoComplete="current-password" textContentType="password" autoCorrect={false} editable={!busy} />}
    </View>
  );
}

const styles = StyleSheet.create({
  description: { color: "#444", fontSize: 13, marginBottom: 8, lineHeight: 19 },
  fields: { marginBottom: 12 },
  methods: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  method: { borderWidth: 1, borderColor: "#b8c6bb", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  selected: { borderColor: "#217842", backgroundColor: "#e4f5e9" },
  password: { borderWidth: 1, borderColor: "#b8c6bb", borderRadius: 8, padding: 10, marginTop: 10 },
});
