#!/bin/bash
# Removes the app. Keeps your books, reading progress and bookmarks.
set -euo pipefail
data="$HOME/.local/share"
rm -rf "$data/bookshelf-reader/app" "$data/bookshelf-reader/window" "$HOME/.cache/bookshelf-reader"
rm -f "$data/applications/bookshelf-reader.desktop" "$data/icons/hicolor/scalable/apps/bookshelf-reader.svg"
echo "Bookshelf is removed. Your books are still in $HOME/Documents/Books, and your progress is in $data/bookshelf-reader."
