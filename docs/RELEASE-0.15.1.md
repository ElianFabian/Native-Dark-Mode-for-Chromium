# Native Dark Mode 0.15.1

- Autodetect pauses all saved rules, including exclusions. Turning it off restores saved-rule behavior according to the previous manual pause setting.
- Autodetect can use a light-page detection while a tab is still loading if the same completed top-level document remains in place. This fixes a missed activation on LinkedIn's password recovery page.
- Simulated Native, Soft dark, and High contrast preserve a tonal step on raised form cards with a dark outer shadow. The card keeps its original shadow and geometry.

Download **Source code (zip)** and extract it. Open the browser's Extensions page, turn on **Developer mode**, choose **Load unpacked**, and select the extracted `extension` folder.
