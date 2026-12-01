# Extension interface

## Views and structure

The [toolbar popup](../extension/popup.html) works on the active tab. It shows the site and rule status, then the scope, website theme, and save actions. The [rule manager](../extension/options.html) has a persistent editor beside the saved rules and Trash. It owns rule defaults, sorting, domain groups, and backup import and export. [popup.js](../extension/popup.js) drives both views. [popup.css](../extension/popup.css) provides shared styles and [options.css](../extension/options.css) handles the manager layout.

Keep the address, scope chips, and switches together. Show Include subpaths last for path rules. The manager editor stays sticky on wide layouts and scrolls with the page. Keep appearance controls separate from website settings. The popup groups appearance in a menu, while the manager exposes its controls in the toolbar.

Group Rule defaults and Autodetect beside the Rule editor heading. The manager uses a wider desktop workspace with space for all theme chips. The editor's activation and save actions share a row when space allows. While editing, Save settings and Cancel share that row. In Trash, stack Restore above Delete permanently and align both actions to the right.

Keep the popup compact by grouping the site and rule status with the title and placing theme descriptions on their chips as tooltips. Preserve control sizes and allow wrapping and scrolling at larger text scales.

Shorten the hostname in the middle only when its label runs out of room. Prefer keeping the registered domain and allow two lines with enlarged text. A shortened label exposes the full hostname by hover, keyboard focus, or activation and uses the full hostname as its accessible name.

In saved rule and Trash rows, give the address its own line above the state and theme metadata. Ellipsize an overflowing address at the end and expose the complete scope in a selectable tooltip on hover, keyboard focus, or activation. Keep the full address as the control's accessible text. Short addresses remain plain text, and truncation updates with the available width and UI text scale.

## Components

- Use fieldsets and legends for groups of radio chips. Keep the native radio input and its keyboard behavior. Read and write the selected value through [choices.js](../extension/choices.js).
- Use labeled native checkboxes styled as switches for independent boolean settings. Disable unavailable controls and retain a clear explanation when the action is relevant.
- Use native dialogs for confirmation and rule defaults. Give dialogs an accessible title and explicit dismissal controls. In Rule defaults, use the same rounded `rule-field` cards as the editor. Show website and path switches in separate, persistent groups, with Include subpaths last in the path group. Scope chips choose which scope new rules start with.
- Associate tooltips with controls using `aria-describedby`. Tooltips open after 800 ms on hover and immediately on keyboard focus. They remain visible while hovered and can be dismissed by click or Escape.
- Keep focus visible, respect reduced motion, and check wrapping from 75% to 200% text size. Localize visible text and accessible names in all nine interface catalogs. Use `data-i18n`, `data-i18n-label`, and `t()` for static labels, accessible names, and dynamic text respectively.

## Rule workflows

Keep search, ordering and grouping controls below the sticky toolbar while scrolling inside the saved rules card. Base stickiness on measured control and toolbar heights so the list retains room when text wraps or the viewport is short.

The button beside Saved websites and sections pauses or resumes saved-rule application for the browser profile. Store the pause independently of the rules. A uniform translucent veil covers the card during the pause, and the resume button stays above it. The veil allows pointer input through to the list controls. The pause stays outside backups.

The popup opens the matching saved rule or drafts a new one using Rule defaults. Defaults prefill new rules in both views and never change a saved rule on their own. Website and path defaults keep separate domain switches that can be edited together, and path defaults can include or exclude subpaths.

The popup's **Autodetect** switch sits beside the title and can wrap at large text sizes. It shares a device-local preference with the manager's **Autodetect** dialog, which also offers the theme and separator level. Native disables editing the separator level and retains its value for custom themes. Autodetect keeps **Dim intense backgrounds** visible and enables it only for Simulated Native. The preference starts off. Simulated Native applies it on both newly detected and cached pages, and switching themes retains the preference. The controller resolves cached automatic paint at startup and checks eligible uncached top-level HTTP(S) pages once their documents finish loading. The probe samples a bounded grid against authored paint and requires a clear majority of light points. An automatic theme is transient and never enters the rule list, Trash or rule backups.

The popup indicates a global rule pause independently of the active tab's theme. Autodetect temporarily suspends all saved rules, including exclusions, and announces the change. The manual pause control is unavailable while Autodetect is active and explains this on hover and focus. Turning Autodetect off restores saved-rule behavior according to the stored manual pause setting. A theme applied by Autodetect displays its translated name beneath the site heading and an `auto` toolbar badge. The controller restores a missing badge after confirming a custom theme on reload, or when a loaded tab with matching automatic state is selected. An applied saved rule displays `on`.

