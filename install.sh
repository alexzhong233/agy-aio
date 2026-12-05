#!/usr/bin/env sh
# agy-aio 一键安装入口（POSIX sh，兼容 macOS 与 Linux）。
# 本脚本负责探测 Node.js >= 18.18.0，然后转交给 bin/agy-aio.mjs install。

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
CLI_ENTRY="$SCRIPT_DIR/bin/agy-aio.mjs"
NODE_MIN="18.18.0"
NODE_CHECK='const [M,m]=process.versions.node.split(".").map(Number); if(M<18||(M===18&&m<18)) process.exit(1)'
HOME_DIR=${HOME:-}
NVM_ROOT=${NVM_DIR:-}
XDG_DATA_ROOT=${XDG_DATA_HOME:-}

node_exists() {
  [ -n "${1:-}" ] || return 1
  if [ -x "$1" ]; then
    return 0
  fi
  command -v "$1" >/dev/null 2>&1
}

node_version_ok() {
  [ -n "${1:-}" ] || return 1
  "$1" -e "$NODE_CHECK" >/dev/null 2>&1
}

# 在 root 下查找所有匹配 suffix 的 Node，按版本号数值排序并取最新一个。
newest_node_in() {
  _root=$1
  _suffix=$2
  [ -d "$_root" ] || return 0

  _versions=""
  for _dir in "$_root"/*; do
    [ -d "$_dir" ] || continue
    [ -x "$_dir/$_suffix" ] || continue
    _base=${_dir##*/}
    _ver=${_base#v}
    _versions="${_versions}${_ver} ${_dir}
"
  done

  [ -n "$_versions" ] || return 0

  _newest=$(
    printf '%s' "$_versions" \
      | sort -t. -k1,1n -k2,2n -k3,3n \
      | tail -n 1 \
      | cut -d' ' -f2-
  )

  if [ -n "$_newest" ]; then
    printf '%s\n' "$_newest/$_suffix"
  fi
}

NODE_BIN=""
FOUND_ANY=0

try_node() {
  _candidate=${1:-}
  [ -n "$_candidate" ] || return 0
  node_exists "$_candidate" || return 0
  FOUND_ANY=1
  if node_version_ok "$_candidate"; then
    NODE_BIN=$_candidate
  fi
}

# 1. PATH 中的 node
if [ -z "$NODE_BIN" ]; then
  try_node "$(command -v node 2>/dev/null || true)"
fi

# 2. Homebrew / Linuxbrew / 系统包管理器常见路径
for _sys_node in \
  /opt/homebrew/bin/node \
  /usr/local/bin/node \
  /usr/bin/node \
  /home/linuxbrew/.linuxbrew/bin/node \
  /snap/bin/node; do
  if [ -z "$NODE_BIN" ]; then
    try_node "$_sys_node"
  fi
done

# 3. nvm（优先 NVM_DIR，再回退 ~/.nvm）
if [ -z "$NODE_BIN" ]; then
  if [ -n "$NVM_ROOT" ]; then
    try_node "$(newest_node_in "$NVM_ROOT/versions/node" "bin/node")"
  elif [ -n "$HOME_DIR" ]; then
    try_node "$(newest_node_in "$HOME_DIR/.nvm/versions/node" "bin/node")"
  fi
fi

# 4. fnm（Linux XDG / macOS Application Support）
if [ -z "$NODE_BIN" ] && [ -n "$HOME_DIR" ]; then
  _fnm_xdg="${XDG_DATA_ROOT:-$HOME_DIR/.local/share}/fnm/node-versions"
  try_node "$(newest_node_in "$_fnm_xdg" "installation/bin/node")"
fi
if [ -z "$NODE_BIN" ] && [ -n "$HOME_DIR" ]; then
  try_node "$(newest_node_in "$HOME_DIR/Library/Application Support/fnm/node-versions" "installation/bin/node")"
fi

# 5. mise / asdf / Volta
if [ -z "$NODE_BIN" ] && [ -n "$HOME_DIR" ]; then
  for _mgr_node in \
    "${XDG_DATA_ROOT:-$HOME_DIR/.local/share}/mise/shims/node" \
    "$HOME_DIR/.asdf/shims/node" \
    "$HOME_DIR/.volta/bin/node"; do
    if [ -z "$NODE_BIN" ]; then
      try_node "$_mgr_node"
    fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  printf '\n' >&2
  if [ "$FOUND_ANY" -eq 1 ]; then
    printf '错误：检测到 Node.js，但版本低于 %s。\n' "$NODE_MIN" >&2
    printf 'Error: Node.js was found, but its version is lower than %s.\n' "$NODE_MIN" >&2
  else
    printf '错误：未检测到 Node.js。\n' >&2
    printf 'Error: Node.js was not found.\n' >&2
  fi
  printf '\n' >&2
  printf '请安装 Node.js %s 或更高版本 / Please install Node.js >= %s:\n' "$NODE_MIN" "$NODE_MIN" >&2
  printf '  macOS:   brew install node\n' >&2
  printf '  Linux:   使用系统包管理器（apt/dnf/pacman）或 nvm 安装 Node.js LTS\n' >&2
  printf '  通用:    https://nodejs.org/\n' >&2
  printf '\n' >&2
  printf '安装后请重新打开终端再运行本脚本。\n' >&2
  printf 'Reopen your terminal and run this script again.\n' >&2
  exit 1
fi

if [ ! -f "$CLI_ENTRY" ]; then
  printf '错误：找不到 CLI 入口 / Error: CLI entry not found: %s\n' "$CLI_ENTRY" >&2
  exit 1
fi

"$NODE_BIN" "$CLI_ENTRY" install "$@"

DRY_RUN=0
for _arg in "$@"; do
  case "$_arg" in
    --dry-run) DRY_RUN=1 ;;
  esac
done

if [ "$DRY_RUN" -eq 0 ]; then
  printf '\n'
  printf '提示 / Tip: 之后可以直接调用 agy-aio：\n'
  printf '  node "%s" status\n' "$CLI_ENTRY"
  printf '\n'
  printf '如需全局命令，可创建符号链接（确保入口文件可执行）：\n'
  printf '  mkdir -p "$HOME/.local/bin"\n'
  printf '  chmod +x "%s"\n' "$CLI_ENTRY"
  printf '  ln -sf "%s" "$HOME/.local/bin/agy-aio"\n' "$CLI_ENTRY"
  printf '  # 确保 "$HOME/.local/bin" 已加入 PATH\n'
fi
