# Native Dark Mode 0.15.2

- Autodetect recognizes light translucent reading panels over dark artwork, including the Gmail inbox layout reported by a user.
- Known fragment views can retain dark paint when switching between a list and an item detail in the same tab. Their detections use the selected cache duration and appear in the searchable cache without item identifiers.
- An empty trailing `#` shares the cache entry of the same URL without it, allowing a cached custom theme to start dark on reload.

Download **Source code (zip)** and extract it. Open the browser's Extensions page, turn on **Developer mode**, choose **Load unpacked**, and select the extracted `extension` folder.
