# YT Player 探针（临时诊断）

只读诊断模块，用来确认**普通视频（横屏）播放前的贴片广告**现在挂在哪个字段/哪个接口上。
不改任何响应内容，只在发现广告迹象时发通知。

## 用法

1. Egern 里**关闭**「📺 YouTube: ✨ 增强」模块。
2. 导入本模块：
   `https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/diag/youtube-player-probe/youtube-player-probe.yaml`
3. 打开 YouTube，点开一个**前面有广告**的视频，等广告开始播。
4. 看通知「YT Player 探针」，截图发回。
5. 删掉本模块，重新打开 YouTube 增强模块。

## v2（2026-12-20）

- 模块自带 UDP/QUIC 禁行规则（主模块关掉后原规则也没了，App 会改走 HTTP/3 绕过 MITM）
- 非 player 路由每个发一条「心跳」通知（只第一次），确认拦截链路在工作
- 匹配范围放宽到 `youtubei.googleapis.com` / `www.youtube.com` / `m.youtube.com` 的 `/youtubei/v1/*`

## v3（2026-12-20）

App 不单独请求 `/v1/player`，广告信息从 `/v1/next` 预取里拿 → 探针改为对 `next` 响应做完整解剖
（顶层字段 + 广告文案路径 + adSlot/promoted/Sponsored 关键字计数），每条 next 都通知。

## v4（2026-12-20）

新增 `http_request` 探针监听 `*.googlevideo.com`（只读 URL 参数，不读响应体）：
- 每种 `videoplayback`/`initplayback` + 是否带 `oad` 只报一次
- 通知 `keys=`（参数名表）+ `keep=`（oad/itag/mime/len/range 等关键值）
用来验证广告流到底带不带 `oad`（决定 OAD 规则怎么改）。注意：v4 会把 googlevideo 加入 MITM。

## 通知怎么看

```
player 1234567B
AD字段(7=adPlacements 68=adSlots 61=paidPromotion): 7=3200 68=120
STR: 3.7.1="Sponsored"
tf: 1(120) 2(8) 3(0) 7(3200) ...
```

- `AD字段`：顶层 protobuf 字段中，7（`adPlacements`）/68（`adSlots`）/61（`paidPromotion`）非空时列出；
- `STR`：响应里含「赞助 / 广告 / Sponsored」文案的字段路径；
- `tf`：顶层字段号 + 字节数（前 60 个），用于判断结构；
- `ad_break 响应`：`/player/ad_break` 接口真实返回的字节数与字段。

## 隐私

响应体只在脚本内存里解析，取字段号和条目数量，不上传不落盘。
