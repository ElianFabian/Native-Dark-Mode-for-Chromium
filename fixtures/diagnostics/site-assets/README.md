# Original site resources for regression fixtures

These public logos and drawings belong to their respective owners. They are retained for identification and rendering-regression comparisons, not as project branding or an endorsement. The project's license does not relicense third-party artwork. Original embedded attribution/metadata is retained. See each source site for applicable terms.

[`sources.json`](sources.json) records the source URL, retrieval date, byte count, SHA-256 and extraction method for each resource. Public URL assets retain their original bytes. Inline SVG copies from the reporter's Indeed navigation/preference-button HTML retain drawing paths and paint while removing extension-generated markers. Personal labels, account data, analytics IDs, tracking query strings and live handlers are not copied.

- Gradle: horizontal SVG and elephant PNG from the reported plugin portal resource URLs.
- deeplizard: original external SVG underneath the course section's two-stop translucent veil.
- Luma's Workshop: original repeating body PNG used over the authored pale canvas, and original JPEG painted below the linked card's gradient.
- JitPack: original SVG watermark layered above an opaque dark homepage gradient.
- Indeed: original inline logo/navigation/preference SVGs from the supplied HTML, and the reported decorative SVG gradient.
- SEPE / Government of Spain: official header SVG, laptop and benefits drawings from the reported resources.
- Junta de Andalucía: original PNG brand and decoded SVG course/back glyphs from authored `background-image` inspected on the public course page.
- Training school / funding banner: original logo PNG and the reported Government of Spain / European funding PNG.
- InfoJobs: original linked wordmark SVG.
- formacion.cc: original static GIF.
- Amazon: original public 400x900 PNG sprite; the small carousel arrow uses its 11x15 crop at -105px -7px. The reconstruction retains the nested button/inner/icon/hidden-label structure and `clip-path:circle(0px)` from public CSS. A visible-child negative must not receive a whole-element filter. The sign-in specimen uses a separate original 512x256 sheet and samples the public 103x31 crop. The Haul fixture uses the original 210x210 PNG as a repeated page backdrop.
- AliExpress, Anaconda, and Claude Help Center: original compact WebP and SVG control artwork with its source delivery recorded in the shared fixture. The AliExpress wordmark and Apiiro GitHub PNG are retained separately as evidence for pending cases.
- Voicechanger and VRChat: original Whisper WebP (1920px displayed at 20px), Female WebP (64×68 displayed at 20px), and the VRC+ navigation PNG. The local VRC+ preview permits pixel proof; the public CDN fails that read in Brave.
- Apiiro: original public hero PNG and clipped sidebar SVG. The fixed-artwork fixture retains the hero stretch and gradient and the reported sidebar mark clip.
- Anaconda homepage: original public 759x953 hero SVG, loaded as an external background on the generated side layer. The fixture retains the desktop inset and stacking with a reduced text column.
- PrimeIT: original same-origin SVG sprite. The job card fixture retains the external marker and information symbols and their inherited CSS fill.
- PrimeIT intranet: original public modal and scrim PNGs. The login fixture uses both as external CSS backgrounds and keeps the scrim at its authored opacity.
- Android Developers: original light and dark header PNGs selected by the authored picture element and the public Material Icons font used by the menu pseudo-element.

The VRChat widget fixture also uses `../vrchat-icons.woff2`, the 54,100 decoded bytes embedded in the public [icon stylesheet](https://hello.vrchat.com/s/vrc-icons-inline.css). SHA-256 `cb7de43b4b176ee4ee21c2a81ad28b3cefe65efab12c52be0f11696cbacd2e36`.

Keep asset identity separate from delivery semantics. The original Indeed backdrop and Junta glyphs are embedded `data:image/svg+xml` backgrounds in the source CSS; the fixture must keep them embedded. Their decoded files are retained as provenance, not substituted as external CSS URLs. The Indeed logo remains inline in its logo-marked anchor, with original `currentColor` inheritance for navigation/preference icons. Replacing these details can create failures absent from the real page. The surrounding layout is reduced and is not a pixel-perfect website archive.

The Junta logo also requires its source block/flex container geometry. On the live public page, the anchor and image are both about 288×56px, and the shared renderer preserves a white backing on the anchor in all custom themes. An inline-only reduction produced a 17px-high anchor around the same image and incorrectly lost that backing. The fixture restores the authored white header context and full-height logo anchor; a browser assertion covers source geometry and the automatically preserved light backing without forcing a themed color in fixture CSS.

The formacion.cc GIF uses its source 200×150 display size, associated heading/label and authored `#f7f7f7` backing. The first reduction used a larger image alone in a transparent heading, so it did not reproduce the live classification. The EFP school logo similarly retains its block image, full-image anchor box and light header ancestor. Owned public/local CDP comparisons recorded these differences; unified browser checks cover the corrected source contexts and adaptation in all custom themes. Surrounding page layout remains reduced.

The local fixtures load no resources from these public hosts at runtime. Re-fetching an asset is a deliberate maintenance action; verify MIME/content, replace its pinned hash, and review the original/themed comparison. No build or network fetch is required to use the checked-in resources.
