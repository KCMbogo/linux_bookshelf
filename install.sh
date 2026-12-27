#!/bin/bash
# Installs or updates Bookshelf for the current user. Your books and reading progress are never touched.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
data="$HOME/.local/share"
app="$data/bookshelf-reader/app"

[ "$(uname -s)" = Linux ] || { echo "Bookshelf works on Linux only."; exit 1; }
[ "$(id -u)" != 0 ] || { echo "Run this without sudo. It asks for your password only if something is missing."; exit 1; }

have() { command -v "$1" > /dev/null; }
missing() {
  /usr/bin/python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2> /dev/null || echo python
  { have pdftoppm && have pdfinfo && have pdftotext && have pdftohtml; } || echo poppler
  { have chromium || have google-chrome || have google-chrome-stable || have chromium-browser; } || echo browser
}

need=$(missing)
if [ -n "$need" ]; then
  if have apt-get; then get="sudo apt-get install"; names="python=python3 poppler=poppler-utils browser=chromium"
  elif have dnf; then get="sudo dnf install"; names="python=python3 poppler=poppler-utils browser=chromium"
  elif have pacman; then get="sudo pacman -S"; names="python=python poppler=poppler browser=chromium"
  else echo "Please install these first: $need (Python 3.11 or newer, poppler tools, Chromium or Chrome)"; exit 1
  fi
  packages=()
  for n in $need; do for pair in $names; do [ "${pair%%=*}" = "$n" ] && packages+=("${pair#*=}"); done; done
  echo "Bookshelf also needs: ${packages[*]}"
  $get "${packages[@]}"
  need=$(missing)
  [ -z "$need" ] || { echo "Still missing: $need. Python must be 3.11 or newer."; exit 1; }
fi

mkdir -p "$app" "$data/applications" "$data/icons/hicolor/scalable/apps" "$HOME/Documents/Books"
rm -rf "$app/web"
cp "$here/bookshelf.py" "$app/"
cp -r "$here/web" "$app/web"
cp "$here/web/icon.svg" "$data/icons/hicolor/scalable/apps/bookshelf-reader.svg"
cat > "$data/applications/bookshelf-reader.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Bookshelf
Comment=Read the books in Documents/Books, page by page
Exec=/usr/bin/python3 -I "$app/bookshelf.py"
Icon=bookshelf-reader
Terminal=false
Categories=Office;Viewer;
Keywords=book;pdf;read;ebook;
StartupWMClass=chrome-127.0.0.1__-Default
EOF
have update-desktop-database && update-desktop-database "$data/applications" || true
echo "Bookshelf is installed. Open it from your apps menu, and put PDFs in $HOME/Documents/Books."
