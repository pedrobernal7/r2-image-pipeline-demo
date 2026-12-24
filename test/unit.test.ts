import { describe, expect, it } from "vitest";
import { outputKey, planVariants, retryDelay } from "../processor/src/plan";
import { sniffImage } from "../web/src/sniff";

const sizes = (w: number, h: number) => planVariants(w, h).map((v) => `${v.name}:${v.width}x${v.height}`);
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

describe("planVariants", () => {
  it("uses 1920x1080 for landscape", () =>
    expect(sizes(4000, 3000)).toEqual(["main:1920x1080", "thumb-800:800x450", "thumb-400:400x225"]));
  it("uses 1080x1920 for portrait", () =>
    expect(sizes(3000, 4000)).toEqual(["main:1080x1920", "thumb-800:800x1422", "thumb-400:400x711"]));
  it("treats square as landscape", () => expect(sizes(500, 500)[0]).toBe("main:1920x1080"));
});

it("keeps outputs of same-named files apart", () =>
  expect(outputKey("a.jpg", "main")).not.toBe(outputKey("a.png", "main")));

it("backs off and caps the delay", () =>
  expect([1, 2, 3, 20].map(retryDelay)).toEqual([5, 10, 20, 300]));

describe("sniffImage", () => {
  it.each([
    ["\xff\xd8\xff\xe0", "jpg"],
    ["\x89PNG\r\n\x1a\n", "png"],
    ["RIFF\0\0\0\0WEBPVP8 ", "webp"],
    ["\0\0\0\x18ftypheic", "heic"],
  ])("accepts %j", (head, ext) => expect(sniffImage(bytes(head))?.ext).toBe(ext));
  it.each(["GIF89a", "<svg xmlns", "%PDF-1.7", "\0\0\0\x18ftypisom", ""])("rejects %j", (head) =>
    expect(sniffImage(bytes(head))).toBeNull());
});
