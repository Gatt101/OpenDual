import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

/**
 * How much of the app Android's keyboard covers, above the navigation buttons. The app is drawn edge to edge, so Android no
 * longer makes the window smaller for the keyboard: the app has to end above it by itself. 0 on iOS, where screens do this.
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const shown = Keyboard.addListener("keyboardDidShow", ({ endCoordinates }) => setHeight(Math.max(0, endCoordinates.height)));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  return height;
}
