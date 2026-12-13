#!/usr/bin/env bash
set -euo pipefail

bundle=dist/compose
mkdir -p "$bundle"
for asset in pwa-music-windows-amd64.zip pwa-music-linux-amd64.tar.gz pwa-music-linux-arm64.tar.gz pwa-music-macos-arm64.tar.gz; do
  [[ -s dist/release/$asset ]] || { echo "Missing release archive $asset" >&2; exit 1; }
done
[[ $APP_DIGEST =~ ^sha256:[0-9a-f]{64}$ ]]
app_ref="$APP_IMAGE:$RELEASE_TAG@$APP_DIGEST"
export APP_REF="$app_ref"
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const source = readFileSync('compose.yaml', 'utf8');
const upstreamPin = /\$\{MUSIC_API_IMAGE:-[^}]+\}/;
if (!source.includes('    build: .') || !upstreamPin.test(source)) throw new Error('Cannot find Compose image settings');
const compose = source.replace('    build: .', () => '    image: ' + process.env.APP_REF)
  .replace(upstreamPin, () => '${MUSIC_API_IMAGE:-' + process.env.UPSTREAM_IMAGE + '}');
writeFileSync('dist/compose/compose.yaml', compose);
JS
cp .env.example README.md LICENSE "$bundle/"
mkdir -p "$bundle/docs"
cp docs/PROJECT.md docs/STANDALONE.md docs/PRIVACY.md "$bundle/docs/"
mkdir -p "$bundle/public/vendor"
cp public/vendor/qrcode.LICENSE.txt "$bundle/public/vendor/"
docker compose -f "$bundle/compose.yaml" --env-file "$bundle/.env.example" config --quiet
tar -czf dist/release/pwa-music-compose.tar.gz -C "$bundle" .
(cd dist/release && sha256sum pwa-music-* > SHA256SUMS.txt)

verify=$(mktemp -d)
compose_test() { docker compose --project-name pwa-music-release-test --env-file "$verify/.env.example" -f "$verify/compose.yaml" "$@"; }
cleanup() {
  if [[ -f "$verify/compose.yaml" ]]; then compose_test down --volumes; fi
  rm -rf "$verify"
}
trap cleanup EXIT
tar -xzf dist/release/pwa-music-compose.tar.gz -C "$verify"
export SMOKE_PASSWORD
SMOKE_PASSWORD=$(openssl rand -hex 24)
export HOME_MUSIC_ADMIN_USERNAME=smoke-admin HOME_MUSIC_ADMIN_PASSWORD="$SMOKE_PASSWORD"
export MUSIC_APP_PORT=0
compose_test pull
compose_test up -d --no-build --wait --wait-timeout 90
node scripts/smoke.mjs "http://$(compose_test port music-app 3000)" upstream

cat > dist/release-notes.md <<EOF
## 安装包

- \`pwa-music-compose.tar.gz\` 含 Compose、环境配置示例和部署说明，锁定家听及 go-music-api 镜像。
- \`pwa-music-windows-amd64.zip\`、\`pwa-music-linux-*.tar.gz\` 和 \`pwa-music-macos-arm64.tar.gz\` 含无需另装 Node.js 的可执行程序。运行时需要连接 go-music-api。
- \`SHA256SUMS.txt\` 用于校验下载文件。
- [Docker Compose 私有部署步骤](https://github.com/$GITHUB_REPOSITORY/blob/$GITHUB_SHA/README.md#用-docker-compose-私有部署)

## 镜像

- 家听（Linux amd64、arm64）：\`$app_ref\`
- go-music-api：\`$UPSTREAM_IMAGE\`
- [go-music-api $UPSTREAM_RELEASE 更新记录](https://github.com/guohuiyuan/go-music-api/releases/tag/$UPSTREAM_RELEASE)
- [家听对应源码（AGPL-3.0）](https://github.com/$GITHUB_REPOSITORY/tree/$GITHUB_SHA)
EOF

draft=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq ".[] | select(.tag_name == \"$RELEASE_TAG\" and .draft) | .id")
if [[ -n $draft ]]; then
  gh release edit "$RELEASE_TAG" --target "$GITHUB_SHA" --notes-file dist/release-notes.md
else
  flags=(--draft)
  if [[ $PRERELEASE == true ]]; then flags+=(--prerelease --latest=false); else flags+=(--verify-tag); fi
  gh release create "$RELEASE_TAG" --target "$GITHUB_SHA" --title "$RELEASE_TAG" \
    --notes-file dist/release-notes.md "${flags[@]}"
fi
gh release upload "$RELEASE_TAG" dist/release/pwa-music-* dist/release/SHA256SUMS.txt --clobber
if [[ $PRERELEASE == true ]]; then
  gh release edit "$RELEASE_TAG" --draft=false --prerelease --latest=false
else
  gh release edit "$RELEASE_TAG" --draft=false
fi
