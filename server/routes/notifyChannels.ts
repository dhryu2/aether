// 외부 알림 출구(웹훅·ntfy) 설정 라우트(인증 게이트 뒤).
//   GET  /api/notify-channels        설정. 비밀값은 저장 여부(hasSecret)만
//   PUT  /api/notify-channels        저장(비밀번호 재확인). 비밀값 칸이 없으면 유지, 빈 값이면 삭제
//   POST /api/notify-channels/test   { channel } 저장된 설정으로 1회 전송. 주소는 요청에서 받지 않는다
import { Router, type Request, type Response } from "express";
import { requireReauth } from "../auth/reauth";
import { st } from "../i18n";
import { channelsView, parseChannels, readChannels, testChannel, writeChannels } from "../notify/channels";
import { deliverSecurityPush } from "../push";

export const notifyChannelsRouter = Router();

notifyChannelsRouter.get("/", (_req: Request, res: Response) => {
  res.json(channelsView(readChannels()));
});

notifyChannelsRouter.put("/", requireReauth, (req: Request, res: Response) => {
  const prev = readChannels();
  const parsed = parseChannels(req.body, prev);
  if ("error" in parsed) return res.status(400).json({ error: st(parsed.error.key), channel: parsed.error.channel });
  writeChannels(parsed.value);
  if (JSON.stringify(parsed.value) !== JSON.stringify(prev)) {
    deliverSecurityPush({ kind: "notify-channels", title: st("notify.security.title"), body: st("notify.security.channelsChanged") });
  }
  res.json(channelsView(parsed.value));
});

notifyChannelsRouter.post("/test", async (req: Request, res: Response) => {
  const channel = req.body?.channel;
  if (channel !== "webhook" && channel !== "ntfy") return res.status(400).json({ error: st("notify.channel.error.invalid") });
  res.json(await testChannel(channel));
});
