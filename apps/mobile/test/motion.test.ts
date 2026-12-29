import { expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AccessibilityInfo: {}, Animated: {}, Easing: {} }));
const { swing, track } = await import("../src/motion");

it("plays each turn in order over one run of the clock, and joins up where it starts again", () => {
  for (const { inputRange, outputRange } of [swing(3, -1.8, 2), track(2, [[0, 1], [0.92, 1], [0.95, 0.1], [1, 1]])]) {
    expect(inputRange[0]).toBe(0);
    expect(inputRange.at(-1)).toBe(1);
    expect(inputRange).toEqual(inputRange.toSorted((left, right) => left - right));
    expect(outputRange).toHaveLength(inputRange.length);
    expect(outputRange.at(-1)).toBeCloseTo(outputRange[0]!);
  }
});
