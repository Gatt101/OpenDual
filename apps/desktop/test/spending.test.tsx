import { keepLimits, limitName, usageRows } from "@opendual/conversation";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Spending } from "@opendual/protocol";
import { UsageCard, UsageNow } from "../src/renderer/usage.tsx";
import { costText, DailyChart } from "../src/renderer/spending.tsx";
import { byModel, costOf, roundUp, spendingCsv, totalOf } from "../src/shared/spending.ts";

const id = "11111111-1111-4111-8111-111111111111";
const row = { day: "2026-12-15", counterpartId: id, provider: "anthropic", model: "claude-opus-5-5", inputTokens: 1_000_000, outputTokens: 100_000 };
const other = { ...row, day: "2026-12-16", provider: "codex", model: "gpt", inputTokens: 10, outputTokens: 5 };

it("estimates cost only for models it has a price for", () => {
  expect(costOf(row)).toBeCloseTo(6);
  expect(costOf({ ...row, model: "claude-opus-5-6" })).toBeCloseTo(6);
  expect(costOf({ ...row, model: "claude-sonnet-5-6" })).toBeCloseTo(3);
  expect(costOf({ ...row, model: "claude-haiku-4-5-20251001" })).toBeCloseTo(1.5);
  expect(costOf({ ...row, provider: "openai-compatible" })).toBeUndefined();
  expect(costOf({ ...row, model: "constructor" })).toBeUndefined();
  expect(costText(totalOf([row]))).toBe("About $6.00");
  expect(costText(totalOf([row, other]))).toBe("About $6.00 + unpriced");
  expect(costText(totalOf([other]))).toBe("No price");
  expect(costText(totalOf([{ ...row, inputTokens: 1, outputTokens: 0 }]))).toBe("Under $0.01");
  expect(byModel([other, row, row]).map(({ model, tokens }) => [model, tokens])).toEqual([["claude-opus-5-5", 2_200_000], ["gpt", 15]]);
  expect([0, 1, 1_100_000, 4_999, 9_999].map(roundUp)).toEqual([1, 1, 2_000_000, 5_000, 10_000]);
});

it("exports a file a spreadsheet opens without running anything in it", () => {
  const lines = spendingCsv([row, other], () => '=HYPERLINK("x")').split("\r\n");
  expect(lines[1]).toBe('"2026-12-15","\'=HYPERLINK(""x"")","anthropic","claude-opus-5-5",1000000,100000,"6.000000"');
  expect(lines[2]).toMatch(/,10,5,""$/);
});

it("draws one bar a day, scaled to the busiest", () => {
  const spending: Spending = { days: ["2026-12-14", "2026-12-15", "2026-12-16"], rows: [row, other] };
  const html = renderToStaticMarkup(<DailyChart spending={spending} />);
  expect(html.match(/class="spend-day"/g)).toHaveLength(3);
  expect(html).toMatch(/height:55(\.0+\d)?%/);
  expect(html).toContain("busiest day");
});

it("opens from beside the message box what is left of a plan, or of an API key and what it used today", () => {
  const usage = { id: "codex", name: "ChatGPT subscription", note: null, tokens: { today: 1_500, month: 9_000 }, amounts: [],
    limits: [{ minutes: 300, usedPercent: 41.6, resetsAt: null }, { minutes: 10_080, usedPercent: 7, resetsAt: null }] };
  const plan = renderToStaticMarkup(<UsageNow usage={usage} open={() => {}} />);
  expect(plan).toMatch(/popoverTarget="([^"]+)".*<div id="\1" popover="auto"/i);
  for (const text of ["5-hour limit", "58% left", "Weekly limit", "93% left", "This chat", "Loading your other services", "See all usage"]) expect(plan).toContain(text);
  expect(plan).not.toContain("composer-usage-low");
  expect(renderToStaticMarkup(<UsageNow usage={{ ...usage, limits: [{ minutes: 300, usedPercent: 88, resetsAt: null }] }} open={() => {}} />)).toContain("composer-usage-low");
  const all = renderToStaticMarkup(<UsageNow usage={usage} open={() => {}} others={[usage, { ...usage, id: "deepseek", name: "DeepSeek", limits: [], amounts: [{ label: "Credits left", value: "$4.20" }] }]} />);
  expect(all.match(/<li>/g)).toHaveLength(2);
  expect(all).toMatch(/ChatGPT subscription.*This chat.*DeepSeek.*\$4\.20/);
  expect(all).not.toContain("Loading your other services");
  expect(renderToStaticMarkup(<UsageNow usage={usage} open={() => {}} problem />)).toContain("Could not load your other services.");
  const failed = renderToStaticMarkup(<UsageNow usage={{ ...usage, limits: [], note: "Could not ask ChatGPT." }} open={() => {}} others={[]} problem />);
  for (const text of ["Could not ask ChatGPT.", "these numbers may be old"]) expect(failed).toContain(text);
  const key = { ...usage, limits: [] };
  const rows = (of: Parameters<typeof usageRows>[0], cost?: string) => usageRows(of, 0, cost).map(({ label, value }) => `${label} ${value}`);
  expect(rows(key)).toEqual(["Used today 1.5K tokens"]);
  expect(keepLimits(usage, key, 0)).toBe(usage);
  expect(keepLimits({ ...usage, limits: [{ minutes: 300, usedPercent: 88, resetsAt: 1 }] }, key, 2)).toBe(key);
  expect(keepLimits(usage, { ...key, id: "deepseek" }, 0).id).toBe("deepseek");
  expect(rows(key, "About $0.42")).toEqual(["Used today About $0.42"]);
  expect(rows({ ...key, amounts: [{ label: "Credits left", value: "$4.20" }] })).toEqual(["Credits left $4.20", "Used today 1.5K tokens"]);
  expect(rows({ ...key, amounts: [{ label: "Left on this key", value: "$9.00" }, { label: "Spent today", value: "$0.40" }] })).toEqual(["Left on this key $9.00", "Spent today $0.40"]);
});

it("shows a plan's limits, credits and tokens in words", () => {
  const now = new Date(2026, 11, 24, 9).getTime();
  const html = renderToStaticMarkup(<UsageCard now={now} usage={{ id: "codex", name: "ChatGPT subscription", note: null, tokens: { today: 1_500, month: 2_000_000 },
    limits: [{ minutes: 300, usedPercent: 41.6, resetsAt: now + 3_600_000 }, { minutes: 10_080, usedPercent: 7, resetsAt: now + 3 * 86_400_000 }], amounts: [{ label: "Extra credits", value: "12.5" }] }} />);
  for (const text of ["5-hour limit", "58% left", 'aria-valuenow="58"', "Resets at ", "Weekly limit", "Resets Sun", "Extra credits", "12.5", "1.5K tokens today · 2M in 30 days"]) expect(html).toContain(text);
  expect([1_440, 60, 4_320, null].map(limitName)).toEqual(["Daily limit", "Hourly limit", "3-day limit", "Limit"]);
});
