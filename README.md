# Bookshelf

A private, offline reader that makes PDFs feel like real books. Your PDFs stand on a shelf as covers, open as
facing pages, and turn with a page curl that follows your hand. Scanned pages are cleaned up as you read.
The PDF files themselves are never changed.

## Install

Linux, with Python 3.11 or newer. The installer offers to add anything else that is missing.

    git clone https://github.com/KCMbogo/linux_bookshelf.git
    cd linux_bookshelf
    ./install.sh

Then open **Bookshelf** from your apps menu. Put PDFs in `Documents/Books`; each subfolder becomes a shelf.

To update: `git pull`, then `./install.sh` again. To remove: `./uninstall.sh`.

## Controls

| Input | What it does |
|---|---|
| Drag, two-finger swipe, arrow keys, mouse wheel, click a page's outer edge | Turn the page |
| Click the middle | Show or hide the controls |
| `W`, or **Fill width** | Make the book as wide as the window, or show whole pages again |
| `+` `-` `0`, `Ctrl` + wheel | Larger, smaller, whole pages. Each book keeps its size |
| Double-click the middle | A quick closer look, and back |
| Wheel, `↑` `↓`, drag | Move around a book that is larger than the window |
| `Space`, `Page Down` | Read on: down the left page, down the right page, then turn |
| `H`, or **Highlight** | Pick up the highlighter: click a sentence, or drag across words. `H` again puts it down |
| Click a highlight | Write a note, change its colour, or remove it. `Ctrl` + `Z` brings a removed one back |
| `N`, or **Notes** | All highlights and notes in this book |
| `B` | Bookmark |
| Right-click a line, or **Mark line** | Mark the line where you stopped. Do it again on the same line to remove it |
| `L` | Go to the marked line |
| `C` | Chapters and bookmarks |
| `/` | Search |
| `F` | Full screen |
| `Esc` | Back to the shelf |

## Move to a new computer

Books and reading progress are not part of this repository. On the old computer, close Bookshelf and run:

    cd ~ && tar czf bookshelf-backup.tar.gz --ignore-failed-read Documents/Books \
      .local/share/bookshelf-reader/reading.json .local/share/bookshelf-reader/catalog.json

Copy `bookshelf-backup.tar.gz` to the new computer's home folder, install Bookshelf, and run:

    cd ~ && tar xzf bookshelf-backup.tar.gz

- `reading.json` holds your page, marked line, bookmarks, highlights and notes in each book.
- `catalog.json` is optional and holds corrected titles and chapter lists.

Planned features are in [ROADMAP.md](ROADMAP.md).

## How it works

`bookshelf.py` is a small web server that only this computer can reach. It opens in its own Chromium or Chrome
window and stops when the window closes. Poppler draws the pages, and `web/page-worker.js` cleans them.

The Literata font is under the SIL Open Font License (`web/vendor/LITERATA-LICENSE.txt`).
