import { ArrowLeft, Check, ChevronDown, Minus, Plus } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, BackHandler, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fonts, useTheme } from "./theme";

/** The OpenDual mark: the desktop brand paths verbatim, coloured from the theme. */
export function OpenDualMark({ size = 22 }: { size?: number }) {
  const { tokens } = useTheme();
  const height = size * (803 / 884);
  return (
    <Svg width={size} height={height} viewBox="178 235 884 803" accessibilityElementsHidden>
      <Path fill={tokens.text} d="M420 235L745 235C792 235 831 275 831 325C831 340 824 364 815 378L643 628L685 628L665 656L495 656L673 371L452 371C385 371 330 429 330 500L330 603C330 660 374 706 428 706L594 706L479 867L425 867C289 867 178 754 178 615L178 500C178 354 286 235 420 235Z" />
      <Path fill={tokens.accent} d="M807 440L845 440C965 440 1062 545 1062 675L1062 800C1062 931 957 1038 828 1038L518 1038C481 1038 451 1008 451 970C451 953 464 927 480 911L685 628L785 628L613 895L815 895C869 895 912 850 912 795L912 687C912 637 874 597 828 597L698 597Z" />
    </Svg>
  );
}

export function Header({ title, onBack, actions, subtitle, onSubtitle }: {
  title: string; onBack?: () => void; actions?: ReactNode; subtitle?: string; onSubtitle?: { label: string; press: () => void };
}) {
  const { tokens } = useTheme();
  return (
    <View style={[styles.header, { backgroundColor: tokens.bgRail, borderBottomColor: tokens.line }]}>
      {onBack ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={styles.iconButton}>
          <ArrowLeft size={22} color={tokens.text} />
        </Pressable>
      ) : (
        <View style={styles.headerMark}><OpenDualMark size={26} /></View>
      )}
      <Pressable style={styles.headerCenter} disabled={!onSubtitle} onPress={onSubtitle?.press}
        accessibilityRole={onSubtitle ? "button" : undefined} accessibilityLabel={onSubtitle?.label}>
        <Text style={[styles.headerTitle, { color: tokens.text }]} numberOfLines={1}>{title}</Text>
        {subtitle ? (
          <View style={styles.headerSubtitleRow}>
            <Text style={[styles.headerSubtitle, { color: tokens.text2 }]} numberOfLines={1}>{subtitle}</Text>
            {onSubtitle ? <ChevronDown size={14} color={tokens.text2} /> : null}
          </View>
        ) : null}
      </Pressable>
      {actions ? <View style={styles.headerActions}>{actions}</View> : null}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { tokens } = useTheme();
  return <View style={[styles.card, { backgroundColor: tokens.surface, borderColor: tokens.line }, style]}>{children}</View>;
}

export function Badge({ label, tone = "accent" }: { label: string; tone?: "accent" | "warn" | "muted" }) {
  const { tokens } = useTheme();
  const backgroundColor = tone === "warn" ? tokens.warn : tone === "muted" ? tokens.raised : tokens.accent;
  const color = tone === "muted" ? tokens.text : tokens.onAccent;
  return (
    <View style={[styles.badge, { backgroundColor }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

export function ListRow({ title, subtitle, right, onPress, accessibilityLabel }: {
  title: string; subtitle?: string; right?: ReactNode; onPress?: () => void; accessibilityLabel?: string;
}) {
  const { tokens } = useTheme();
  const content = (
    <>
      <View style={styles.grow}>
        <Text style={[styles.rowTitle, { color: tokens.text }]} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={[styles.rowSubtitle, { color: tokens.text2 }]} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {right}
    </>
  );
  if (!onPress) return <View style={[styles.listRow, { borderBottomColor: tokens.line }]}>{content}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} onPress={onPress}
      style={({ pressed }) => [styles.listRow, { borderBottomColor: tokens.line }, pressed && { backgroundColor: tokens.railHover }]}>
      {content}
    </Pressable>
  );
}

type ButtonVariant = "primary" | "secondary" | "destructive";

export function Button({ label, accessibilityLabel = label, onPress, variant = "primary", disabled, loading, style }: {
  label: string; accessibilityLabel?: string; onPress: () => void; variant?: ButtonVariant; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { tokens } = useTheme();
  const isDisabled = disabled || loading;
  const backgroundColor = variant === "primary" ? tokens.primary : variant === "destructive" ? tokens.warn : "transparent";
  const color = variant === "primary" ? tokens.onPrimary : variant === "destructive" ? tokens.onAccent : tokens.text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: !!isDisabled, busy: !!loading }}
      disabled={isDisabled} onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor, borderColor: variant === "secondary" ? tokens.lineStrong : backgroundColor, opacity: isDisabled ? 0.5 : pressed ? 0.8 : 1 },
        style,
      ]}>
      {loading ? <ActivityIndicator color={color} size="small" /> : <Text style={[styles.buttonText, { color }]}>{label}</Text>}
    </Pressable>
  );
}

