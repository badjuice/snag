# Changelog

Every change to Snag, newest first. Entries are grouped as **Added**, **Changed**, **Removed** and **Fixed**.
This file is also shown in the "What's new" section of the extension's settings page.

## [Unreleased]

### Added
- **Save button** (on by default, can be turned off): a small round button in the top right corner of the picture or video under the mouse saves it with one click. It shows when it's working and when it's done. Small pictures such as icons don't get one.
- **Full-size pictures** (on by default, can be turned off): when a page shows a small preview, Snag saves the original. Works on images in Reddit comments and posts, X/Twitter, Wikipedia, and on any site that links a thumbnail to its larger picture or offers several sizes. If the full-size picture can't be fetched, the preview is saved instead.

## [0.1.0] - 2026-12-17

First version.

### Added
- **Right-click, save.** *Save image to Downloads* and *Save video to Downloads* on any website. Files go straight into the Downloads folder without asking.
- **WebP pictures are saved in their original format** (on by default, can be turned off). Snag asks the site for the original JPG, PNG or GIF first. If the site only has WebP, the picture is converted: animations become GIF, see-through and lossless pictures PNG, everything else JPG. AVIF pictures are treated the same way.
- **Protected pictures and videos:** works through the layers sites put on top of them: invisible boxes, see-through images, sealed page components. Pictures drawn as a background work too.
- **Right-click where the site blocks it:** the normal menu opens on pictures and videos even if the site turned right-click off (can be turned off in the settings).
- **Sites that block outside downloads:** files are requested the way the page itself would ask for them.
- **Correct file endings:** the type is read from the file itself, not from its address.
- **Original file names** (on by default): files keep the name they have on the website, also when an image resizer hides it in a longer address. Turned off, files are named after the page's title. Existing files are never overwritten.
- **Optional folder** inside Downloads.
- **Firefox support** (version 140 and newer, and browsers based on it such as Zen), next to Helium, Chrome, Edge and other Chromium browsers.
- **A message in the corner** when something can't be saved, with the reason, and while a slow one is being worked on.
- **Settings page** with this changelog. Click the toolbar icon to open it.
