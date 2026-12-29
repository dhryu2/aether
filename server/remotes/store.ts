/**
 * 등록한 다른 Aether 서버의 저장소. 데이터 폴더의 remotes.json(0600)에 주소와 로그인 토큰을 둔다. 비밀번호는 두지 않는다.
 * 캐시하지 않고 매번 읽는다. 파일이 깨졌으면 읽기는 빈 목록으로 보고 오류를 한 번 보고한다.
 * 다만 있는 파일을 읽지 못하면 쓰기는 거부한다(RemoteStoreUnreadable) — 빈 목록으로 덮어써 토큰을 잃지 않게.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { FailureTracker } from "../providers/failureTracking";
import { writeAtomic } from "../setup/save";

export const MAX_REMOTES = 20;

export type RemoteRecord = {
  id: string;
  name: string;
  url: string;
  authMode?: "off" | "tailscale" | "password";
  accessToken?: string;
  refreshToken?: string;
  createdAt: number;
};

/** 있는 파일을 읽지 못해 쓰기를 거부할 때 던진다. */
export class RemoteStoreUnreadable extends Error {}

/** http(s) 주소만 받아 질의·해시·끝 슬래시를 뗀다. 계정이 든 주소와 그 밖의 모양은 undefined. */
export function normalizeRemoteUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return undefined;
  return u.origin + u.pathname.replace(/\/+$/, "");
}

const isRecord = (r: unknown): r is RemoteRecord => {
  const v = r as RemoteRecord;
  return !!v && typeof v.id === "string" && typeof v.name === "string" && typeof v.url === "string" && typeof v.createdAt === "number"
    && normalizeRemoteUrl(v.url) === v.url;
};

export function createRemoteStore(file: string) {
  const failures = new FailureTracker();

  /** 파일이 없으면 빈 목록, 있는데 읽지 못하면 RemoteStoreUnreadable. */
  function read(): RemoteRecord[] {
    try {
      const v = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(v?.servers)) throw new Error("모양이 맞지 않는다");
      return v.servers.filter(isRecord);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
      // 원래 오류(JSON 파서)의 문구에는 파일 내용(토큰)이 섞일 수 있어 싣지 않는다.
      throw new RemoteStoreUnreadable("remotes.json을 읽지 못했다");
    }
  }

  function list(): RemoteRecord[] {
    try {
      const records = read();
      failures.clear("remotes.load");
      return records;
    } catch (error) {
      failures.report(error, { component: "server", operation: "remotes.load" });
      return [];
    }
  }

  function write(servers: RemoteRecord[]): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify({ servers }, null, 2), 0o600);
  }

  return {
    list,
    get: (id: string) => list().find((r) => r.id === id),
    add: (record: RemoteRecord) => write([...read(), record]),
    /** 없는 id면 아무것도 쓰지 않고 undefined. 값이 undefined인 칸은 지워진다. */
    update(id: string, patch: Partial<RemoteRecord>): RemoteRecord | undefined {
      const all = read();
      const at = all.findIndex((r) => r.id === id);
      if (at < 0) return undefined;
      all[at] = { ...all[at], ...patch };
      write(all);
      return all[at];
    },
    remove: (id: string) => write(read().filter((r) => r.id !== id)),
  };
}

export type RemoteStore = ReturnType<typeof createRemoteStore>;

export const remoteStore = createRemoteStore(path.join(config.dataDir, "remotes.json"));