export function SwitchRow({ label, subtitle, value, onValueChange, disabled }: {
  label: string; subtitle?: string; value: boolean; onValueChange: (value: boolean) => void; disabled?: boolean;
}) {
  const { tokens } = useTheme();
  return (
    <View style={[styles.listRow, { borderBottomColor: tokens.line, minHeight: 56 }]}>
      <View style={styles.grow}>
        <Text style={[styles.rowTitle, { color: tokens.text }]}>{label}</Text>
        {subtitle ? <Text style={[styles.rowSubtitle, { color: tokens.text2 }]}>{subtitle}</Text> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} disabled={disabled}
        trackColor={{ false: tokens.lineStrong, true: tokens.accent }} thumbColor={tokens.onAccent} />
    </View>
  );
}

export function SegmentedControl<T extends string>({ options, value, onChange, accessibilityLabel }: {
  options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void; accessibilityLabel: string;
}) {
  const { tokens } = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} style={[styles.segmented, { backgroundColor: tokens.raised }]}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={option.label}
            onPress={() => onChange(option.value)} style={[styles.segment, selected && { backgroundColor: tokens.surface }]}>
            <Text style={[styles.segmentText, { color: selected ? tokens.text : tokens.text2, fontFamily: selected ? fonts.semiBold : fonts.sans }]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function BottomSheet({ visible, title, children, onClose }: {
  visible: boolean; title: string; children: ReactNode; onClose: () => void;
}) {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" style={[styles.scrim, { backgroundColor: tokens.scrim }]} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: tokens.surface, paddingBottom: 16 + insets.bottom }]}>
        <View style={[styles.sheetHandle, { backgroundColor: tokens.lineStrong }]} />
        <Text style={[styles.sheetTitle, { color: tokens.text }]}>{title}</Text>
        {children}
      </View>
    </Modal>
  );
}

/** Handles Android's back button while the calling screen is on top. */
export function useBack(onBack: () => void) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { latest.current(); return true; });
    return () => subscription.remove();
  }, []);
}

/** Leaving a form: asks first when something typed would be lost. `sheet` is that question, for the screen to show. */
export function useLeave(changed: boolean, leave: () => void): { back: () => void; sheet: ReactNode } {
  const [asking, setAsking] = useState(false);
  const back = () => { if (changed) setAsking(true); else leave(); };
  useBack(back);
  return {
    back,
    sheet: (
      <BottomSheet visible={asking} title="Leave without saving?" onClose={() => setAsking(false)}>
        <Button label="Keep writing" onPress={() => setAsking(false)} />
        <Button label="Leave" variant="secondary" onPress={() => { setAsking(false); leave(); }} />
      </BottomSheet>
    ),
  };
}

/** A labelled text box. */
export function Field({ label, style, multiline, ...input }: { label: string } & TextInputProps) {
  const { tokens } = useTheme();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: tokens.text }]}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={tokens.text3} multiline={multiline} {...input}
        style={[styles.input, multiline && styles.inputLong, { borderColor: tokens.line, backgroundColor: tokens.field, color: tokens.text }, style]} />
    </View>
  );
}

