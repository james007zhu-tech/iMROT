/**
 * What kind of media a file name or URL is — by its extension, nothing else. Kept apart from lib/uploads (which opens
 * the upload directory) so that code which only needs to tell a photo from a paper never pulls the file store in:
 * 2026-12-22, a tool that loaded lib/uploads for this one function made the server's build walk the upload directory
 * (35,000 files there) and run out of memory.
 */
export const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v"]);
export const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"]);
export type MediaKind = "image" | "video" | "file";
export const mediaKind = (nameOrUrl: string): MediaKind => { const clean = nameOrUrl.split("?")[0], dot = clean.lastIndexOf("."), ext = dot >= 0 && !clean.slice(dot).includes("/") ? clean.slice(dot).toLowerCase() : ""; return VIDEO_EXT.has(ext) ? "video" : IMAGE_EXT.has(ext) ? "image" : "file"; };
