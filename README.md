## About

This is an Alt-Tab "view" for Cinnamon that looks exactly like the Window Selection screen (default shortcut Ctrl+Alt+Down).\
Main reason this was done was because Window Selection already has a tiled grid with large live window previews and relative sizes of windows.

This was written by AI. A first version was written by Claude Sonnet 4.6 then Claude Opus 4.7 was used to fix whatever Sonnet did poorly so the code may not be the cleanest.

After install you can select "Custom (Grid)", in *System Settings → Windows → Alt-Tab*

## Overview

The default switchers from cinnamon are located at `/usr/share/cinnamon/js/ui/appSwitcher`.

We add a new one [`gridSwitcher.js`](appSwitcher/gridSwitcher.js).

Minimal additional changes are needed for registering this new appSwitcher with cinnamon, and adding a new menu item in the settings. These changes are provided as patches. The patches are just text so they can be read to see the actual changes.

## Considerations

### Cinamon version

This was built and tested against **Cinnamon 6.4.8** on **X11**.

Without major changes, this should work with newer versions of cinnamon since the patches allow line number shifts and some fuzz in the context around the changes.\
Verified no changes to the code till 6.6.8

### Updates

Updates to the `cinnamon-common` package WILL **wipe** these changes. You'll need to reapply.

## Installation

Just add/modify the relevant files

```bash
cd /path/to/this/repository

# Copy the new switcher
sudo cp appSwitcher/gridSwitcher.js /usr/share/cinnamon/js/ui/appSwitcher/

# Apply the two patches. -b leaves .orig backups next to each file
sudo patch -b -p1 -d /usr/share/cinnamon < windowManager.js.patch # Register the new switcher
sudo patch -b -p1 -d /usr/share/cinnamon < cs_windows.py.patch    # Add the menu item
```

Then **restart Cinnamon**. On an X11 session press <kbd>Alt</kbd>+<kbd>F2</kbd>, type `r`, and press Enter, OR use <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Esc</kbd>.

The style can be selected via **System Settings → Windows → Alt-Tab → "Alt-Tab switcher style" → Custom (Grid)**\
May need to re-open System Settings

## Uninstall

Reset the switcher style to anything else *first*.

Restore the `.orig` backups created by `patch -b` if you have them.\
Otherwise restore them from the [Cinnamon repository](https://github.com/linuxmint/cinnamon), checking out the tag that matches your Cinnamon version (the tags are just the version number, e.g. `6.4.8`).

```bash
cd /usr/share/cinnamon
sudo mv "js/ui/windowManager.js"{.orig,}
sudo mv "cinnamon-settings/modules/cs_windows.py"{.orig,}
sudo rm "js/ui/appSwitcher/gridSwitcher.js"
# then restart Cinnamon again
```