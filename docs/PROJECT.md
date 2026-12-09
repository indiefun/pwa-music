# 家听项目说明

## 目标与首版范围

给自己和家人做一个能从 iPhone 主屏幕打开的家庭音乐播放器，部署在一台自有服务器上。核心流程是输入家庭口令、搜歌名或歌手、点播、拖动进度，以及把几首歌加入队列连续播放。界面按手机优先设计，同时可在电脑浏览器使用。

首版包含音源筛选、基础歌词、播放队列、上下首、Media Session 元数据和媒体按键。所有成员共用一个口令，队列保存在当前页面内存中。独立家庭成员账号、收藏、共享歌单、跨设备进度、本地曲库和离线歌曲留待有实际需求时再做。

## 为什么选择独立项目

最初考察了 `go-music-dl`。它已经有 Go 网页服务、播放器、歌词、曲库和 Docker 支持，但它的搜索、歌单和专辑详情页面主要返回 HTML。它提供的 AI 播放控制接口用于操控已打开的原版播放器。直接依赖这些入口会把独立界面耦合到原版页面和播放器状态。

同一作者的 [go-music-api](https://github.com/guohuiyuan/go-music-api) 基于相同的底层音源库 `music-lib`，提供 JSON 搜索、音频流和歌词，也有歌单、专辑等可供后续使用的接口。家听通过 HTTP 使用 `go-music-api`，自行维护播放器和家庭访问。`go-music-dl` 只用于前期调研，运行家听只需要本仓库和上游 API 镜像。两个上游项目各自更新 `music-lib`，音源修复进入发布镜像的时间可能不同。

## 运行结构

```text
iPhone 主屏幕 Web App → HTTPS 反代 → music-app → go-music-api → 音源平台
```

- `public/` 是原生 HTML、CSS 和 JavaScript。全站使用一个 `<audio>` 元素承载播放，切歌更新它的音频地址。`app.js` 维护队列、歌词和 Media Session。Manifest 和图标用于安装，Service Worker 缓存界面资源。
- `server.mjs` 是无额外 npm 依赖的 Node.js 服务，同时提供静态页面、家庭口令登录和音源适配。登录 Cookie 有效期为 30 天，修改口令并重启后旧会话失效。生产 HTTPS 环境用 `COOKIE_SECURE=1`。
- 浏览器只访问同源的 `/api/search`、`/api/stream` 和 `/api/lyrics`。上游搜索使用 `/api/v1/music/search`，读取 `data.songs`。适配层保留曲目的 `id`、`source` 和音源需要的 `extra` 等字段，签发曲目令牌，再用于 `/api/v1/music/stream` 和 `/api/v1/music/lyric`。上游系统配置和平台 Cookie 接口只在容器网络内访问。
- 播放代理透传客户端的 `Range` 和上游的 `206`、`Content-Range` 等流媒体响应头。默认请求 `standard` 音质。实测 QQ 音乐的部分曲目在自动档返回 Ogg，同批抽测的标准档返回 MP3。音频格式、完整曲目和试听限制由上游音源决定。
- `compose.yaml` 包含 `music-app` 和 `go-music-api` 两个服务。上游端口仅在 Compose 网络内使用，`music-app` 默认绑定到宿主机 `127.0.0.1:3000`。正式部署使用独立 HTTPS 域名，由服务器反代接入。部署命令见 [README](../README.md)。

## 验证结果与下一步

原型已运行在本机，用户已实际试播并确认能听。开发验证使用了真实上游镜像 `go-music-api` 1.0.2 和移动尺寸浏览器，覆盖口令登录、搜索、音频播放、歌词、拖动进度、队列连续切歌、退出，以及 Service Worker 注册。抽测中，分段音频请求返回 `206 Partial Content`；个别酷狗结果取流返回 `404`。移动尺寸浏览器验证仍需补充 iPhone 真机验收。

接下来优先在预计使用的服务器上配置 HTTPS，并用家人实际使用的 iPhone 从主屏幕打开。排入三首已确认可播的曲目，检查锁屏后连续播完、控制中心切歌、蓝牙耳机操作和拖动进度。若出现问题，先分别检查当前曲目和下一首的取流、音频格式及 Range 响应，再排查 Safari 后台切歌行为。

升级上游时修改 `.env` 的 `MUSIC_API_IMAGE`。保留原镜像引用作回退，用固定曲目复验搜索、歌词、点播、拖动和连播。接口字段变动优先在 `server.mjs` 的适配层处理。