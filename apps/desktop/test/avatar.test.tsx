import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  MAX_AVATAR_DATA_URL, counterpartAvatarPresets, counterpartAvatarSchema, counterpartColors, counterpartProfileSchema, isAvatarImageDataUrl, mascotBodies, mascotFor, type CounterpartAvatar,
} from "@opendual/protocol";
import { avatarOf, avatarPresetForTemplate, defaultAvatarPreset } from "@opendual/conversation";
import { Avatar } from "../src/renderer/identity.tsx";
import { AvatarPicker } from "../src/renderer/avatar-picker.tsx";
import { avatarPresetMeta, avatarPresets } from "../src/renderer/avatar-art.tsx";
import { AVATAR_PIXELS, MAX_AVATAR_FILE_BYTES, readAvatarFile, type AvatarRenderer } from "../src/renderer/avatar-upload.ts";

const encode = (type: string, bytes: number[]) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
const png = encode("image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpeg = encode("image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const webp = encode("image/webp", [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const jsx = [0x3c, 0x73, 0x76, 0x67, 0x3e, 0x3c, 0x2f, 0x73, 0x76, 0x67, 0x3e];

it("accepts JPEG, PNG and WebP by their real bytes and refuses anything else", () => {
  expect(isAvatarImageDataUrl(png)).toBe(true);
  expect(isAvatarImageDataUrl(jpeg)).toBe(true);
  expect(isAvatarImageDataUrl(webp)).toBe(true);
  expect(isAvatarImageDataUrl(encode("image/png", jsx))).toBe(false);
  expect(isAvatarImageDataUrl(encode("image/jpeg", [0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  expect(isAvatarImageDataUrl(encode("image/webp", [0x52, 0x49, 0x46, 0x46]))).toBe(false);
  expect(isAvatarImageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(false);
  expect(isAvatarImageDataUrl("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")).toBe(false);
  expect(isAvatarImageDataUrl("https://example.com/me.png")).toBe(false);
  expect(isAvatarImageDataUrl(`data:image/png;base64,${"A".repeat(MAX_AVATAR_DATA_URL)}`)).toBe(false);

  expect(counterpartAvatarSchema.safeParse({ kind: "preset", id: "spark" }).success).toBe(true);
  expect(counterpartAvatarSchema.safeParse({ kind: "preset", id: "missing" }).success).toBe(false);
  expect(counterpartAvatarSchema.safeParse({ kind: "upload", data: png }).success).toBe(true);
  expect(counterpartAvatarSchema.safeParse({ kind: "upload", data: png, extra: true }).success).toBe(false);
  expect(counterpartAvatarSchema.safeParse({ kind: "upload", data: encode("image/png", jsx) }).success).toBe(false);
  expect(counterpartProfileSchema.safeParse({ id: "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10", name: "Dev", role: "Dev", templateId: "custom", templateVersion: 1, revision: 1, style: "Plain", responsibilities: [], model: { kind: "inherit" }, mode: "copilot", status: "active", avatar: { kind: "preset", id: "comet" } }).success).toBe(true);
});

it("gives every profile one consistent avatar, preferring its saved choice and role", () => {
  expect(avatarPresetForTemplate("researcher")).toBe("orbit");
  expect(avatarPresetForTemplate("unknown")).toBe("sprout");
  const id = "6f1c1c7e-8f0a-4f43-9d55-2f6e3f0f2a10";
  expect(defaultAvatarPreset({ id })).toBe(defaultAvatarPreset({ id }));
  expect(counterpartAvatarPresets).toContain(defaultAvatarPreset({ id }));
  expect(avatarOf({ id, templateId: "researcher" })).toEqual({ kind: "preset", id: "orbit" });
  expect(avatarOf({ id, avatar: { kind: "preset", id: "wave" } })).toEqual({ kind: "preset", id: "wave" });
  expect(avatarOf({ id, avatar: { kind: "upload", data: png } })).toEqual({ kind: "upload", data: png });
});

it("draws built-in faces and uploaded pictures in the same round frame", () => {
  const preset = renderToStaticMarkup(<Avatar profile={{ name: "Atlas", color: "sky", templateId: "researcher" }} size={40} />);
  expect(preset).toContain("avatar avatar-preset");
  expect(preset).toContain("avatar-shape-circle");
  expect(preset).toContain("avatar-anim-orbit");
  expect(preset).toContain("--av-delay:");
  expect(preset).toContain("<svg class=\"avatar-art\"");
  expect(preset).toContain("width:40px;height:40px");
  expect(preset).toContain("--cp:");
  expect(preset).not.toContain(">A<");

  const working = renderToStaticMarkup(<Avatar profile={{ name: "Atlas", color: "sky", templateId: "researcher" }} size={34} state="working" />);
  expect(working).toContain("avatar-state-working");

  const upload = renderToStaticMarkup(<Avatar profile={{ name: "Atlas", color: "coral" }} avatar={{ kind: "upload", data: png }} size={52} />);
  expect(upload).toContain("avatar avatar-upload");
  expect(upload).toContain(`<img src="${png}" alt="" draggable="false"`);
  expect(upload).not.toContain("<svg");
});

it("draws a mascot without a frame, and shows on it what the bot is doing", () => {
  const mascot = mascotFor({ templateId: "inbox-sorter" });
  const draw = (props: object = {}) => renderToStaticMarkup(<Avatar profile={{ name: "Inbox", color: "coral", avatar: mascot }} size={48} {...props} />);
  expect(draw()).toMatch(/class="avatar avatar-mascot mascot-curious"/);
  expect(draw({ size: 28 })).toContain("mascot-small");
  expect(draw({ state: "waiting" })).toContain("avatar-state-waiting");
  expect(draw({ avatar: { ...mascot, second: "ink" } })).toContain("fill:var(--mascot-ink)");
  // The second colour is never the main one, whichever screen or app picked them.
  expect(renderToStaticMarkup(<Avatar profile={{ color: "coral", avatar: { ...mascot, second: "coral" } }} />)).toContain("fill:var(--mascot-ink)");
  // Two on one page must not share their cut-outs.
  const both = renderToStaticMarkup(<><Avatar profile={{ avatar: mascot }} /><Avatar profile={{ avatar: mascot }} /></>);
  const cuts = [...both.matchAll(/<clipPath id="([^"]+)"/g)].map(([, cut]) => cut);
  expect(new Set(cuts).size).toBe(4);
  for (const cut of cuts) expect(both).toContain(`url(#${cut})`);
});

it("opens the picker on a mascot with every part to choose", () => {
  const avatar = mascotFor({ templateId: "outreach-writer" });
  const html = renderToStaticMarkup(<AvatarPicker avatar={avatar} profile={{ name: "Writer", color: "amber" }} close={() => {}} confirm={() => {}} />);
  for (const legend of ["Mascot", "Main colour", "Second colour", "Eyes", "Movement", "Paper characters"]) expect(html).toContain(`<legend>${legend}</legend>`);
  expect(html).toContain("Mascot · Pip");
  expect([...html.matchAll(/checked="" value="([a-z]+)"/g)].map(([, value]) => value)).toEqual(["pip", "amber", "coral", "keen", "lively"]);
});

it("centres, crops and shrinks an uploaded picture to a small square JPEG", async () => {
  const calls: unknown[] = [];
  let closed = false;
  const source = { width: 400, height: 200, close: () => { closed = true; } };
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      set fillStyle(value: string) { calls.push(["fill", value]); },
      fillRect: (x: number, y: number, width: number, height: number) => calls.push(["fillRect", x, y, width, height]),
      drawImage: (image: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) =>
        calls.push(["drawImage", image, sx, sy, sw, sh, dx, dy, dw, dh]),
    }),
    toDataURL: (type?: string, quality?: number) => { calls.push(["toDataURL", type, quality]); return jpeg; },
  };
  const renderer: Partial<AvatarRenderer> = {
    decode: async () => source,
    createCanvas: () => canvas as unknown as ReturnType<AvatarRenderer["createCanvas"]>,
  };
  const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], "team photo.jpg", { type: "image/jpeg" });
  expect(await readAvatarFile(file, renderer)).toEqual({ kind: "upload", data: jpeg });
  expect(canvas.width).toBe(AVATAR_PIXELS);
  expect(canvas.height).toBe(AVATAR_PIXELS);
  expect(calls).toEqual([
    ["fill", "#fff"],
    ["fillRect", 0, 0, 192, 192],
    ["drawImage", source, 100, 0, 200, 200, 0, 0, 192, 192],
    ["toDataURL", "image/jpeg", 0.86],
  ]);
  expect(closed).toBe(true);
});

it("refuses empty, oversized, wrong-format or broken uploads with a clear reason", async () => {
  const file = (name: string, type: string, size = 16) => ({ name, type, size } as File);
  await expect(readAvatarFile(file("logo.svg", "image/svg+xml"))).rejects.toThrow("logo.svg needs to be a JPG, PNG or WebP image.");
  await expect(readAvatarFile(file("empty.png", "image/png", 0))).rejects.toThrow("empty.png is empty.");
  await expect(readAvatarFile(file("huge.png", "image/png", MAX_AVATAR_FILE_BYTES + 1))).rejects.toThrow("huge.png is too large");
  await expect(readAvatarFile(file("broken.jpg", "image/jpeg"), { decode: async () => { throw new Error("bad"); } }))
    .rejects.toThrow("broken.jpg can't be opened as an image.");
  const wrong = await readAvatarFile(file("me.jpg", "image/jpeg"), {
    decode: async () => ({ width: 100, height: 100 }),
    createCanvas: () => ({ width: 0, height: 0, getContext: () => null, toDataURL: () => jpeg }),
  }).catch((error: unknown) => error);
  expect(wrong).toBeInstanceOf(Error);
  expect((wrong as Error).message).toContain("could not prepare");
  const spoofed = await readAvatarFile(file("me.jpg", "image/jpeg"), {
    decode: async () => ({ width: 100, height: 100 }),
    createCanvas: () => ({
      width: 0, height: 0,
      getContext: () => ({ fillStyle: "", fillRect: () => {}, drawImage: () => {} }),
      toDataURL: () => "data:image/jpeg;base64,AAAA",
    }),
  }).catch((error: unknown) => error);
  expect((spoofed as Error).message).toContain("could not be prepared");
});

it("opens the avatar picker on the current choice with the whole pack, upload and review actions", () => {
  const profile = { name: "Atlas", color: "lilac" as const, templateId: "researcher" };
  const html = renderToStaticMarkup(<AvatarPicker avatar={{ kind: "preset", id: "orbit" }} profile={profile} close={() => {}} confirm={() => {}} />);
  expect(html).toContain("<dialog");
  expect(html).toContain("Choose avatar");
  expect(html).toContain("Atlas");
  expect(html).toContain("Built-in · Orbit · Round");
  expect(html).toContain("avatar-size-strip");
  expect(new Set(avatarPresets.map(({ shape }) => shape)).size).toBe(5);
  expect(new Set(avatarPresets.map(({ scale }) => scale)).size).toBe(3);
  expect(new Set(avatarPresets.map(({ anim }) => anim)).size).toBe(6);
  expect(avatarPresets.length).toBeGreaterThanOrEqual(20);
  expect(avatarPresetMeta("owl").shape).toBe("arch");
  expect(html).toContain("Upload image");
  expect(html).toContain("JPG, PNG or WebP, up to 12 MB. Cropped to a centred square.");
  expect(html).toContain("accept=\"image/jpeg,image/png,image/webp\"");
  expect(html).toContain("Use avatar");
  expect(html).toContain("Cancel");
  expect(html.match(/type="radio"/g)).toHaveLength(avatarPresets.length + mascotBodies.length + counterpartColors.length);
  expect(html).not.toContain("<legend>Eyes</legend>");
  expect(avatarPresets.map(({ id }) => id)).toEqual([...counterpartAvatarPresets]);
  for (const { label } of avatarPresets) expect(html).toContain(`>${label}</span>`);
  expect(html).toMatch(/checked="" value="orbit"/);
  expect([...html.matchAll(/checked="" value="([a-z]+)"/g)].map(([, value]) => value)).toEqual(["lilac", "orbit"]);

  const uploaded: CounterpartAvatar = { kind: "upload", data: jpeg };
  const uploadedHtml = renderToStaticMarkup(<AvatarPicker avatar={uploaded} profile={profile} close={() => {}} confirm={() => {}} />);
  expect(uploadedHtml).toContain(`<img src="${jpeg}" alt="" draggable="false"`);
  expect(uploadedHtml).toContain("Uploaded image");
  expect(uploadedHtml.match(/checked="" value="[a-z]+"/g)).toEqual(['checked="" value="lilac"']);
});
