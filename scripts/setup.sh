#!/usr/bin/env bash
# Gets this repo ready to run: checks every tool Mosim needs, installs what it safely can, and
# says exactly what to run for the rest. Safe to run again; finished steps are skipped.
#
#   mosim setup            (or `mosim init` inside this repo, or `bash scripts/setup.sh`)
#   mosim setup --check    only report, change nothing
set -uo pipefail

repo="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
cd "$repo" || exit 1

check_only=false
case "${1:-}" in
  --check) check_only=true ;;
  "") ;;
  *)
    echo "usage: mosim setup [--check]" >&2
    exit 2
    ;;
esac

if [[ -t 1 ]]; then
  green=$'\e[32m' yellow=$'\e[33m' red=$'\e[31m' dim=$'\e[2m' bold=$'\e[1m' reset=$'\e[0m'
else
  green="" yellow="" red="" dim="" bold="" reset=""
fi
ok() { echo "  ${green}✓${reset} $*"; }
doing() { echo "  ${yellow}→${reset} $*"; }
fail() {
  echo "  ${red}✗${reset} $*"
  problems+=("$*")
}
hint() { echo "    ${dim}$*${reset}"; }
step() { echo "${bold}$*${reset}"; }
problems=()

# Ask before anything that downloads or runs an installer. Non-interactive runs answer no.
confirm() {
  $check_only && return 1
  [[ -t 0 ]] || return 1
  read -r -p "    $* [Y/n] " answer
  [[ -z "$answer" || "$answer" =~ ^[Yy] ]]
}

version_major() { sed -E 's/^v?([0-9]+).*/\1/' <<<"$1"; }

os="$(uname -s)"
install_hint() {
  # $1 = what, then per-OS commands.
  case "$os" in
    Darwin) hint "$2" ;;
    Linux)
      if command -v dnf >/dev/null; then
        hint "$3"
      elif command -v apt-get >/dev/null; then
        hint "$4"
      else
        hint "$5"
      fi
      ;;
    *) hint "$5" ;;
  esac
}

# --- Node.js -------------------------------------------------------------------------------
step "Node.js (22+, from .nvmrc)"
want_node="$(cat .nvmrc 2>/dev/null || echo 22)"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
node_major="$(command -v node >/dev/null && version_major "$(node --version)" || echo 0)"
if ((node_major < want_node)) && [[ -s "$NVM_DIR/nvm.sh" ]]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  if nvm use --silent >/dev/null 2>&1; then
    node_major="$(version_major "$(node --version)")"
  elif confirm "Node $want_node isn't installed. Install it with nvm?"; then
    doing "nvm install $want_node"
    nvm install >/dev/null && node_major="$(version_major "$(node --version)")"
  fi
fi
if ((node_major >= want_node)); then
  ok "node $(node --version)"
  npm_major="$(version_major "$(npm --version)")"
  if ((npm_major >= 10)); then ok "npm $(npm --version)"; else
    fail "npm $(npm --version) is too old (need 10+)"
    hint "npm install -g npm@latest"
  fi
else
  if ((node_major > 0)); then fail "Node $want_node+ needed (have $node_major)"; else fail "Node not found"; fi
  hint "Install nvm (https://github.com/nvm-sh/nvm), then: nvm install $want_node"
fi

# --- Rust ----------------------------------------------------------------------------------
step "Rust (version from rust-toolchain.toml)"
[[ -f "$HOME/.cargo/env" ]] && . "$HOME/.cargo/env"
if ! command -v rustup >/dev/null; then
  if confirm "rustup isn't installed. Install it from https://rustup.rs?"; then
    doing "installing rustup"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal \
      && . "$HOME/.cargo/env"
  fi
fi
if command -v rustup >/dev/null; then
  if $check_only; then
    if rustc --version >/dev/null 2>&1; then ok "$(rustc --version)"; else
      fail "the pinned toolchain isn't installed"
      hint "rustup toolchain install"
    fi
  else
    # Same as CI: installs the channel and components the toolchain file pins (no-op when present).
    rustup toolchain install >/dev/null 2>&1 || true
    if rustc --version >/dev/null 2>&1; then ok "$(rustc --version)"; else
      fail "rustup couldn't install the toolchain"
      hint "rustup toolchain install"
    fi
  fi
