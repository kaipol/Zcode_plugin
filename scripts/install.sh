#!/usr/bin/env bash
# zcode-suite one-click installer (macOS / Linux): all three features and
# builtin model rules (revision = 9999), refreshed on every installation.
# usage: ./scripts/install.sh [--only modelhub|zcodeplus|sessionrewind] [--no-watch]
#        [--no-skill] [--force-close] [--resources <dir>]
#        [--provider <id> --header-preset <name>] [--header <Name:Value>] [--clear-headers]
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v node >/dev/null 2>&1; then
  echo "[x] 未找到 node。请先安装 Node.js >= 18: https://nodejs.org" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[x] Node.js >= 18 必需（当前 $(node -v)）" >&2
  exit 1
fi

echo "[i] 安装 model-hub + zcode+ + 会话回退；每次安装更新内置模型智能配置（revision = 9999）"
exec node bin/zcode-suite.mjs install "$@"
