#!/bin/sh
# Starts Live Market Charts on Linux or macOS: installs what is missing, builds the web app, runs the
# server and opens it in the browser. Press Ctrl+C to stop it. start-dashboard.bat does the same on
# Windows: change the two together.
#
# Optional settings, set before running (for example `MD_PORT=9090 sh start-dashboard.sh`):
#   MD_DATA_DIR      where your data lives (default: ~/md-data); a relative one is taken from the
#                    folder you start this script in
#   MD_PORT          the port (default: 8080)
#   MD_HOST          127.0.0.1 = this computer only (default); 0.0.0.0 = other devices on your
#                    network too
#   MD_LOG_LEVEL     warn (default), info or debug
#   MD_OPEN_BROWSER  0 = do not open the browser

say() {
  printf '%s\n' "$*"
}

fail() {
  if [ $# -gt 0 ]; then say "$*" >&2; fi
  say '' >&2
  say 'Something above failed, so Live Market Charts was not started.' >&2
  exit 1
}

started_in=$(pwd)
cd "$(dirname "$0")" || fail "Cannot open the folder this script is in."

if [ -z "${MD_DATA_DIR:-}" ]; then
  [ -n "${HOME:-}" ] || fail 'HOME is not set, so set MD_DATA_DIR to the folder for your data.'
  MD_DATA_DIR="$HOME/md-data"
fi
case $MD_DATA_DIR in
  /*) ;;
  *) MD_DATA_DIR="$started_in/$MD_DATA_DIR" ;;
esac
: "${MD_PORT:=8080}"
: "${MD_LOG_LEVEL:=warn}"
export MD_DATA_DIR MD_PORT MD_LOG_LEVEL

command -v node >/dev/null 2>&1 || fail 'Node.js 24 is not installed: https://nodejs.org'
node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
process.exit(major > 24 || (major === 24 && minor >= 11) ? 0 : 1);' ||
  fail "Live Market Charts needs Node.js 24.11 or later, and this is $(node --version):" \
    'https://nodejs.org'
command -v corepack >/dev/null 2>&1 ||
  fail 'corepack is missing; newer Node.js releases leave it out. Install it with:' \
    'npm install --global corepack'

log=$(mktemp "${TMPDIR:-/tmp}/md-dashboard.XXXXXX") || fail 'Cannot make a file for the install log.'
trap 'rm -f "$log"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Always: a pull may have added a dependency, and it takes a second when nothing changed.
say 'Checking dependencies...'
corepack pnpm install --frozen-lockfile >"$log" 2>&1 || { cat "$log"; fail; }

say 'Building the web app...'
corepack pnpm --filter @md/web build >"$log" 2>&1 || { cat "$log"; fail; }

rm -f "$log"
trap - EXIT INT TERM

url="http://127.0.0.1:$MD_PORT"
say ''
say "Live Market Charts: $url   (data: $MD_DATA_DIR)"
say 'Press Ctrl+C to stop it.'
say ''

if [ "${MD_OPEN_BROWSER:-}" != 0 ]; then
  if [ "$(uname)" = Darwin ]; then
    opener=open
  elif command -v xdg-open >/dev/null 2>&1; then
    opener=xdg-open
  else
    opener=
  fi
  if [ -n "$opener" ]; then
    # Opens the browser once the server answers, so the first page never fails to connect.
    node -e 'const health = process.argv[1];
const answers = () =>
  fetch(health, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
(async () => {
  for (let tries = 0; tries < 120; tries += 1) {
    if (await answers()) process.exit(0);
    await new Promise((done) => setTimeout(done, 500));
  }
  process.exit(1);
})();' "$url/api/health" && "$opener" "$url" >/dev/null 2>&1 &
  else
    say "Open $url in your browser."
  fi
fi

cd apps/server || fail 'The server folder, apps/server, is missing.'
exec node --disable-warning=ExperimentalWarning src/main.ts
