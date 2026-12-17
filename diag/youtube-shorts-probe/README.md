# YT Shorts 探针（临时诊断）

只读诊断模块，用来确认 YouTube 竖屏（Shorts）广告条目当前在 `reel_watch_sequence` /
`reel_item_watch` 响应里是怎么标记的。**不改任何响应内容**，只发一条通知汇总字段签名。

## 用法

1. 先在 Egern 里**关闭**「📺 YouTube: ✨ 增强」模块（避免两个脚本抢同一个响应）。
2. 导入本模块：
   `https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/diag/youtube-shorts-probe/youtube-shorts-probe.yaml`
3. 打开 YouTube，刷竖屏，**刷到一条广告后停下**。
4. 看通知「YT Shorts 探针」，把内容截图发回来。
5. 诊断完删除本模块，重新打开 YouTube 增强模块。

## 通知怎么看

```
n=18 种类=2
A×17 [e[1] ep[2,3,6]] idx=0/1/2/3/4/5
B×1 [e[1] ep[2,3,6,16] acp[1=1]] idx=7
顺序=AAAAAAABAAAAAAAAAA
```

- `A×17` / `B×1`：按「字段签名」分组，多数派是正常短视频，少数派通常就是广告条目。
- `ep[...]`：`reelWatchEndpoint` 里出现的 protobuf 字段号。
- `acp[...]`：`adClientParams` 子消息字段（`1=1` 即 `isAd=true`）。
- `顺序`：按播放顺序排列的组标签，配合你看到的广告位置即可定位哪一组是广告。

## 隐私

响应体只在脚本内存里解析，取字段号与条目数量，**不上传、不落盘**；通知内容仅字段号与计数。
