#!/bin/sh
# 在 macOS 上串行打包，以免不同架构同时写入 release/。
set -eu
cd "$(dirname "$0")/.."
if ! command -v ditto >/dev/null 2>&1; then
  echo "打包需要 macOS 自带的 ditto。" >&2
  exit 1
fi

for dir in release/win-unpacked release/win-arm64-unpacked; do
  for name in data anime motion sound; do
    if [ -e "$dir/$name" ]; then
      echo "$dir 中有便携版数据，请在干净的源码目录打包。" >&2
      exit 1
    fi
  done
done

pnpm run build:app
# 直接运行锁定版本的 CLI，避免 pnpm exec 将只供 DSH 使用的 peer 依赖带入桌面包。
unset npm_config_user_agent npm_execpath
for arch in x64 arm64; do
  node node_modules/electron-builder/out/cli/cli.js --win dir "--$arch" --publish never
  node scripts/pack-win-zip.cjs "$arch" --release-only
done
