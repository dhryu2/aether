/**
 * 대화 기록이 가리키는 첨부(이미지·PDF)의 영구 사본.
 * `attachments.ts`의 runtime용 임시 파일과 달리 세션 폴더 `media/`에 내용 해시 이름으로 남고,
 * 세션 폴더를 지울 때(삭제·보관 뒤 정리) 함께 사라진다.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
const REF_RE = /^[0-9a-f]{64}\.(png|jpg|gif|webp|pdf)$/;

export function mediaDir(id: string): string {
  return path.join(config.dataDir, id, "media");
}

/** ref 모양이 맞고 확장자가 형식과 일치하는지. */
export function isMediaRef(ref: unknown, mediaType: string): ref is string {
  return typeof ref === "string" && REF_RE.test(ref) && ref.endsWith(`.${EXT[mediaType]}`);
}

/** base64 첨부를 세션 폴더에 저장하고 ref를 돌려준다. 같은 내용은 한 번만 쓴다. */
export function saveMedia(id: string, mediaType: string, base64: string): string {
  const ext = EXT[mediaType];
  if (!ext) throw new Error("unsupported media type");
  const buf = Buffer.from(base64, "base64");
  if (buf.length === 0) throw new Error("empty media");
  const ref = `${createHash("sha256").update(buf).digest("hex")}.${ext}`;
  // recursive 없이 만든다 — 세션 폴더가 이미 지워졌으면 ENOENT로 던져 폴더를 되살리지 않는다.
  try {
    fs.mkdirSync(mediaDir(id));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const file = path.join(mediaDir(id), ref);
  if (!fs.existsSync(file)) {
    const tmp = `${file}.tmp-${randomUUID()}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  }
  return ref;
}

/** ref가 올바르고 파일이 있을 때만 경로를 돌려준다. */
export function mediaPath(id: string, ref: string): string | null {
  if (!REF_RE.test(ref)) return null;
  const file = path.join(mediaDir(id), ref);
  return fs.existsSync(file) ? file : null;
}

/** provider 입력용으로 base64를 되살린다. 파일이 없으면 던진다. */
export function readMediaBase64(id: string, ref: string): string {
  const file = mediaPath(id, ref);
  if (!file) throw new Error(`attachment missing: ${ref}`);
  return fs.readFileSync(file).toString("base64");
}
