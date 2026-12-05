#!/bin/zsh
# Double-click this file to start the film studio. Close the window to stop it.
# The first start installs what the studio needs, inside this folder only:
#   .venv/  the Python packages (from requirements.txt)
#   bin/    ffmpeg and ffprobe, a pinned build with a checked SHA-256
# Later starts skip the install and open the studio at once.

cd "$(dirname "$0")" || exit 1
PORT="${STUDIO_PORT:-4747}"
URL="http://127.0.0.1:$PORT"

say_step() { print -P "\n%B%F{cyan}==> $1%f%b"; }
say_stop() { print -P "\n%B%F{red}$1%f%b\n"; print "Press Enter to close this window."; read; exit 1; }

# Files downloaded from the internet carry a macOS "quarantine" mark. Remove it from this folder,
# so the next double-click opens without a warning.
xattr -dr com.apple.quarantine . 2>/dev/null

# Already running (a second double-click)? Just open the page.
if curl -s -o /dev/null "$URL/api/revs"; then
  open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"; exit 0
fi

# 1. This build is for Apple Silicon Macs (M1 and later).
if [[ "$(uname -m)" != "arm64" ]]; then
  say_stop "This Mac has an Intel chip. This copy of the studio supports Apple Silicon Macs (M1 and later) only."
fi

# 2. Python 3.12 or later. We never use the Apple stub in /usr/bin, it starts a big developer-tools install.
find_python() {
  local p
  for p in /Library/Frameworks/Python.framework/Versions/3.14/bin/python3 \
           /Library/Frameworks/Python.framework/Versions/3.13/bin/python3 \
           /Library/Frameworks/Python.framework/Versions/3.12/bin/python3 \
           /usr/local/bin/python3 /opt/homebrew/bin/python3; do
    if [[ -x "$p" ]] && "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)' 2>/dev/null; then
      print "$p"; return 0
    fi
  done
  return 1
}
if [[ ! -x .venv/bin/python ]]; then
  PY="$(find_python)" || {
    open "https://www.python.org/downloads/macos/"
    say_stop "Python is not installed yet.
A web page with Python opened. Download the newest \"macOS 64-bit universal2 installer\" (Python 3.14),
open it and click Continue until it is done. Then double-click \"Start the studio\" again."
  }
  say_step "First start: setting up Python packages (this happens once)"
  "$PY" -m venv .venv || say_stop "Could not create the Python folder (.venv)."
fi

# 3. Python packages. Reinstall only when requirements.txt changes.
REQ_HASH="$(shasum -a 256 requirements.txt | cut -d' ' -f1)"
if [[ "$(cat .venv/.requirements-hash 2>/dev/null)" != "$REQ_HASH" ]]; then
  say_step "Installing the Python packages"
  .venv/bin/python -m pip install --disable-pip-version-check -q --upgrade pip
  if ! .venv/bin/python -m pip install --disable-pip-version-check -r requirements.txt; then
    say_step "The exact versions did not install. Trying the flexible list"
    .venv/bin/python -m pip install --disable-pip-version-check -r requirements-loose.txt \
      || say_stop "The Python packages did not install. Check the internet connection and try again."
  fi
  print "$REQ_HASH" > .venv/.requirements-hash
fi

# 4. ffmpeg and ffprobe: ffmpeg 9.1, a static build for Apple Silicon from ffmpeg.martin-riedl.de.
#    The SHA-256 of each zip is pinned here. A file that does not match is deleted and never run.
FF_BASE="https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1"
typeset -A FF_SHA
FF_SHA[ffmpeg]=1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1
FF_SHA[ffprobe]=6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd
for tool in ffmpeg ffprobe; do
  [[ -x "bin/$tool" ]] && continue
  say_step "Downloading $tool (this happens once)"
  mkdir -p bin
  tmp="$(mktemp -d)"
  curl -fL --progress-bar -o "$tmp/$tool.zip" "$FF_BASE/$tool.zip" || say_stop "Could not download $tool. Check the internet connection and try again."
  got="$(shasum -a 256 "$tmp/$tool.zip" | cut -d' ' -f1)"
  if [[ "$got" != "${FF_SHA[$tool]}" ]]; then
    rm -rf "$tmp"; say_stop "The $tool download is not the expected file, so it was deleted. Try again later."
  fi
  unzip -oq "$tmp/$tool.zip" -d "$tmp/out" && mv "$tmp/out/$tool" "bin/$tool" && chmod +x "bin/$tool"
  rm -rf "$tmp"
  [[ -x "bin/$tool" ]] || say_stop "Could not unpack $tool."
done
export PATH="$PWD/bin:$PATH"

# 5. Google Chrome draws the text boxes in a render. Warn, but start anyway.
if [[ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]]; then
  print -P "\n%F{yellow}Google Chrome is not installed. The studio works, but text boxes will not appear in a render.%f"
  print -P "%F{yellow}Install Chrome from https://www.google.com/chrome/ and start the studio again.%f"
fi

# 6. Start the server, open the page once it answers, and stop the server when this window closes.
say_step "Starting the studio"
.venv/bin/python -m studio.server &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT INT TERM HUP
for i in {1..120}; do
  curl -s -o /dev/null "$URL/api/revs" && break
  kill -0 $SERVER 2>/dev/null || say_stop "The studio stopped while starting. The lines above say why."
  sleep 0.5
done
# The studio was tested in Chrome. Use it when it is there, else the default browser.
open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
print -P "\n%B%F{green}The studio is open in your browser: $URL%f%b"
print "Keep this window open while you edit. Close it to stop the studio."
wait $SERVER
