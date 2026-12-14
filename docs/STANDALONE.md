# 家听可执行程序

Linux 包使用 Node.js 的 glibc 版本，需要系统提供 `libatomic.so.1`。Ubuntu 或 Debian 上可用 `sudo apt install libatomic1` 安装。Alpine 等基于 musl 的系统可以使用 Docker Compose 部署。

解压后，将 `.env.example` 复制为 `.env`，放在 `pwa-music` 或 `pwa-music.exe` 旁边。编辑 `HOME_MUSIC_ADMIN_USERNAME` 和 `HOME_MUSIC_ADMIN_PASSWORD`。密码至少 8 个字符，首次启动创建管理员，注册默认关闭。

家听需要一个独立运行的 go-music-api。若已有实例，可在 `.env` 中填写 `MUSIC_API_URL`，例如 `http://127.0.0.1:8080`。新部署可以使用包中 `UPSTREAM_IMAGE.txt` 指定的镜像。在解压目录运行以下任一组命令。

```sh
image=$(cat UPSTREAM_IMAGE.txt)
docker run -d --name home-music-api --restart unless-stopped -p 127.0.0.1:8080:8080 "$image"
./pwa-music
```

```powershell
$image = (Get-Content UPSTREAM_IMAGE.txt -Raw).Trim()
docker run -d --name home-music-api --restart unless-stopped -p 127.0.0.1:8080:8080 $image
.\pwa-music.exe
```

浏览器访问 `http://localhost:3000`。通过 `PORT` 可改监听端口。用本机 HTTPS 反向代理或 Cloudflare Tunnel 对外访问时，将 `COOKIE_SECURE` 设成 `1`，并将代理指向 `http://127.0.0.1:3000`。

需要沿用程序默认音源时，省略 `MUSIC_SOURCES`。从旧版升级并保留原 `.env` 的用户，可以注释掉原有的四音源设置，再重启程序。自定义列表可填写逗号分隔的渠道代码，例如 `MUSIC_SOURCES=netease,qq,kuwo,kugou,migu`。

SQLite 文件默认在可执行程序旁的 `data/music.sqlite`。升级前停掉程序并备份 `data/`，保留原来的 `.env`。使用 `MUSIC_DB_PATH` 可以把数据库放到单独目录。通过 `SHA256SUMS.txt` 可校验下载的压缩包。macOS 包使用临时签名，Windows 包采用未签名的可执行文件。