The Autodetect cache lists exact HTTP(S) addresses including query strings, excluding fragments and supports filtering by address and removal by entry using the shared **Remove** button. The selectable detection lifetime is measured from the original detection and defaults to 24 hours. Month presets use 30 and 180 days and the year preset uses 365 days. An eligible cached decision can apply a custom theme to the visible viewport at document startup. Simple fragment view names and their opaque item routes use a separate cache for the current tab. The manager lists active temporary views by their normalized address and combines matching views across tabs. Removing a temporary row clears that view in each tab. It holds up to 16 light decisions for the configured cache duration, with the item suffix replaced by a shared view marker. Incognito skips the caches. An uncached page requires a completed document for authored paint sampling. History traversal can restore a completed document from the browser cache. The restored document requests the current preset, then the controller reconciles its theme and badge. The clear action requires confirmation with Cancel focused first. It deletes persistent and per-tab detections and legacy manual choices while keeping saved rules and currently applied themes. An in-flight detection started before a confirmed clear cannot repopulate the cleared cache. Settings dialogs confirm discard when their draft differs from the values shown at opening. Cache removals are immediate and outside the settings draft.

The popup and manager show **Dim intense backgrounds** below the theme choices when Simulated Native is selected. It starts off for rules without a saved choice. Rule defaults can prefill it for new rules. A saved scope keeps its choice when switching themes, and version 4 backups preserve it for rules, Trash and defaults.

The popup keeps the selected separator level visible when Native is selected and disables the chips until a custom theme is selected.

The scope identifies a hostname or a path. Subdomains, regional domains, and parent-domain scope broaden matching when the address supports them. [rules.js](../extension/rules.js) owns normalization and precedence. A more specific enabled rule can override a broader rule, and a disabled winning rule excludes the page.

When the current URL inherits an enabled rule from an ancestor path, the popup suggests the current path. Under Path, **Exclude this path** saves a disabled rule for the current host. **Include subpaths** determines whether it covers descendants. More specific saved rules still take precedence. The action checks the current URL and winning rule before writing the exclusion.

**Save settings** keeps the current enabled state. **Enable and save** and **Disable and save** change it. Theme, separator, and supported scope-switch changes on an existing scope save immediately. Editing the URL or choosing another website/path scope remains a draft until a save action. Save settings currently remains available even when there is no pending draft; do not document a dirty-state-only button as implemented. Route rule writes through `RuleManager` so editing, importing, removing, and restoring remain ordered. The popup explains browser-protected pages and disables rule controls there. Each Trash entry supports restoration and confirmed permanent deletion. A single-entry deletion passes only its confirmed Trash ID to the same serialized operation used by Empty trash. Removal, restoration, and destructive import previews follow the confirmation rules in [AGENTS.md](../AGENTS.md).

Check new and existing rules in both views, including inherited rules, exclusions, keyboard operation, and large text. See [Website theme rendering](WEBSITE-THEME-RENDERING.md) for applying a saved theme to the page.

## Theme naming and help

Present the themes in this order: Native, Simulated Native, Soft dark, High contrast. Describe Simulated Native as Chromium-inspired with additional contrast repairs, rather than an exact recreation. Native remains the default. Changing or removing either name requires a separate product and migration decision.

The close button in Rule defaults uses a centered SVG with a minimum 44px target. Backdrop dismissal discards unsaved defaults; saving updates defaults for future rules, not the current saved rule. Tooltip and dialog behavior must retain keyboard access and scale with the interface.

## Selective configuration import

Export settings writes version 4 of `native-dark-mode-rules`, including the main rule list, Trash and canonical Rule defaults. It excludes extension UI appearance, scale, language and list display preferences. The import preview has three native checkbox choices in a shared `rule-field` card. Only Rules starts selected. Trash and defaults are opt-in; defaults replace settings for future rules. Versions 1–3 expose only Rules. Unavailable sections must remain disabled after the busy state resets controls and after language changes.

Rule merge/replace chips apply only when Rules is selected. Hide its removal impact/list and disable the policy group otherwise. A full-list replacement still confirms exactly the previewed removals and rejects newly discovered removals. Trash import only adds missing entry IDs and keeps existing entries on ID conflicts; repeating it is idempotent. Importing Trash does not restore or activate its rules. Defaults replace the default settings only; selected rule import policy independently determines changes to saved rules.

Validate every supplied section, even if unchecked, before any write. The RuleManager mutation queue reads the current configuration and commits only selected keys in one storage operation. Defaults edited through their dialog use the same queue. A canceled dialog or failed validation leaves all keys unchanged. Show per-section results and refresh future-rule defaults immediately after importing them. Keep dynamic preview text translated if the interface language changes.

Brave/Chromium 157.0.8103.50 on Windows verified full export, defaults-only import, rules/Trash import without defaults, legacy section availability, cancellation, no-selection disabling, keyboard controls, and dialog wrapping at 100% and 200% UI scale in dark/light/high-contrast views. The tests used an isolated profile and local test files. Node tests cover all seven nonempty section combinations, validation/absence failures, idempotent Trash merging, serialized concurrent edits, stale replacement confirmations and failed combined storage writes.

The import preview shares the defaults dialog’s header and 44px close button. Cancel, the close button, Escape and a click outside the dialog discard the pending import and return focus to Import settings. Interior clicks keep it open. Dismissal is blocked while an import is being saved. Browser checks confirm these paths leave rules, Trash and defaults unchanged.
