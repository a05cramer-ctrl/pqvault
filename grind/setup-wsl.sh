#!/bin/bash
# PQVAULT grind box setup, inside WSL (Ubuntu). keys.ps1 runs it; safe to run again.
#   setup-wsl.sh install <folder with pqv_grind.py>   pqb (pinned), venv, SSH key, run.sh
#   setup-wsl.sh store-vast-key                         vast.ai API key from stdin -> ~/.config/pqvault (0600)
#   setup-wsl.sh info                                    JSON: run.sh path, SSH public key
#   setup-wsl.sh check                                   JSON: what works
set -euo pipefail
PQB_REPO=https://github.com/fireblocks-labs/pqb
PQB_COMMIT=e99da3d
G="$HOME/pqvault-grind"
KEY="$HOME/.ssh/pqvault_vast"
VAST="$HOME/.config/pqvault/vast_api_key"

case "${1:-}" in
  install)
    src="${2:?folder with pqv_grind.py}"
    need=""
    for p in python3 git ssh; do command -v "$p" >/dev/null || need="$need $p"; done
    python3 -c 'import venv, ensurepip' 2>/dev/null || need="$need python3-venv"
    if [ -n "$need" ]; then
      echo "Installing:$need (your Ubuntu password may be asked)" >&2
      sudo apt-get update -qq >&2
      sudo apt-get install -y -qq python3 python3-venv git openssh-client >&2
    fi
    mkdir -p "$G"
    cp "$src/pqv_grind.py" "$G/pqv_grind.py"
    if [ ! -d "$G/pqb/.git" ]; then git clone -q "$PQB_REPO" "$G/pqb" >&2; fi
    git -C "$G/pqb" fetch -q origin >&2 || true
    git -C "$G/pqb" checkout -q "$PQB_COMMIT" >&2
    [ -x "$G/.venv/bin/python" ] || python3 -m venv "$G/.venv" >&2
    "$G/.venv/bin/pip" install -q -U pip >&2
    "$G/.venv/bin/pip" install -q -e "$G/pqb/pqb" >&2
    mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
    [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C pqvault-vast -f "$KEY" >&2
    cat > "$G/run.sh" <<RUN
#!/bin/sh
# PQVAULT: the grind driver with this box's vast.ai key file and SSH key (never on a command line)
export PQB_VAST_API_KEY_FILE="$VAST"
export PQB_SSH_KEY="$KEY"
export PQB_CUDA_GRINDER="$G/pqb/grinder"
# jobs are ground on the Linux filesystem (file locks and sockets), copied from the Windows work dir
export PQV_JOBS_HOME="$G/jobs"
exec "$G/.venv/bin/python" -I "$G/pqv_grind.py" "\$@"
RUN
    chmod 755 "$G/run.sh"
    mkdir -p "$G/jobs"
    printf '{"home":"%s","run":"%s","ssh_pub":"%s"}\n' "$HOME" "$G/run.sh" "$(cat "$KEY.pub")"
    ;;
  info)
    printf '{"home":"%s","run":"%s","ssh_pub":"%s"}\n' "$HOME" "$G/run.sh" "$(cat "$KEY.pub" 2>/dev/null)"
    ;;
  store-vast-key)
    umask 077
    mkdir -p "$(dirname "$VAST")"
    tr -d '\r\n ' > "$VAST"
    [ -s "$VAST" ] && echo '{"stored":true}' || echo '{"stored":false}'
    ;;
  check)
    oracle=$("$G/.venv/bin/python" -I -c 'from pqb import oracle; print(oracle.active().can_verify_script)' 2>/dev/null || echo error)
    printf '{"run":%s,"vast_key":%s,"ssh_key":%s,"core_oracle":"%s"}\n' \
      "$([ -x "$G/run.sh" ] && echo true || echo false)" "$([ -s "$VAST" ] && echo true || echo false)" \
      "$([ -f "$KEY" ] && echo true || echo false)" "$oracle"
    ;;
  *) echo "usage: setup-wsl.sh install DIR | info | store-vast-key | check" >&2; exit 2 ;;
esac
