import { describe, expect, it } from "vitest";
import { mediaKindOf, mediaOf, uniqueMedia } from "./media";

describe("照片、视频和附件 (朱总 2026-12-03)", () => {
  it("tells a photo from a video from a paper", () => {
    expect(mediaKindOf("/api/uploads/er-1-ab.JPG")).toBe("image");
    expect(mediaKindOf("/api/uploads/er-1-ab.mp4")).toBe("video");
    expect(mediaKindOf("/api/uploads/er-1-ab.mov?x=1")).toBe("video");
    expect(mediaKindOf("/api/uploads/er-1-ab.pdf")).toBe("file");
    expect(mediaKindOf("/api/uploads/voice-1.webm")).toBe("file"); // a voice note, not a video
  });
  it("accepts only files of our own store from a media box", () => {
    const posted = JSON.stringify([{ name: "a.jpg", url: "/api/uploads/m-1-aa.jpg" }, { name: "v", url: "/api/uploads/m-2-bb.mp4" }, { name: "x", url: "https://elsewhere.example/x.jpg" }, { name: "y", url: "/api/uploads/../../etc/passwd" }, { url: "/api/people/1" }, null]);
    expect(mediaOf(posted).map((a) => [a.url, a.kind])).toEqual([["/api/uploads/m-1-aa.jpg", "PHOTO"], ["/api/uploads/m-2-bb.mp4", "VIDEO"]]);
    expect(mediaOf(posted, "ER_PHOTO").every((a) => a.kind === "ER_PHOTO")).toBe(true);
    expect(mediaOf(null)).toEqual([]); expect(mediaOf("{}")).toEqual([]); expect(mediaOf("oops")).toEqual([]);
  });
  it("keeps one entry per file", () => { expect(uniqueMedia([{ url: "a" }, { url: "b" }, { url: "a" }]).map((x) => x.url)).toEqual(["a", "b"]); });
});
