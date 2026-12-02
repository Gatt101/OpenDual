import { StyleSheet } from "react-native";

// The desktop's palette, so both feel like one product.
export const colors = {
  paper: "#f8f5ed",
  surface: "#f2eee3",
  rail: "#172520",
  railInk: "#eef3e6",
  ink: "#22312c",
  muted: "#57645e",
  line: "#d9d8cd",
  green: "#cced8c",
  greenInk: "#21331f",
  warn: "#814223",
};

export const shared = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.rail,
  },
  headerTitle: { color: colors.railInk, fontSize: 18, fontWeight: "700", flexShrink: 1 },
  headerAction: { color: colors.green, fontSize: 15, fontWeight: "600", padding: 4 },
  button: { backgroundColor: colors.rail, borderRadius: 8, paddingVertical: 11, paddingHorizontal: 16, alignItems: "center" },
  buttonText: { color: colors.railInk, fontSize: 15, fontWeight: "700" },
  buttonLine: { borderColor: colors.line, borderWidth: 1, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 14, alignItems: "center" },
  buttonLineText: { color: colors.ink, fontSize: 15, fontWeight: "600" },
  error: { color: colors.warn, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  input: {
    borderColor: colors.line, borderWidth: 1, borderRadius: 8, backgroundColor: "#fff",
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: colors.ink,
  },
});
