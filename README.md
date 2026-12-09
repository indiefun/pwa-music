# 家听

面向 iPhone 的家庭音乐 PWA。搜索歌名或歌手，点按结果开始播放，点 `＋` 把其他歌曲加入队列。播放器支持上一首、下一首、进度拖动、歌词和系统媒体控制。播放队列保留到页面关闭。本项目通过 HTTP 调用 `go-music-api`，可以独立更新和部署。项目需求、选型记录、接口边界和真机验收项见 [项目说明](docs/PROJECT.md)。

## 本机启动

把 `.env.example` 复制为 `.env`，填写至少 12 位的随机家庭口令。

```sh
docker compose up -d --build --wait
```

在当前电脑打开 `http://localhost:3000`。若系统使用独立的 Compose 可执行文件，把命令中的 `docker compose` 换成 `docker-compose`。搜索结果来自 `MUSIC_SOURCES` 中启用的音源。播放器默认请求标准音质，以提高移动浏览器兼容性。个别曲目可能受地区、平台登录或试听限制，播放失败时可以切换到其他搜索结果。

## 部署到服务器

1. 将本项目放到服务器，设置 `.env` 中的 `HOME_MUSIC_PASSWORD` 和 `COOKIE_SECURE=1`，启动 Compose。
2. 用服务器现有的 HTTPS 反向代理把一个独立域名转发到 `127.0.0.1:3000`。Compose 仅把应用端口绑定到回环地址，上游 API 通过 Docker 服务名通信。
3. 在 iPhone 的 Safari 打开 HTTPS 域名。点分享 → 添加到主屏幕，在提供「作为网页 App 打开」的版本上启用该选项。随后从桌面图标进入并输入家庭口令。

如果 HTTPS 代理在宿主机运行，Caddyfile 可以这样写，其中域名换成自己的域名。

```caddyfile
music.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

应用采用一个全家共用的口令。登录会话有效期 30 天，修改口令并重启容器后，旧会话会失效。

## 更新音源和验证

默认锁定 `go-music-api` 1.0.2 的镜像摘要。可以在 `.env` 设置 `MUSIC_API_IMAGE` 后运行 `docker compose pull go-music-api` 和 `docker compose up -d`。更新前记住原镜像引用，便于回退。接口映射集中在 `server.mjs`。

先用几首可播放的歌曲验证搜索、歌词和拖动进度。再从 iPhone 主屏幕打开，加入三首歌，验证锁屏连播、控制中心切歌和蓝牙耳机按键。Service Worker 缓存页面资源，音乐和歌词需要联网。