/** A labelled choice, picked from a list that slides up. */
export function Select<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly { value: T; label: string; detail?: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  const { tokens } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value)?.label ?? "Choose";
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: tokens.text }]}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${current}`} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={() => setOpen(true)}
        style={[styles.input, styles.select, { borderColor: tokens.line, backgroundColor: tokens.field, opacity: disabled ? 0.5 : 1 }]}>
        <Text numberOfLines={1} style={[styles.selectText, { color: tokens.text }]}>{current}</Text>
        <ChevronDown size={18} color={tokens.text2} />
      </Pressable>
      <BottomSheet visible={open} title={label} onClose={() => setOpen(false)}>
        <ScrollView style={styles.options} accessibilityRole="radiogroup">
          {options.map((option) => (
            <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ checked: option.value === value }}
              accessibilityLabel={option.detail ? `${option.label}. ${option.detail}` : option.label}
              onPress={() => { setOpen(false); onChange(option.value); }} style={[styles.option, { borderBottomColor: tokens.line }]}>
              <View style={styles.grow}>
                <Text style={[styles.optionText, { color: tokens.text }]}>{option.label}</Text>
                {option.detail ? <Text style={[styles.rowSubtitle, { color: tokens.text2 }]}>{option.detail}</Text> : null}
              </View>
              {option.value === value ? <Check size={18} color={tokens.accentInk} /> : null}
            </Pressable>
          ))}
        </ScrollView>
      </BottomSheet>
    </View>
  );
}

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** A time of day as "08:05", changed by the hour and by five minutes, so it can never be a time that does not exist. */
export function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const { tokens } = useTheme();
  const [hour = 0, minute = 0] = value.split(":").map(Number);
  const move = (hours: number, minutes: number) => {
    const total = (hour * 60 + minute + hours * 60 + minutes + 1440) % 1440;
    onChange(`${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`);
  };
  const step = (name: string, hours: number, minutes: number, Icon: typeof Plus) => (
    <Pressable accessibilityRole="button" accessibilityLabel={name} onPress={() => move(hours, minutes)} style={[styles.step, { borderColor: tokens.lineStrong, backgroundColor: tokens.surface }]}>
      <Icon size={18} color={tokens.text} />
    </Pressable>
  );
  const unit = (name: string, hours: number, minutes: number) => (
    <View style={styles.unit}>
      {step(`${name} earlier`, -hours, -minutes, Minus)}
      <Text style={[styles.rowSubtitle, { color: tokens.text2 }]}>{name}</Text>
      {step(`${name} later`, hours, minutes, Plus)}
    </View>
  );
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: tokens.text }]}>{label}</Text>
      <Text accessibilityLiveRegion="polite" style={[styles.clock, { color: tokens.text }]}>{clockFormat.format(new Date(2026, 0, 1, hour, minute))}</Text>
      <View style={styles.units}>{unit("Hour", 1, 0)}{unit("5 minutes", 0, 5)}</View>
    </View>
  );
}

export function Banner({ tone = "info", text, actionLabel, onAction }: {
  tone?: "error" | "warn" | "info"; text: string; actionLabel?: string; onAction?: () => void;
}) {
  const { tokens } = useTheme();
  const backgroundColor = tone === "info" ? tokens.bgRail : tokens.warnSurface;
  const borderColor = tone === "info" ? tokens.line : tokens.warnLine;
  const color = tone === "info" ? tokens.text2 : tokens.warn;
  return (
    <View accessibilityLiveRegion="polite" style={[styles.banner, { backgroundColor, borderBottomColor: borderColor }]}>
      <Text style={[styles.bannerText, { color }]}>{text}</Text>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" accessibilityLabel={actionLabel} onPress={onAction} style={styles.bannerAction}>
          <Text style={[styles.bannerActionText, { color: tokens.accentInk }]}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function SkeletonRows({ count = 5 }: { count?: number }) {
  const { tokens } = useTheme();
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={[styles.skeletonRow, { borderBottomColor: tokens.line }]}>
          <View style={[styles.skeletonCircle, { backgroundColor: tokens.raised }]} />
          <View style={styles.grow}>
            <View style={[styles.skeletonBar, { backgroundColor: tokens.raised, width: "70%" }]} />
            <View style={[styles.skeletonBar, { backgroundColor: tokens.raised, width: "45%" }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

export function EmptyState({ title, body, actionLabel, onAction }: {
  title: string; body: string; actionLabel?: string; onAction?: () => void;
}) {
  const { tokens } = useTheme();
  return (
    <View style={styles.stateBox}>
      <Text style={[styles.stateTitle, { color: tokens.text }]}>{title}</Text>
      <Text style={[styles.stateBody, { color: tokens.text2 }]}>{body}</Text>
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} style={styles.stateAction} /> : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { tokens } = useTheme();
  return (
    <View style={styles.stateBox}>
      <Text style={[styles.stateTitle, { color: tokens.text }]}>Couldn’t load this</Text>
      <Text style={[styles.stateBody, { color: tokens.warn }]}>{message}</Text>
      <Button label="Retry" onPress={onRetry} style={styles.stateAction} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row", alignItems: "center", paddingHorizontal: 8, minHeight: 56,
    borderBottomWidth: 1, gap: 4,
  },
  headerMark: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  headerActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, minWidth: 48, minHeight: 48 },
  headerCenter: { flex: 1, minHeight: 48, justifyContent: "center", paddingHorizontal: 4 },
  headerSubtitleRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  headerTitle: { fontSize: 17, fontFamily: fonts.semiBold },
  headerSubtitle: { fontSize: 12, fontFamily: fonts.sans, flexShrink: 1 },
  iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  badge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, minHeight: 20, alignItems: "center", justifyContent: "center" },
  badgeText: { fontSize: 12, fontFamily: fonts.bold },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 8, minHeight: 56, borderBottomWidth: 1 },
  grow: { flex: 1 },
  rowTitle: { fontSize: 16, fontFamily: fonts.semiBold, lineHeight: 22 },
  rowSubtitle: { fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 },
  button: { minHeight: 48, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  buttonText: { fontSize: 15, fontFamily: fonts.semiBold },
  segmented: { flexDirection: "row", borderRadius: 10, padding: 3, gap: 3 },
  segment: { flex: 1, minHeight: 48, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  segmentText: { fontSize: 14 },
  field: { gap: 6 },
  fieldLabel: { fontSize: 15, fontFamily: fonts.semiBold },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, fontSize: 16, fontFamily: fonts.sans },
  inputLong: { minHeight: 110, paddingVertical: 10, textAlignVertical: "top" },
  select: { flexDirection: "row", alignItems: "center", gap: 8 },
  selectText: { flex: 1, fontSize: 16, fontFamily: fonts.sans },
  options: { maxHeight: 420 },
  option: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  optionText: { fontSize: 16, fontFamily: fonts.medium },
  clock: { fontSize: 30, fontFamily: fonts.display },
  units: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  unit: { flexDirection: "row", alignItems: "center", gap: 10 },
  step: { width: 48, height: 48, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  scrim: { flex: 1 },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 20, paddingTop: 10, gap: 12 },
  sheetHandle: { width: 44, height: 5, borderRadius: 3, alignSelf: "center" },
  sheetTitle: { fontSize: 18, fontFamily: fonts.semiBold, textAlign: "center" },
  banner: { paddingHorizontal: 16, paddingVertical: 12, gap: 6, borderBottomWidth: 1, flexDirection: "row", alignItems: "center" },
  bannerText: { fontSize: 14, fontFamily: fonts.sans, lineHeight: 20, flex: 1 },
  bannerAction: { minHeight: 48, justifyContent: "center", paddingHorizontal: 8 },
  bannerActionText: { fontSize: 14, fontFamily: fonts.bold, textDecorationLine: "underline" },
  skeletonRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1 },
  skeletonCircle: { width: 44, height: 44, borderRadius: 22 },
  skeletonBar: { height: 14, borderRadius: 7, marginVertical: 4 },
  stateBox: { padding: 24, gap: 10, alignItems: "center" },
  stateTitle: { fontSize: 17, fontFamily: fonts.semiBold, textAlign: "center" },
  stateBody: { fontSize: 14, fontFamily: fonts.sans, lineHeight: 20, textAlign: "center" },
  stateAction: { marginTop: 8, minWidth: 140 },
});
