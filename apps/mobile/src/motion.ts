// How a bot's picture moves on the phone. One clock per picture, run by Android itself, drives every part of it.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";

// Still until the phone says otherwise, so nothing moves even once for an owner who turned animations off.
let still = true;
let watching = false;
const listeners = new Set<() => void>();
const set = (reduced: boolean) => { still = reduced; for (const listener of listeners) listener(); };
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!watching) {
    watching = true;
    AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    void AccessibilityInfo.isReduceMotionEnabled().then(set).catch(() => undefined);
  }
  return () => void listeners.delete(listener);
}
/** Whether the owner turned animations off on this phone. */
export const useStill = () => useSyncExternalStore(subscribe, () => still);

/** Runs from 0 to 1 again and again, or stays at 0. */
export function useClock(period: number, moving: boolean): Animated.Value {
  const clock = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!moving) return;
    const loop = Animated.loop(Animated.timing(clock, { toValue: 1, duration: period, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); clock.setValue(0); };
  }, [clock, period, moving]);
  return clock;
}

export interface Track { inputRange: number[]; outputRange: number[] }

/** `stops` are [moment, value] over one turn, played `turns` times in each run of the clock. */
export function track(turns: number, stops: readonly (readonly [number, number])[]): Track {
  const points = Array.from({ length: turns }, (_, turn) => stops.map(([at, value]) => [(turn + at) / turns, value] as const)).flat();
  return { inputRange: points.map(([at]) => at), outputRange: points.map(([, value]) => value) };
}

/** Eases from one value to the other and back, starting and ending at the first. */
export const swing = (turns: number, from: number, to: number): Track =>
  track(turns, Array.from({ length: 9 }, (_, step) => [step / 8, from + (to - from) * (1 - Math.cos(step * Math.PI / 4)) / 2] as const));
