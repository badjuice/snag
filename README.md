<p align="center"><img src="icons/icon128.png" width="96" alt="Snag logo"></p>

<h1 align="center">Snag</h1>

<p align="center">Right-click a picture or video on a website and save it to your Downloads folder, with no "Save as" window.</p>

## What it does

- Adds *Save image to Downloads* and *Save video to Downloads* to the right-click menu.
- Puts a round save button in the top right corner of the picture or video under the mouse. Pictures smaller than 100 × 100 pixels on screen, such as icons and profile pictures, don't get one.
- Saves the full-size picture when the page shows a smaller preview. This covers Reddit comment images, X/Twitter, Wikipedia, and any page that links a thumbnail to a larger image file or lists several sizes in `srcset`. If the full-size file can't be fetched, Snag saves the preview.
- WebP and AVIF pictures are saved as JPG, PNG or GIF. Snag first asks the site for the original file. If the site only has WebP, Snag converts it: animations to GIF, transparent or lossless pictures to PNG, everything else to JPG.
- Works on pictures covered by an invisible layer or a see-through spacer image, and on sites that turn off right-click.
- Files keep the name the site gives them, or take the page's title instead.
- A file with the same name is never overwritten: the new one gets a number, as in `photo (1).jpg`.
- Files can go into a folder inside Downloads.

The save button, full-size saving, WebP conversion, naming and folder are set on the settings page: click Snag's icon in the toolbar.

Videos that a site streams in small pieces (HLS or DASH, which YouTube uses) can't be saved. Snag shows a message when that's the case.

## Install

First download this project (green **Code** button → **Download ZIP**) and unzip it.

**Helium, Chrome, Brave, Edge and other Chromium browsers**

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the unzipped folder.

**Firefox, Zen and other Firefox-based browsers** (version 140 or newer)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and pick `manifest.json` in the unzipped folder.

Firefox removes add-ons loaded this way when it closes, because it only keeps ones signed by Mozilla.

While loading, Firefox warns that `"offscreen"` is not a known permission. Ignore it. Chromium browsers need that permission for the hidden page where Snag fetches and converts pictures; Firefox does that work in Snag's background page and skips the permission.

## Credits & licence

Made by [BadJuice](https://github.com/badjuice), built with [Claude Code](https://claude.com/claude-code).

Licensed under the [GNU General Public License v2.0](LICENSE).
