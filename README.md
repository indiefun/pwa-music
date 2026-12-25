# 家听

面向手机和电脑的音乐 PWA。系统支持账户登录、歌曲搜索、收藏、个人歌单、播放历史和睡眠定时。播放器支持顺序播放、随机播放、单曲循环、列表循环、歌词和系统媒体控制。「我的」中的「列表」用于管理当前队列。收藏、歌单和历史保存在服务端 SQLite 数据库中，各账户的数据彼此隔离。项目通过 HTTP 调用 `go-music-api`，可以独立更新和部署。技术结构和部署说明见 [项目说明](docs/PROJECT.md)。

## 用 Docker Compose 私有部署

主机需要 Docker Engine 或 Docker Desktop，以及 Docker Compose v2（运行 `docker compose version` 检查）。预构建容器支持 Linux amd64 和 arm64。部署时需要访问 GitHub Container Registry（家听镜像）和 Docker Hub（go-music-api 镜像）。

从 [正式发布页](https://github.com/indiefun/pwa-music/releases/latest) 下载同一版本的 `pwa-music-compose.tar.gz` 和 `SHA256SUMS.txt`。在下载目录执行以下命令，校验通过后把包解压到长期使用的目录。包内的 `compose.yaml` 锁定家听和 go-music-api 的镜像摘要。

```sh
sha256sum --check --ignore-missing SHA256SUMS.txt
mkdir pwa-music
tar -xzf pwa-music-compose.tar.gz -C pwa-music
cd pwa-music
cp .env.example .env
```

在 PowerShell 可以用 `Get-FileHash .\pwa-music-compose.tar.gz -Algorithm SHA256` 与校验文件中的对应行比较。解压后用 `Copy-Item .env.example .env` 复制配置。macOS 可用 `shasum -a 256 pwa-music-compose.tar.gz` 计算摘要。

编辑 `.env`，填写 `HOME_MUSIC_ADMIN_USERNAME` 和 `HOME_MUSIC_ADMIN_PASSWORD`。首次启动会创建管理员，密码至少 8 个字符，注册默认关闭。默认宿主机端口是 `3000`，端口冲突时可用 `MUSIC_APP_PORT` 修改。保存后在同一目录启动。

```sh
docker compose config --quiet
docker compose pull
docker compose up -d --wait
docker compose ps
```

在 Docker 所在电脑打开 `http://localhost:3000`，使用初始化账号登录。`/healthz` 应返回 `{"ok":true}`。如果部署在远程服务器，可以先从自己的电脑运行 `ssh -N -L 127.0.0.1:13000:127.0.0.1:3000 user@your-server`，再访问 `http://localhost:13000`。应用只监听宿主机的回环地址，go-music-api 通过 Compose 内部网络访问。

如果启动失败，可用 `docker compose logs --tail 100 music-app go-music-api` 查看原因。若镜像拉取超时，先分别确认主机到 `ghcr.io` 和 `registry-1.docker.io` 的连通性。公开镜像可匿名拉取，使用私有镜像时须先在对应仓库登录。

### 从源码构建

克隆仓库，在根目录按上文设置 `.env`，再运行以下命令。这适用于开发或自行修改后部署。

```sh
docker compose up -d --build --wait
```

搜索结果来自 `MUSIC_SOURCES` 中启用的音源。播放器默认请求标准音质，以提高移动浏览器兼容性。个别曲目受到地区、平台登录或试听限制。

### 用 HTTPS 域名访问

1. 在 `.env` 设置 `COOKIE_SECURE=1` 和 `PUBLIC_APP_URL=https://music.example.com`，换成自己的域名。
2. 选用宿主机上的 Cloudflare Tunnel 或 Caddy。用 Tunnel 时，在 Cloudflare 配置公开主机名，服务 URL 填 `http://127.0.0.1:3000`。仅在回环端口只接收可信 Cloudflare 代理请求时设置 `TRUST_CLOUDFLARE=1`，按访客 IP 做注册限流。用 Caddy 直连时，把域名解析到主机，开放网关的 TCP 80 和 443，使用下方 Caddyfile。
3. 运行 `docker compose up -d --wait`，从外部访问 `https://music.example.com/healthz`，再打开首页登录。在 iPhone Safari 点「分享 → 添加到主屏幕」，可从桌面图标打开。

电脑端右上角的「手机扫码」可打开首页二维码。若电脑通过本机地址访问，可以在 `.env` 设置 `PUBLIC_APP_URL=https://music.example.com`，让二维码使用手机能访问的公开域名。留空时使用浏览器当前站点地址。二维码由浏览器通过内置的 [QR Code Generator](https://www.npmjs.com/package/qrcode-generator/v/2.0.4) 生成。

如果 HTTPS 代理在宿主机运行，Caddyfile 可以这样写，其中域名换成自己的域名。

```caddyfile
music.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

上面的代理目标使用默认应用端口。若改了 `MUSIC_APP_PORT`，同步修改代理配置。中国大陆服务器对外提供网站服务时，按部署地和云服务商要求办理备案。

### 升级与回退

账户、收藏、歌单和历史保存在 Compose 的 `music-data` 卷。升级使用原部署目录和同一个 Compose 项目名，保留 `.env`。若设置过 `MUSIC_API_IMAGE`，先检查它是否仍在覆盖发布包的默认音源版本。

升级前可短暂停止家听，复制持久卷目录，再启动服务。以下命令适用于 Bash 或 PowerShell。

```sh
mkdir backup
docker compose stop music-app
docker compose cp music-app:/data/. ./backup/
docker compose start music-app
```

保留旧的 `compose.yaml`，再用新发布包中的同名文件替换它，并运行 `docker compose pull` 和 `docker compose up -d --wait`。需要回退时换回旧的 `compose.yaml`，并重复这两条命令。删除卷（例如运行 `docker compose down -v`）会清除账户及资料。

首次创建管理员后，初始化密码环境变量不再参与登录校验。管理员可在页面中修改自己的密码。通过反向代理部署时设置 `COOKIE_SECURE=1`。

## 邀请码注册

在「后台」生成邀请码，复制给受邀人，再开启「允许邀请码注册」。每个码 7 天内可注册一个普通账户，未用的码可以撤销。后台列表显示邀请码尾号、备注和使用者。完整码在生成后展示，数据库保存散列值。

注册接口限制每个 IP（IPv6 按 /64 前缀）10 分钟内最多提交 8 次。通过 Cloudflare Tunnel 部署且应用端口仅允许可信的本机连接时，在 `.env` 设置 `TRUST_CLOUDFLARE=1`，按 Cloudflare 提供的访客 IP 限流。其他环境默认使用直连地址。

## 外部设备授权

登录后打开「我的 → 账户设置 → 外部设备授权」，生成令牌并复制到控制服务。每个账户有一个长期有效的令牌，完整值仅在生成或重置时显示。退出网页后授权仍有效。重置、撤销或停用账户会使旧令牌在后续请求中失效。重新启用账户后需要重新生成。

控制服务通过 HTTPS 向家听发送请求，在请求头中设置 `Authorization: Bearer <设备令牌>`。令牌仅授权以下操作，沿用网页播放器的接口和响应格式。

| 请求 | 用途 |
| --- | --- |
| `GET /api/search?q=关键词` | 返回 `songs`，支持可选的 `source`，搜索词计入所属账户的搜索历史 |
| `POST /api/playback/alternatives` | 发送 JSON `{"song": ...}`，其中 `song` 为搜索返回的完整曲目对象，获取同曲其他音源 |
| `GET /api/stream?track=曲目标识&direct=1` | 启用直连且音源域名获准时返回 307，无法直连时返回 404 |
| `GET/HEAD /api/stream?track=曲目标识` | 代理音频或读取响应头，支持 Range 请求 |

`track` 填写搜索结果的 `song.token`。设备令牌只用于家听请求头。控制服务处理 307 时应手动读取 Location，向音源发起独立请求，以免转发家听凭据。备用音源的选择和播放失败重试由客户端负责。

## GitHub Actions 与发布

- **正式版**由 `vX.Y.Z` tag 触发，例如 `git tag v0.1.0` 后运行 `git push origin v0.1.0`。正式版使用源码 `compose.yaml` 中固定的 go-music-api 镜像。
- **上游更新**每天 10:37（北京时间）检查 go-music-api 的最新稳定 Release。发现比源码锁定版本更新的 Release 后，解析 Docker Hub 对应 tag 的 amd64/arm64 镜像摘要。通过 Compose 和可执行程序的验证后，发布 `upstream-vX.Y.Z-<摘要前缀>` 预发行版。同一上游版本及摘要只发布一次。已安装的实例可选择该发布包升级。
- **手动验证**在 Actions 运行「Build and release」，保留 `dry_run=true` 可测试固定版本并下载构建产物。关闭该选项会立即执行一次上游检查。定时任务在 GitHub 默认分支上读取 workflow。

每个 Release 提供 GHCR 镜像地址、go-music-api 版本和摘要、源码提交号、`pwa-music-compose.tar.gz` 和 `SHA256SUMS.txt`。还提供 Windows x64、Linux x64/arm64 和 macOS arm64 的独立可执行包。可执行程序内置 Node.js 和页面资源，运行时连接独立的 go-music-api，使用方式见 [可执行程序说明](docs/STANDALONE.md)。

想把一个已验证的上游版本纳入下一个正式版，将该预发行版中记录的 `tag@sha256:…` 更新到源码 `compose.yaml`，再发布新的正式 tag。

## 音源配置和验证

家听默认启用网易云、QQ 音乐、酷我、酷狗、咪咕、千千音乐、JOOX、B 站、5sing 和 Jamendo。B 站搜索的是视频音频，5sing 可搜到翻唱和伴奏，Jamendo 以独立音乐为主。搜索结果和播放权限受部署地区、音源接口和具体曲目影响。

汽水（`soda`）、Apple Music（`apple`）和 Spotify（`spotify`）可以手动启用。可用性取决于账号、地区和上游接口，部分结果只提供试听。用 `MUSIC_SOURCES` 设置完整的逗号分隔列表时，家听会使用指定列表。各渠道的能力见 [go-music-api 支持平台](https://github.com/guohuiyuan/go-music-api#支持平台)。

从旧版升级时，若 `.env` 里还写着 `MUSIC_SOURCES=netease,qq,kuwo,kugou`，请删除或注释这一行以使用新版默认值。如果有自定义列表，可以直接加上 `migu` 并保留所需的其他渠道。Compose 部署需运行 `docker compose up -d --wait` 重新应用配置，独立程序需重启。

在 `.env` 设置 `MUSIC_DIRECT_ORIGINS` 可启用音源直连，多个允许的 HTTPS 音频源地址用逗号分隔，例如 `https://freetyst.nf.migu.cn,https://ws.stream.qqmusic.qq.com,https://kw-er.kuwo.cn,https://*.music.126.net`。家听负责认证和解析播放地址，浏览器先尝试直连原音源及匹配到的其他音源，之后才使用家听代理。站点保留 `Referrer-Policy: no-referrer`，播放器使用普通 `<audio>` 请求。

如需手动覆盖 go-music-api 版本，可以在 `.env` 设置 `MUSIC_API_IMAGE` 后运行 `docker compose pull go-music-api` 和 `docker compose up -d --wait`。接口映射集中在 `server.mjs`。

先用几首可播放的歌曲验证搜索、歌词和拖动进度。再从 iPhone 主屏幕打开，加入三首歌，验证锁屏连播、控制中心切歌和蓝牙耳机按键。Service Worker 缓存页面资源，音乐和歌词需要联网。

## 许可证、隐私与第三方内容

家听源代码采用 GNU Affero General Public License v3.0（`AGPL-3.0-only`）。对外提供修改版服务时，请在服务中向用户提供对应源码的获取方式。 [许可证全文](LICENSE)

自托管实例保存的账号数据、音源请求和清理方式见 [隐私说明](docs/PRIVACY.md)。

家听调用独立运行的 [go-music-api](https://github.com/guohuiyuan/go-music-api)，上游代码采用 AGPL-3.0。内置二维码组件保留其 [MIT 许可证](public/vendor/qrcode.LICENSE.txt)。歌曲、封面和歌词由所选音源提供，使用时须遵守相关平台条款和内容权利人的授权范围。
