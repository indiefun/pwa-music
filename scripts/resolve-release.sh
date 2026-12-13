#!/usr/bin/env bash
set -euo pipefail

upstream_repo='guohuiyuan/go-music-api'
stable_tag='^v[0-9]+\.[0-9]+\.[0-9]+$'
pin_pattern='image: \$\{MUSIC_API_IMAGE:-([^}]+)\}'
compose=$(<compose.yaml)
[[ $compose =~ $pin_pattern ]] || { echo 'Cannot find upstream pin in compose.yaml' >&2; exit 1; }
upstream=${BASH_REMATCH[1]}
pin=${upstream#"$upstream_repo:"}
locked=v${pin%@sha256:*}
[[ $locked =~ $stable_tag && $upstream =~ ^guohuiyuan/go-music-api:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$ ]]

tag=$GITHUB_REF_NAME
publish=true
prerelease=false
upstream_release=$locked
if [[ ${DRY_RUN:-false} == true ]]; then
  tag=verify
  publish=false
elif [[ $GITHUB_EVENT_NAME == push ]]; then
  [[ $tag =~ $stable_tag ]] || { echo 'Use a stable tag such as v0.1.0.' >&2; exit 1; }
else
  upstream_release=$(gh api "repos/$upstream_repo/releases/latest" --jq .tag_name)
  [[ $upstream_release =~ $stable_tag ]] || { echo 'Unexpected upstream release tag.' >&2; exit 1; }
  newest=$(printf '%s\n' "$upstream_release" "$locked" | sort -V | tail -n 1)
  if [[ $upstream_release == "$locked" || $upstream_release != "$newest" ]]; then
    echo "Upstream $upstream_release has no newer stable release than the lock $locked."
    exit 0
  fi

  candidate="docker.io/$upstream_repo:${upstream_release#v}"
  manifest=$(docker buildx imagetools inspect "$candidate" --format '{{json .Manifest}}')
  digest=$(jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<<"$manifest")
  jq -e '
    [.manifests[] | select(.platform.os == "linux") | .platform.architecture]
    | (index("amd64") != null and index("arm64") != null)
  ' <<<"$manifest" >/dev/null
  upstream="$candidate@$digest"
  tag="upstream-$upstream_release-${digest:7:12}"
  prerelease=true
fi

if [[ $publish == true ]]; then
  releases=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq '.[] | select(.draft == false) | .tag_name')
  if grep -Fxq "$tag" <<<"$releases"; then
    echo "$tag has already been published."
    exit 0
  fi
fi

{
  echo 'build=true'
  echo "publish=$publish"
  echo "tag=$tag"
  echo "upstream=$upstream"
  echo "upstream_release=$upstream_release"
  echo "prerelease=$prerelease"
  echo "image=ghcr.io/${GITHUB_REPOSITORY,,}"
} >> "$GITHUB_OUTPUT"