else
  fail "Rust (rustup) not found"
  hint "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
fi

# --- C compiler ----------------------------------------------------------------------------
step "C compiler (Rust crates build bundled C code: SQLite, libdbus, tree-sitter)"
if command -v cc >/dev/null || command -v gcc >/dev/null || command -v clang >/dev/null; then
  ok "$( (cc --version 2>/dev/null || gcc --version 2>/dev/null || clang --version) | head -1)"
else
  fail "no C compiler found"
  install_hint "C compiler" \
    "xcode-select --install" \
    "sudo dnf group install development-tools" \
    "sudo apt-get install build-essential" \
    "install gcc or clang with your package manager"
fi

# --- cargo-nextest -------------------------------------------------------------------------
step "cargo-nextest (runs the Rust tests in npm test)"
if command -v cargo-nextest >/dev/null; then
  ok "$(cargo nextest --version 2>/dev/null | head -1)"
elif command -v cargo >/dev/null && confirm "cargo-nextest is missing. Install it (a few minutes)?"; then
  if command -v cargo-binstall >/dev/null; then
    doing "cargo binstall cargo-nextest"
    cargo binstall -y --secure cargo-nextest
  else
    doing "cargo install cargo-nextest --locked"
    cargo install cargo-nextest --locked
  fi
  if command -v cargo-nextest >/dev/null; then ok "cargo-nextest installed"; else fail "cargo-nextest install failed"; fi
else
  fail "cargo-nextest not found (only needed for npm test)"
  hint "cargo install cargo-nextest --locked"
fi

# --- cargo-sweep ---------------------------------------------------------------------------
step "cargo-sweep (mosim start removes old builds from target/ with it)"
if command -v cargo-sweep >/dev/null; then
  ok "cargo-sweep"
elif command -v cargo >/dev/null && confirm "cargo-sweep is missing. Install it (a minute)?"; then
  if command -v cargo-binstall >/dev/null; then
    doing "cargo binstall cargo-sweep"
    cargo binstall -y --secure cargo-sweep
  else
    doing "cargo install cargo-sweep --locked"
    cargo install cargo-sweep --locked
  fi
  if command -v cargo-sweep >/dev/null; then ok "cargo-sweep installed"; else fail "cargo-sweep install failed"; fi
else
  fail "cargo-sweep not found (without it target/ grows until you run cargo clean)"
  hint "cargo install cargo-sweep --locked"
fi

# --- npm packages --------------------------------------------------------------------------
step "npm packages (includes the Electron download, ~100 MB the first time)"
if ! command -v npm >/dev/null; then
  fail "skipped: npm not available"
elif [[ -d node_modules && node_modules/.package-lock.json -nt package-lock.json ]]; then
  ok "up to date"
elif $check_only; then
  fail "npm packages missing or older than package-lock.json"
  hint "npm install"
else
  doing "npm install"
  if npm install --no-fund --no-audit; then ok "installed"; else fail "npm install failed"; fi
fi

# --- First build of the core ---------------------------------------------------------------
step "Mosim core (debug build the desktop app runs)"
if ! command -v cargo >/dev/null; then
  fail "skipped: cargo not available"
elif $check_only; then
  if [[ -x target/debug/mosim ]]; then ok "target/debug/mosim exists"; else
    fail "not built yet"
    hint "cargo build -p mosim-cli"
  fi
else
  doing "cargo build -p mosim-cli"
  if cargo build -q -p mosim-cli; then ok "target/debug/mosim"; else fail "core build failed"; fi
fi

