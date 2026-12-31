#!/usr/bin/env bash
set -euo pipefail

worker="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo="$worker/.upstream/arsi-source"
revision="$(tr -d '[:space:]\r' < "$worker/arsi.version")"
url=https://github.com/ARSI-LAB/ARSI.git

if [[ -d "$repo/.git" ]]; then
    if [[ "$(git -C "$repo" rev-parse HEAD)" != "$revision" ]] ||
       [[ "$(git -C "$repo" remote get-url origin)" != "$url" ]]; then
        printf '%s\n' "请为该项目提供指定版本的 ARSI 检出目录 $repo。" >&2
        exit 1
    fi
else
    git init --quiet "$repo"
    git -C "$repo" fetch --quiet --depth 1 "$url" "$revision"
    git -C "$repo" checkout --quiet --detach FETCH_HEAD
    git -C "$repo" remote add origin "$url"
fi

git -C "$repo" rev-parse HEAD
