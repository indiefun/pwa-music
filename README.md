# 家听

面向手机和电脑的音乐 PWA。系统支持账户登录、歌曲搜索、收藏、个人歌单、播放历史和睡眠定时。播放器支持顺序播放、随机播放、单曲循环、列表循环、歌词和系统媒体控制。「我的」中的「列表」用于管理当前队列。收藏、歌单和历史保存在服务端 SQLite 数据库中，各账户的数据彼此隔离。项目通过 HTTP 调用 `go-music-api`，可以独立更新和部署。技术结构和部署说明见 [项目说明](docs/PROJECT.md)。

## 本机启动

把 `.env.example` 复制为 `.env`，设置首个管理员的账户名和至少 8 位密码。首次启动时创建管理员账户，注册默认关闭。系统管理员登录后可以在「后台」创建账户、停用账户、调整权限、重置密码和管理邀请码。

```sh
docker compose up -d --build --wait
```

在当前电脑打开 `http://localhost:3000`。 未登录时显示首页，登录后直接进入播放器的「发现」，可以切换推荐歌单、打开曲目列表并连续播放。若系统使用独立的 Compose 可执行文件，把命令中的 `docker compose` 换成 `docker-compose`。搜索结果来自 `MUSIC_SOURCES` 中启用的音源。播放器默认请求标准音质，以提高移动浏览器兼容性。个别曲目可能受地区、平台登录或试听限制，播放失败时可以切换到其他搜索结果。

## 部署到服务器

1. 将本项目放到服务器，设置 `.env` 中的 `HOME_MUSIC_PASSWORD` 和 `COOKIE_SECURE=1`，启动 Compose。
2. 用服务器现有的 HTTPS 反向代理把一个独立域名转发到 `127.0.0.1:3000`。Compose 仅把应用端口绑定到回环地址，上游 API 通过 Docker 服务名通信。
3. 在 iPhone 的 Safari 打开 HTTPS 域名。点分享 → 添加到主屏幕，在提供「作为网页 App 打开」的版本上启用该选项。随后从桌面图标进入并使用账户名和密码登录。

电脑端右上角的「手机扫码」可打开首页二维码。若电脑通过本机地址访问，可以在 `.env` 设置 `PUBLIC_APP_URL=https://music.example.com`，让二维码使用手机能访问的公开域名。留空时使用浏览器当前站点地址。二维码由浏览器通过内置的 [QR Code Generator](https://www.npmjs.com/package/qrcode-generator/v/2.0.4) 生成。

如果 HTTPS 代理在宿主机运行，Caddyfile 可以这样写，其中域名换成自己的域名。

```caddyfile
music.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

账户密码经 scrypt 加盐散列后保存。登录会话有效期 30 天。数据库放在 Compose 持久卷 `music-data` 中，重建应用容器不会删除账户、收藏、歌单和历史。删除卷会永久删除这些数据。

首次创建管理员后，初始化密码环境变量不再参与登录校验。管理员可在页面中修改自己的密码。通过反向代理部署时设置 `COOKIE_SECURE=1`。

## 邀请码注册

在「后台」生成邀请码，复制给受邀人，再开启「允许邀请码注册」。每个码 7 天内可注册一个普通账户，未用的码可以撤销。后台列表显示邀请码尾号、备注和使用者。完整码在生成后展示，数据库保存散列值。

注册接口限制每个 IP（IPv6 按 /64 前缀）10 分钟内最多提交 8 次。通过 Cloudflare Tunnel 部署且应用端口仅允许可信的本机连接时，在 `.env` 设置 `TRUST_CLOUDFLARE=1`，按 Cloudflare 提供的访客 IP 限流。其他环境默认使用直连地址。

## 更新音源和验证

在 `.env` 设置 `MUSIC_DIRECT_ORIGINS` 可启用音源直连，多个允许的 HTTPS 音频源地址用逗号分隔，例如 `https://freetyst.nf.migu.cn,https://ws.stream.qqmusic.qq.com,https://kw-er.kuwo.cn,https://*.music.126.net`。家听负责认证和解析播放地址，浏览器先尝试直连原音源及匹配到的其他音源，之后才使用家听代理。站点保留 `Referrer-Policy: no-referrer`，播放器使用普通 `<audio>` 请求。

默认锁定 `go-music-api` 1.0.2 的镜像摘要。可以在 `.env` 设置 `MUSIC_API_IMAGE` 后运行 `docker compose pull go-music-api` 和 `docker compose up -d`。更新前记住原镜像引用，便于回退。接口映射集中在 `server.mjs`。

先用几首可播放的歌曲验证搜索、歌词和拖动进度。再从 iPhone 主屏幕打开，加入三首歌，验证锁屏连播、控制中心切歌和蓝牙耳机按键。Service Worker 缓存页面资源，音乐和歌词需要联网。
