import { avatarOf, colorKey, colorOf, worn } from "@opendual/conversation";
import type { PhoneCounterpart } from "@opendual/protocol/companion";
import { useEffect, useRef, useState } from "react";
import { Image, View, type ViewStyle } from "react-native";
import { AvatarArt, avatarPalette, avatarPresetShape, type AvatarShape } from "./avatar-art";
import { MascotArt } from "./Mascot";
import { useTheme } from "./theme";

function shapeRadius(shape: AvatarShape, size: number): ViewStyle {
  switch (shape) {
    case "squircle": return { borderRadius: Math.round(size * 0.28) };
    case "arch": return {
      borderTopLeftRadius: Math.round(size * 0.48),
      borderTopRightRadius: Math.round(size * 0.48),
      borderBottomLeftRadius: Math.round(size * 0.2),
      borderBottomRightRadius: Math.round(size * 0.2),
    };
    case "pebble": return {
      borderTopLeftRadius: Math.round(size * 0.56),
      borderTopRightRadius: Math.round(size * 0.42),
      borderBottomRightRadius: Math.round(size * 0.48),
      borderBottomLeftRadius: Math.round(size * 0.52),
    };
    case "diamond": return {
      borderTopLeftRadius: Math.round(size * 0.14),
      borderTopRightRadius: Math.round(size * 0.42),
      borderBottomRightRadius: Math.round(size * 0.14),
      borderBottomLeftRadius: Math.round(size * 0.42),
    };
    default: return { borderRadius: size / 2 };
  }
}

type AvatarState = "idle" | "working" | "waiting";

/** Whether work ended a moment ago. */
function useJustDone(state: AvatarState): boolean {
  const before = useRef(state);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const finished = before.current === "working" && state === "idle";
    before.current = state;
    setDone(finished);
    if (!finished) return;
    const timer = setTimeout(() => setDone(false), 1_600);
    return () => clearTimeout(timer);
  }, [state]);
  return done;
}

/** A counterpart's face: its mascot, or the desktop's paper character or uploaded image, shaped and coloured to match. */
export function Avatar({ profile, size, state = "idle", pleased, held }: {
  profile: PhoneCounterpart;
  size: number;
  state?: AvatarState;
  /** Its latest work went well, so a mascot cheers when that ends. */
  pleased?: boolean;
  /** Never moves, as one of many choices side by side. */
  held?: boolean;
}) {
  const { tokens, scheme } = useTheme();
  const done = useJustDone(state);
  const current = avatarOf(profile);
  const color = colorOf(profile);
  if (current.kind === "mascot") {
    const act = done && pleased ? "done" : state;
    return <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <MascotArt key={act} mascot={worn(current, colorKey(profile))} color={color} size={size} act={act} dark={scheme === "dark"} held={held} />
    </View>;
  }
  const palette = avatarPalette(color);
  const shape: AvatarShape = current.kind === "preset" ? avatarPresetShape(current.id) : "circle";
  const ringColor = state === "waiting" ? tokens.warn : state === "working" ? tokens.live : "rgba(30, 30, 26, 0.14)";
  const ringWidth = state === "idle" ? 1 : 2;
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: palette.bg,
          borderColor: ringColor,
          borderWidth: ringWidth,
        },
        shapeRadius(shape, size),
      ]}
    >
      {current.kind === "upload" ? (
        <Image source={{ uri: current.data }} style={{ width: size, height: size }} resizeMode="cover" />
      ) : (
        <AvatarArt preset={current.id} color={color} size={size} />
      )}
    </View>
  );
}
