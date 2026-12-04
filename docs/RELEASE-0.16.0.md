# Native Dark Mode 0.16.0

- **Dim images** now reduces the brightness of large images across all websites. The popup slider adjusts the level from 5% to 90%, with a default of 35%. It works on sites with their own dark theme and leaves small icons at their original brightness.
- Experimental Autodetect has been removed. Saved rules, exclusions, and manual pause settings are retained. The [Autodetect retrospective](https://github.com/ElianFabian/Native-Dark-Mode-for-Chromium/blob/v0.16.0/docs/AUTODETECT-RETROSPECTIVE.md) documents the detection, caching, and first-paint issues.
- The popup shows the rule status next to **Native Dark Mode** and uses tighter spacing. Simulated Native also repairs a case where fixed dark text fill stayed unreadable on a converted panel.

Download **Source code (zip)** and extract it. Open the browser's Extensions page, turn on **Developer mode**, choose **Load unpacked**, and select the extracted `extension` folder.