# --- Dev signing identity (macOS) ----------------------------------------------------------
# The keychain trusts the exact binary that saved a key. Cargo's ad-hoc signature changes with
# every rebuild, so macOS would ask for keychain access again each time; signed with a
# certificate (scripts/sign-dev.mjs does it before each run), "Always Allow" lasts.
if [[ "$os" == Darwin ]]; then
  step "Dev signing identity (keeps keychain access across rebuilds)"
  identities="$(security find-identity -p codesigning 2>/dev/null)"
  if grep -E '"Apple Development:' <<<"$identities" | grep -vq CSSMERR; then
    ok "Apple Development certificate"
  elif grep -q '"Mosim Dev"' <<<"$identities"; then
    ok "Mosim Dev (self-signed)"
  elif confirm "Make a self-signed \"Mosim Dev\" code-signing certificate in your login keychain?"; then
    tmp="$(mktemp -d)"
    if /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Mosim Dev" \
      -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" \
      -addext "basicConstraints=critical,CA:false" -keyout "$tmp/key.pem" -out "$tmp/cert.pem" \
      >/dev/null 2>&1 \
      && /usr/bin/openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" \
        -name "Mosim Dev" -passout pass:mosim -out "$tmp/id.p12" \
      && security import "$tmp/id.p12" -P mosim -T /usr/bin/codesign >/dev/null; then
      ok "Mosim Dev (self-signed)"
    else
      fail "couldn't make the Mosim Dev certificate"
    fi
    rm -rf "$tmp"
  else
    fail "no code-signing identity: macOS asks for keychain access after every rebuild"
    hint "run mosim setup again and accept, or sign in to Xcode for an Apple Development certificate"
  fi
fi

# --- The `mosim` command -------------------------------------------------------------------
step "mosim command (scripts/mosim on your PATH)"
launcher="$repo/scripts/mosim"
bin_dir="$HOME/.local/bin"
resolves_to_launcher() { [[ "$(readlink -f "$(command -v mosim 2>/dev/null)" 2>/dev/null)" == "$launcher" ]]; }
case "$(basename "${SHELL:-}")" in
  zsh) rc="$HOME/.zshrc" ;;
  bash) if [[ "$os" == Darwin ]]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
  *) rc="" ;;
esac
if resolves_to_launcher; then
  ok "mosim → scripts/mosim"
elif confirm "Put the \`mosim\` command on your PATH (link it into ~/.local/bin)?"; then
  mkdir -p "$bin_dir" && ln -sfn "$launcher" "$bin_dir/mosim" && doing "linked $bin_dir/mosim"
  if [[ ":$PATH:" != *":$bin_dir:"* ]]; then
    export PATH="$bin_dir:$PATH"
    if [[ -n "$rc" ]] && ! grep -qs 'mosim dev launcher' "$rc"; then
      printf '\n# mosim dev launcher\nexport PATH="$HOME/.local/bin:$PATH"\n' >>"$rc"
      doing "added ~/.local/bin to PATH in $rc"
    fi
  fi
  # An older `mosim` earlier on PATH (e.g. the shim the pre-rewrite app wrote to ~/.mosim/bin)
  # would still win. Offer to move it aside.
  hash -r
  other="$(command -v mosim 2>/dev/null)"
  if [[ -n "$other" && "$other" != "$bin_dir/mosim" ]] && ! resolves_to_launcher; then
    if confirm "$other shadows the launcher. Move it to $other.old?"; then
      mv "$other" "$other.old" && hash -r
    fi
  fi
  if resolves_to_launcher; then
    ok "mosim → scripts/mosim (open a new terminal, or run: exec \$SHELL)"
  else
    fail "mosim still resolves to $(command -v mosim)"
    hint "remove it, or put $bin_dir first on PATH"
  fi
else
  fail "mosim isn't on PATH (or points somewhere else: $(command -v mosim 2>/dev/null || echo none))"
  hint "mkdir -p ~/.local/bin && ln -sfn \"$launcher\" ~/.local/bin/mosim"
  hint "and make sure ~/.local/bin comes first on PATH"
fi

# --- Optional extras -----------------------------------------------------------------------
step "Optional"
for pair in "claude:coding agent" "codex:coding or art agent" "omp:coding agent"; do
  cli="${pair%%:*}"
  role="${pair#*:}"
  if command -v "$cli" >/dev/null; then ok "$cli CLI ($role)"; else
    echo "  ${dim}-${reset} $cli CLI not found (a $role; pick yours in Settings · Agents; not needed to run the editor)"
  fi
done

# --- Summary -------------------------------------------------------------------------------
echo
if ((${#problems[@]} == 0)); then
  echo "${green}${bold}Ready.${reset} Run: mosim start desktop  (or: npm run dev)"
else
  echo "${red}${bold}${#problems[@]} thing(s) need attention:${reset}"
  for p in "${problems[@]}"; do echo "  - $p"; done
  echo "Fix them (commands above), then run mosim setup again."
  exit 1
fi
