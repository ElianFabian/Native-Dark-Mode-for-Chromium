# Further renderer performance: external research

The 18 November 2026 research covers Simulated Native and the shared custom-theme renderer, especially Amazon loading and carousel interactions. The 19 November follow-ups include measured scroll and carousel experiments. External references came from web search and may change independently of the recorded experiments.

Implementation follow-up: the [authored-paint separation experiment](PERFORMANCE-NEXT-STEPS.md#authored-paint-separation-prototype-18-november-2026) now tests one architectural prerequisite. Restricted source extraction is cheap when change notifications are complete, but the fast prototype retains a demonstrated cross-world invalidation gap. Full validation becomes expensive at stylesheet scale. This does not validate a hybrid renderer or establish an Amazon improvement.

## Revised priorities after profiling first input and settled scrolling (19 November 2026)

The most actionable opportunity is a window scroll on an already sampled document. The largest open latency question is the first wheel or click while the page is still changing. They take different code paths. The eight previous fresh Amazon profiles put median navigation-to-first-wheel movement at 879 ms with an explicit exclusion and 1,381 ms with Simulated Native. A separate warmed Amazon comparison already demonstrated a shorter worst scroll interval after batching source ink. Neither comparison establishes which part of a fresh interaction the next change can remove. [Prior trials and controls](PERFORMANCE-NEXT-STEPS.md#fresh-amazon-navigation-and-first-input)

### Where renderer work overlaps the user's wait

I intersected each recorded callback interval with the actual input window in `amazon-first-attribution-1795017400288/results.json` and took the union to avoid double counting. Windows and callback timestamps use the same document clock. These two older Chromium 157 profiles recorded callbacks longer than 35 ms. Shorter calls and browser work outside the callbacks remain unattributed. Nested columns overlap.

| Instrumented Amazon window | Total wait | In long viewport flushes | In long local inspections | In long full visible passes |
| --- | ---: | ---: | ---: | ---: |
| First wheel armed → first observed movement, trial 1 | 379 ms | 223 ms | 109 ms | 108 ms |
| Same, trial 2 | 471 ms | 343 ms | 117 ms | 166 ms |
| Click event → first observed carousel movement, trial 1 | 190 ms | 91 ms | 85 ms | 0 ms |
| Same, trial 2 | 90 ms | 44 ms | 42 ms | 0 ms |

No recorded long idle callback overlapped any of these four windows. The wheel timer starts before dispatch. The carousel timer in this table starts at the observed click event. Neither measures monitor presentation or field INP. Some renderer time includes Chromium resolving pending page styles. A counterfactual timing requires an intervention. The separate eight-profile run without renderer timers also shows longer click-event-to-motion medians with darkening enabled (about 160 versus 79 ms, four profiles per condition, only two geometry-matched pairs). This makes the post-click inspection worth investigating independently of the loading and idle averages. [Interaction latency phases](https://web.dev/articles/optimize-inp)

### 1. Eliminate proven-empty window-scroll scans

`collectVisibleSurfaces` calls `querySelectorAll('*')` on each participating tree before checking whether individual elements have already been sampled. The 664-element local image-label catalogue was allowed to settle and then received a physical 1,840 px wheel trip in both directions. On both themed repeats, 354 viewport collections consumed 165 and 181 ms respectively. Neither route called `inspect` at all. A separate counting run recorded 235,056 node visits in each repeat (354 × 664) with zero unsampled eligible elements. These are aggregate costs over roughly three seconds of scrolling. The largest observed themed frame intervals were already 9.2 and 8.6 ms in the timing run. The direct opportunity here is CPU cost. A visible reduction in stutter requires a more demanding document. Reports under `research-artifacts/diagnostics/` are `current-carousel-profile-1795111937911` and `current-carousel-profile-1795112005338`. Each used an excluded control and two themed repeats. Sampled paint and geometry matched within the themed repeats, the route and carousel reversal were observed, runtime identities matched, and cleanup completed on Windows / Chromium 158.0.8127.42.

**Candidate design.** During an ordinary exhaustive membership walk, establish whether any eligible element in each participating tree remains unsampled, including offscreen elements. A pure scroll request can reuse a proven-empty result while that proof is valid. An empty visible target set or a drained queue alone proves too little. Invalidate on insertions, moves, root registration/removal, any path that deletes or resets sampled membership, and any uncertain observation boundary. Preserve synchronous full refreshes, dirty subtree work, pending lookahead invalidation, and their existing order even when a scroll is coalesced. Test newly inserted nodes in the same frame, a known offscreen unsampled node scrolled directly into view, nested scrollers, shadow hosts and roots, resource completion, resize, focus and preset changes. Unknown membership uses the current collector. Account for bookkeeping during startup and DOM churn. A cached static node list alone can miss newly inserted elements. [DOM Standard](https://dom.spec.whatwg.org/#dom-parentnode-queryselectorall)

**Fixed-page intervention.** On this settled route only, a research copy bypassed the ordinary unpainted-window collection while physical scrolling was armed. Dirty/scroller-root requests and full refreshes kept the original path. The bypass was turned off before the carousel clicks. This relies on the fixed fixture and contains no general membership invalidation mechanism. The ten trials in `settled-scroll-ceiling-1795112074701` include two baseline repeats followed by four alternated pairs. The function timers and per-node counters were removed for this comparison.

| Completed scroll route | Current renderer | Fixed-page bypass |
| --- | ---: | ---: |
| Median browser task time | 257.9 ms | 132.7 ms |
| Median gesture round trip | 3,040 ms | 3,042 ms |
| Largest frame interval, four trials | 8.8, 8.7, 8.6, 8.8 ms | 8.9, 8.6, 18.3, 17.5 ms |
| Median browser style recalculation | 0 ms | 0 ms |

The 353–354 bypasses saved 121–133 ms in each adjacent pair. The two initial baseline trials differed by 12.4 ms. Median browser task time fell 48.6%. Two bypass runs had a longer worst frame, so the experiment supports a CPU saving only. Motion reached the required distance and returned to the origin. Sampled card paint and geometry matched across all themed trials, renderer identities matched, source seals held and cleanup completed. The fixture does not establish arbitrary-page coverage or intermediate-frame equality. No production change was made.

### Verified empty collection in Simulated Native

The implementation reuses an empty collection only after an ordinary frame has enumerated the document and its participating shadow roots and found no eligible unsampled element, including offscreen elements. Every relevant element insertion, sampled membership deletion or reset, and shadow-root registration change invalidates the result. A request combined with dirty work, a nested scroller, preloading or a full resample follows the existing collection path. A state microtask also follows the existing path because pending DOM mutations may still await observer delivery.

`verified-empty-scroll-1795112795469/results.json` measures the actual verification and invalidation logic. Ten sequential isolated Brave trials on Windows / Chromium 158.0.8127.42 used one diagnostic renderer with the optimization enabled or disabled. Two initial baseline repeats preceded four balanced pairs. In each candidate route the first collection verified membership and the next 353 could be skipped.

| Settled local scroll | Baseline | Verified collection |
| --- | ---: | ---: |
| Median browser task time | 270.6 ms | 141.9 ms |
| Median physical gesture round trip | 3,037 ms | 3,040 ms |
| Largest frame interval across measured pairs | 8.7 ms | 8.7 ms |

Each adjacent pair saved 115–137 ms of browser task time. The baseline repeats differed by 18.2 ms. Sampled paint and geometry matched throughout, the gesture reached its required distance and returned, the carousel clicked in both directions, runtime identity matched and browser/profile cleanup completed. The task-time saving is 47.6% on this fixture. The route and frame timings were similar. Amazon startup, settled scrolling and carousel latency remain unmeasured for this implementation.

The browser verification stage `Settled scroll collection` checks that a settled document can enter the fast path. It then inserts cards after a scroll callback is queued and compares their first sampled paint with themed controls in the document, a closed shadow root and a nested scroller. It also verifies that an offscreen insertion invalidates the result, checks first sampled paint after bringing that card into view, removes a closed shadow root and checks cleanup on deactivation and reactivation. These are frame-boundary computed observations with geometry checks.

### 2. Reduce synchronous source reads on actual carousel state changes

On the same local fixture a physical next click that changes an ancestor class causes 40 inspections, and the return click causes 34. Across the four actions, inclusive local inspection through queue drain is 17–27 ms, signature calls are zero, and original transition-color reads take 4–10 ms rounded. These totals include work after the first movement. This small image-label carousel exercises different content from the Amazon profiles. It cannot identify which helper caused the live 42–85 ms overlaps.

Trace one large fixed carousel click with the actual class mutation and physical motion. Distinguish marker removal, source-scheme exposure, the first style/layout flush, per-element transition destinations, image sampling, and restoration. One concrete experiment if repeated transition reads dominate is to pass the destination already computed by `inspect` to `chromiumColors` for that same element, only when both reads observe the same sampling state. The existing batch map caches animations, while each call to `originalTransitionColors` can still read their keyframes. Measure repeated calls on the *same* element/transition before implementing this. Preserve native-control and shadow paths and compare paused and progressing transitions. If a single browser flush accounts for most of the time, prioritize reducing the number of source-exposure transactions within that click. Group membership already affects inherited ink in a retained regression, so a speedup from simply changing which nodes are sampled together has an unresolved correctness cost. [Chrome forced reflow guidance](https://developer.chrome.com/docs/performance/insights/forced-reflow)

#### Carousel click-to-motion trace results

`research-artifacts/carousel-click-trace.mjs` instruments an isolated renderer copy. It hit-tests the storefront's next and previous controls and activates them with mouse input. The analysis starts at the captured click and ends at the first animation-frame sample that observes 2 px of directional movement. Each action must subsequently travel at least 100 px. Click and motion trace markers must agree with the page clock, and style and layout intervals are clipped to that time window and renderer thread. The trace retains aggregate facts and timing intervals. Timing scopes overlap, and the sampling callback can itself force styles or layout. These instrumented values describe the observed browser sessions.

| Completed run | Darkening disabled, four clicks | Simulated Native, four clicks | Themed local inspection | Browser style and layout in themed window |
| --- | ---: | ---: | ---: | ---: |
| Amazon first trace, 12 cards | — | 49.8–65.1 ms | 31.2–42.8 ms | 10.6–15.2 ms |
| Amazon same-document comparison 1, 12 cards | 12.2–20.3 ms | 56.9–70.1 ms | 37.9–47.0 ms | 10.4–14.8 ms |
| Amazon same-document comparison 2, 12 cards | 17.8–63.8 ms | 77.6–140.1 ms | 51.5–92.2 ms | 14.5–29.6 ms |
| Fixed 39-card local carousel, phase trace | 10.4–17.9 ms | 96.9–171.9 ms | 80.5–146.0 ms | 7.9–29.3 ms |

Both storefront comparisons held the same document and carousel across conditions, used two next/previous cycles per condition, and always ran disabled first. Each live pair of directions started at the same observed offsets, 0 and −487 px, and passed the motion gate. The three documents had different node counts. One disabled action also spent 32.5 ms in style and layout. The comparisons support a substantial extension-related cost in these sessions. The order, small samples and unsealed live DOM prevent a precise or general Amazon latency estimate. These settled clicks differ from the earlier first interaction during loading.

- **Classification occupied most of local inspection.** The 12 themed Amazon clicks spent 27.8–82.4 ms in the classification loop. Chromium style/layout events accounted for 3.8–11.4 ms within that loop. Scheme setup took 2.6–8.7 ms, marker exposure and restoration each took less than 1 ms, and role application took 0.2–0.6 ms. The remainder of the classification interval includes JS, CSSOM/property and DOM reads, allocation, and instrumentation. The summed time in individual helpers overlaps these intervals.
- **No single small helper explained the stall.** The detailed live traces put the main `chromiumColors` function at 22–56 ms inclusive, list-item generated-frame checks at 3–8 ms, backdrop resolution calls at 1–5 ms inclusive, and image-label checks at 1–3 ms. The checks measure a small number of helpers, leaving some work unattributed. On the deliberately image-heavy fixed workload, image-label checks alone took 31–46 ms. That workload is a useful contrast for avoiding a general conclusion from a synthetic bottleneck.
- **Two proposed shortcuts have little measured headroom.** There were 2–4 transition keyframe reads per live click, totaling at most 0.1 ms at the timer's resolution, with zero repeated keyframe reads within one element inspection. The visit-count follow-up reported 254–272 distinct elements per click and 0, 0, 0, and 16 repeat visits across the four actions. The 16 repeats all came from one idle batch after the viewport pass. The fixed local workload also classified 466–523 distinct elements per click with 7–16 repeats. The evidence favors reducing the cost of the ordinary per-element path. It supplies little support for a transition cache or for merging hover, idle and viewport batches to improve first motion.

This trace motivated timing the authored-paint snapshot and the remaining classification sections separately. The follow-up below also measures how many classified elements ended up with identical output.

Reports live in `research-artifacts/diagnostics/`. The initial live trace is `carousel-click-trace-live-1795113634114`. The completed comparisons are `carousel-click-trace-live-detail-1795113707694` and `carousel-click-trace-live-detail-1795113807249`. The fixed fixture reports are `carousel-click-trace-local-1795113621318` and `carousel-click-trace-local-detail-1795113795332`. All completed reports matched renderer identity, retained identical starting and ending source seals, and cleaned up their isolated Brave profiles (Windows, Chromium 158.0.8127.42). Incomplete attempts remain in the same directory. The first local harness queried preset identity before activation settled. Two live attempts had a storefront but yielded no supported target within the probe's conditions.

#### Inline transition edits and first motion

On 19 November, an isolated copy of renderer `8f57e3f` ran on two anonymous Amazon.es storefronts with 12-card carousels. Across eight physical clicks, 1,539 of 1,882 classified updates (82%) retained the same output rule or continued to have no rule. The other 343 assigned, changed or removed a rule. The instrumented classification loop took 28–67 ms per click. Copying authored paint into the per-element snapshot took 3.4–7.5 ms. Ink and surface classification took 4.1–9.3 ms, generated-frame and glyph checks took 2.8–8.6 ms, and the final border and repair section took 2.9–9.9 ms. These are ranges across clicks. A CSSOM read can include browser style work within any section.

The viewport collector attributed all 190–271 selected elements per click to roots dirtied by inline style changes. In the second run one track edit per click accounted for 253–271 selections. The observer's old and delivered values differed in `transform` and the five `transition` longhands. The later policy comparisons recorded a change from no inline transition property to `all` on the live actions. The current movement filter already handles a transform by itself. Broadening that filter to transition changes would affect a different set of author behaviors.

To measure the scheduling opportunity, both policies parsed the same bounded inline edits in the same instrumented extension copy. For eligible transform/transition edits, the experimental policy left the ordinary idle scan active and omitted the immediate dirty-root request. Each block used a physical Next and Previous on the same document, with the theme reset and queues drained between themed blocks. One session used current/deferred/deferred/current and the next reversed that order. Source ran first in each session. Each cell below is the median of four clicks, measured to first observed 2 px movement. All clicks subsequently traveled at least 100 px.

| Public Amazon.es session | Darkening disabled | Current Simulated Native, Off | Experimental deferral | Current / deferred inspections before motion |
| --- | ---: | ---: | ---: | ---: |
| Current policy first | 36.9 ms | 88.4 ms | 31.5 ms | 254–288 / 1 |
| Deferred policy first | 16.9 ms | 60.2 ms | 26.5 ms | 254–272 / 1–17 |

The disabled timings in the first session ranged from 18.8 to 262.9 ms. The reversed session held the same 363 carousel descendants and 1,425 px viewport at every block boundary. The metric covers settled interactions on those two documents. It excludes navigation, total work after motion, display presentation and personalized pages.

**Preservation failed.** The checked-in synthetic track has an author selector that matches the inline transform and changes the background of one swatch. Its neighbor has the same initial paint and no dependency. Darkening disabled and the current renderer each matched the expected first-motion paint on four of four clicks. Deferral missed on four of four. Forward motion left the old dark gray in place. Reverse motion exposed the authored light gray before the dark mode repair caught up. Both swatches matched the reference after idle in all four trials. A settled screenshot would miss this regression. The measured CSS dependency uses only a transform transition, a narrower case than the storefront's `all`. [Fixture](../fixtures/diagnostics/inline-motion-dependency.html)

A separate same-document paint audit sampled six computed properties on 96 fixed element references, evenly spaced through the live carousel. For each direction and property, the comparison required the original element to intersect the carousel viewport at first motion in every themed trial, equal starting values across policies, and repeatable first-motion values within each policy. The same 363 descendants were present by count at all block boundaries. Next had 10 different foreground colors among 76 eligible elements. Previous had 14 among 75. All of those differences converged after the interaction and queue drain. Text fill and top border color had the same counts. The sampled backgrounds, opacity and visibility had zero repeatable differences. Computed border or foreground color can exist without a painted border or visible text. The sample excludes generated layers and supplies no pixel or legibility verdict. The extra reads ran in a separate session from the timing table. Its report ends in `1795115070220`.

**Decision.** Keep the current synchronous behavior. Across 1,882 updates, 1,010 returned the same single foreground declaration with no transition or generated rules. This identifies a group worth profiling. It does not establish eligibility on the next frame. Test whether a cheap check can verify the current authored ink, inherited backing and repair eligibility within the existing source-exposure transaction for those elements. Fall back to full classification when any required input is unknown or changed. Include the live first-motion ink comparison, the inline-selector swatch, generated frames, transitions and the existing batch-inheritance case as preservation controls. Compare total click latency including the check. An expensive signature can erase the saving.

Reproduce with the following commands from the repository root. The first exercises the local color control. The live runs use isolated profiles, public controls and aggregate facts. The browser runner supports `CHROMIUM_PATH`. Raw CDP trace streams are processed in memory. Results and instrumented extension copies stay under the ignored `research-artifacts/diagnostics/` directory.

```sh
node --experimental-websocket tools/research/carousel-click-trace.mjs --probe-motion
node --experimental-websocket tools/research/carousel-click-trace.mjs --live --phases --compare-source
node --experimental-websocket tools/research/carousel-click-trace.mjs --live --probe-motion --compare-source
node --experimental-websocket tools/research/carousel-click-trace.mjs --live --probe-motion --compare-source --defer-first
node --experimental-websocket tools/research/carousel-click-trace.mjs --live --probe-motion --compare-source --audit-paint
```

Phase reports end in `1795114348555` and `1795114423345`. Live scheduling comparisons end in `1795114567851` and `1795114686445`. The checked-in color control ends in `1795114716113`. Each run matched the instrumented renderer identity, preserved its code/fixture seals, and completed isolated profile cleanup on Windows with Brave (Chromium 158.0.8127.42).

The final diagnostic repeated the local color control with policy order reversed (`1795115474052`). All four deferred clicks again missed first-motion paint. Across both orders the authored page and current renderer matched their references on eight of eight clicks each. The independent swatch and settled colors passed for every policy.

#### Testing reuse of a single foreground declaration

On a fresh isolated Brave visit to Amazon.es, the four physical clicks spent 24.6–32.2 ms inspecting elements whose previous output was a single color declaration. The enclosing classification loop took 43.4–57.2 ms. These instrumented intervals overlap. They include reading current inputs and updating source snapshots, work a safe implementation would still need. A diagnostic compared old and current authored color, text fill and projected solid backing against the result of full classification. Of 671 previous-color-only inspections, 623 met the comparison and all 623 retained their paint. The probe read the backing already computed by full classification. Its timing does not establish the cost of obtaining that backing independently or a realizable speedup.

The unmodified local image-label carousel also returned correct predictions on all 355 admitted inspections. A synthetic state that adds a broad white shadow to track descendants and a generated frame on card groups broke the prediction on 81 and 83 inspections on the two forward clicks. Comparing the complete stored own-paint snapshot rejected all 164 incorrect predictions, but supplied zero correct admissions during those forward clicks. The snapshot omits some contextual and generated-layer inputs, so this single control cannot validate general reuse. Keep full classification. The next experiment should price the required guards separately and exercise generated-only paint changes with the element's own snapshot held constant.

Run `node --experimental-websocket tools/research/carousel-click-trace.mjs --phases --challenge-color` for the adversarial workload. The live, local control and final challenge reports end in `1795115618096`, `1795115640073` and `1795115705166` respectively. These are retrospective rule predictions with production paint still applied on every click.

#### Generated border changes with stable element paint

A local carousel variant puts three list items on each card group. The forward click adds a border to the first item's existing `::before`, changes the second item's transparent border to opaque gray at the same width, and leaves the third item's paint alone. The renderer's stored element paint, authored foreground and projected backing agreed with their prior values on **108 inspections that nevertheless required a different rule**. Checking the content and top border width of both pseudos rejected 54 of those predictions. Including their top border colors rejected the other 54. The forward trials also admitted 220 correct predictions with the expanded check. The final local rerun enforced these outcomes with assertions.

On four physical clicks in one anonymous Amazon.es carousel session, the two computed pseudo-style reads and the six property reads took **3.0–5.2 ms per click** across 158–180 previously color-only inspections. The combined check, including equal stored element paint and projected backing, admitted 613 correct predictions and zero incorrect predictions in the observed windows. The pseudo timing includes storing the result for comparison. It excludes snapshot comparison and independent backing resolution. Full classification still ran on every element, so the measurement provides the cost of this part of the check. A complete shortcut would also need evidence for other inputs, including generated images, side borders, element geometry and ancestor-dependent paint. Directly reusing a previous paint rule remains experimental.

Reproduce the local control with `node --experimental-websocket tools/research/carousel-click-trace.mjs --phases --generated-frame`. Measure the same reads on the public carousel with `--phases --live --compare-source --measure-frame-check`. The detailed local, assertion rerun and live reports end in `1795115914043`, `1795115971085` and `1795115927511`.

#### Backing and signature costs before rule reuse

On four physical clicks with 0.13.1 in isolated Brave, an own-paint snapshot comparison took 0.4–0.6 ms per click. Resolving the backing ahead of classification took 0.4–0.8 ms for the 143–167 candidates per click that passed the snapshot check. The backing check used a separate cache with the production sampling batch's lifetime. It agreed with every sampled production backing. Together with the generated-border reads, the measured checks took 3.7–6.6 ms per click. The combined check correctly predicted 620 unchanged rules. On the local generated-frame workload it admitted 464 correct predictions and rejected the 108 known changes. Reports end in `1795196848981` and `1795196842692`.

A separate storefront session timed the existing wider sampling signature for the same type of candidate. It includes element geometry, authored state, image information, backing, and more generated-layer properties. That read cost 11.2–13.1 ms per click over four clicks, and correctly predicted 688 unchanged rules with zero observed false matches. The two sessions served different documents, and their timings describe the checks rather than the speedup from using them. Both probes kept full classification and produced diagnostic comparisons. The broader-signature report ends in `1795196971946`.

Use `node --experimental-websocket tools/research/carousel-click-trace.mjs --phases --live --compare-source --measure-backing-check` to repeat the narrower probe. Replace `--measure-backing-check` with `--measure-paint-signature` for the wider signature. For the local control use `--phases --generated-frame --measure-backing-check`.

The next performance checks, in priority order:

1. **First scroll after navigation.** Repeat the cold first-wheel measurement on matched page content. Attribute long tasks to full viewport refreshes, dirty subtree inspections and browser style/layout. Then test which stylesheet edits actually require a full resample. Keep a first-frame reveal and an unchanged control.
2. **Repeated reads within a carousel sample.** Measure repeated pseudo-style and backdrop reads before persistent paint reuse. A per-sample cache has a smaller invalidation surface. Verify it across author transitions, generated images, side-only borders, inherited paint, and shadow trees. Score it on paired click-to-first-motion timing with first-frame paint and geometry as controls.
3. **Scroll while the page is still changing.** Add a fixed workload with image decoding, inserted cards, and a nested scroller. Compare browser task time and the slowest frame intervals. The settled-scroll benchmark establishes a CPU saving and provides a baseline for this more demanding case.

#### Actual foreground reuse during carousel motion

A research copy tested reuse on childless document-tree spans, divs, paragraphs and list items during local Simulated Native sampling. It still captured current authored paint, checked the existing single-color output, excluded transitions and known image contexts, compared the own-paint snapshot and complete sampling signature, and checked disabled ancestry. On a hit it returned the previously classified paint. During a separate validation run it executed full classification on every hit and compared declarations, transitions and generated output. The current-policy blocks did not build experimental records. The candidate built records during activation and ordinary local sampling as well as clicks. The click metric covers only work between the click event and first observed movement of at least 2 px.

| Anonymous Amazon.es session | Darkening disabled | Current renderer | Foreground reuse |
| --- | ---: | ---: | ---: |
| Current policy first, 447 carousel descendants | 16.0 ms | 81.6 ms | 77.1 ms |
| Reuse policy first, 363 carousel descendants | 16.9 ms | 57.8 ms | 57.7 ms |

Each cell is the median of four physical clicks, two Next and two Previous. The same carousel remained connected with a constant descendant count at each block boundary within each session. The first attempted visit returned a 39-node document without the storefront and supplied no comparison. Actual reuse occurred for 63–65 elements per click in the first timing run and 63–64 in the second. A separate validation visit agreed with full classification on all 254 admitted inspections. Checking those admitted elements took 4.4–6.1 ms per click, before accounting for rejected checks and building records. Another session compared six first-motion computed properties on repeatable visible samples. The 78 eligible foreground comparisons on Next and 75 on Previous agreed, as did the other eligible property comparisons. These are sampled facts on anonymous documents, with no live pixel or page-load claim.

The [local ancestor-state fixture](../fixtures/diagnostics/inline-motion-dependency.html?foreground=ancestor) exposed a false match that the full element signature and solid backing both missed. The card toggles a wrapper's `aria-disabled` while a label keeps its authored translucent gray. Without checking ancestry, there was one incorrect prediction on each of four clicks. Actual reuse kept opaque `rgb(203, 203, 203)` on the disabled label where full classification produced `rgba(199, 199, 199, 0.55)`. Including ancestry passed the prediction check and matched first-motion and settled paint for the labels, generated side border, changing swatch, independent controls and sampled dimensions. A passing foreground check on this fixture does not establish equivalence for arbitrary page ancestors or renderer side effects.

**Decision.** Keep full classification in the extension. The first live timing difference was 4.5 ms and the reversed comparison was effectively flat. Click timing also excludes the startup and background cost of building reuse records. For a larger latency opportunity, return to the first wheel during loading and isolate the cost of full visible refreshes on matched content.

Reproduce with `node --experimental-websocket tools/research/carousel-click-trace.mjs --reuse-foreground --ancestor-state`. Add `--verify-predictions` to compare each hit to full classification. Adding `--omit-ancestor-check` to the ancestor-state test deliberately fails the preservation check. For the anonymous timing use `--reuse-foreground --live --compare-source`, repeat with `--reuse-first`, and use `--audit-paint` or `--verify-predictions` in separate sessions. Timing reports end in `1795264537576` and `1795264574689`, the live audit in `1795264652871`, and live prediction validation in `1795264689415`. Local evidence includes `1795264482014` (false predictions), `1795264512339` (corrected check), `1795264727499` (final fixture) and `1795264761258` (deliberate paint failure). Runs used Windows and isolated Brave, Chromium 158.0.8127.42.

#### Repeated computed-style lookups within one carousel inspection

On four physical carousel clicks in a public Amazon.es session, each themed click performed 254–288 repeated own-element style lookups and 22–28 repeated own pseudo-element lookups within an inspection. Together the calls to obtain the style objects took 0.1–0.5 ms per click. The timers exclude subsequent CSS property reads. Classification took 37.6–73.8 ms in the same windows. A cache of style objects has little measured time to recover, so these reads retain their current behavior. Repeat with `node --experimental-websocket tools/research/carousel-click-trace.mjs --live --compare-source --measure-style-reads`. The report ends in `1795256081679`.

#### Scrolling while a catalogue inserts cards and decodes images

The synthetic route uses the fixed 300-card catalogue. Each physical 800 px gesture crosses four insertion thresholds and decodes 32 new local images. The window gesture starts after visible theme paint is ready while background sampling can still run. The nested scroller follows within the same page. Both gestures record frame intervals, task time, newly inserted notice paint at the first sample, and a fixed independent control.

In the initial four-per-policy comparison, median browser task time for the window gesture was about 68 ms with darkening disabled and 624 ms with Simulated Native. Nested-scroll medians were about 61 and 144 ms. Frame p95 was about 8.5 ms across configurations. The separate attribution run measured 98–137 ms in viewport collection and 337–342 ms in idle sampling during the window gesture. The latter includes time inside local inspection, so the nested phase totals overlap. The baseline and attribution reports end in `1795256222598` and `1795256274179`.

Clean Simulated Native window-scroll frames now retain the unsampled elements in each observed tree. They still evaluate current geometry, including offscreen and hidden elements. Insertions, forgotten samples, shadow observation changes and renderer resets discard the list. Newly encountered shadow trees are fully collected until the renderer observes them. A proven empty collection discards the list and keeps the existing empty-collection shortcut.

| Four adjacent pairs per run | Window task time, current → retained | Task time through queue drain, current → retained |
| --- | ---: | ---: |
| Prototype, current first | 588 → 540 ms | 741 → 694 ms |
| Prototype, retained first | 610 → 546 ms | 768 → 691 ms |
| Integrated collector, retained first | 628 → 593 ms | 782 → 735 ms |

The integrated comparison saved work in three of four adjacent pairs. Window frame p95 stayed at 8.5 ms, nested timings varied, and all first-frame notice and settled control samples matched. Each run includes two extra current-collector trials to observe baseline variation. This is a CPU saving on a local loading workload. Scroll smoothness and live-page gains remain open. The comparison reports end in `1795256431972`, `1795256492372` and `1795256645957`. Re-run the integrated comparison with `node --experimental-websocket tools/research/scroll-during-load.mjs --compare-collector --reverse`.

On the final renderer, two additional window gestures counted 1,392 initial idle inspections each, alongside 191–239 inspections of already sampled elements. That means roughly 85–88% of idle inspections began with an unsampled element. Prioritize reducing the cost of initial classification on this workload. The counts describe sampled membership at classifier entry. A mutation can forget membership and require fresh classification. The report ends in `1795257374929`. Reproduce with `--attribute --count-inspections`.

#### Avoiding artwork snapshots on unpainted layers

During two window gestures on the loading catalogue, image-artwork input collection took 24.6–25.7 ms and the general authored paint snapshot took 29.3–34.2 ms. Classifying paint took 194–211 ms inclusive, including calls into other helpers. The profile report ends in `1795257461835`.

An empty element can have an image on its own layer or on either generated layer. The renderer now checks all three background images first. When all are `none`, it clears any older artwork snapshot and skips the remaining artwork property reads. Image-bearing layers still record the complete snapshot, including the host and both generated layers. The property names are shared across inspections.

In the reverse-order prototype run with phase timers, the artwork helper went from a median of 23.6 to 6.6 ms per window gesture. The initial run without phase timers measured a median of 686 → 669 ms in total browser task time through queue drain. The integrated comparison, with shared property names in both policies, measured 692 → 685 ms. Paired timings varied in both directions. Frame p95 stayed about 8.5 ms, and the sampled first-frame and settled paint controls matched. The cut in artwork property reads is deterministic on elements with three image-free layers. A live-page responsiveness gain remains unmeasured.

The prototype reports end in `1795257518234` and `1795257560649`. The integrated report ends in `1795257639395`. Repeat the latter with `node --experimental-websocket tools/research/scroll-during-load.mjs --compare-artwork --reverse`.

Reusing an already resolved element backdrop and skipping transition property bookkeeping on zero-time, unguarded elements reduced backdrop helper calls from around 20,000 to 7,600 and removed roughly 1,000 transition helper calls per window gesture. Median task time through queue drain increased from 669 to 706 ms without phase timers and from 723 to 731 ms in the reverse-order profile. The experiment preserved the sampled paint controls and frame p95 stayed around 8.5 ms. The candidate remains experimental. Reports end in `1795257990317` and `1795258019465`. Repeat with `--compare-bookkeeping`.

Precomputing border property names and avoiding an array allocation when the snapshot only checks border presence reduced median snapshot time by about 2 ms in the attribution run. Timer-free medians through queue drain went from 696 to 647 ms in one comparison and from 648 to 672 ms with the order reversed. Sampled paint and frame p95 matched. The sign change leaves the overall gain unconfirmed, and the renderer keeps its original snapshot builder. Reports end in `1795258089028`, `1795258129256`, and `1795258175152`. Repeat the timer-free comparison with `--compare-snapshot`.

This is the stopping point for incremental tuning on these workloads. The collector and image changes removed measurable work. The latest classifier candidates either removed a small portion of the work or traded gains for losses across repeats. The remaining classification cost spans authored CSS, generated layers, ancestry and layout. A larger change needs a new hypothesis about which work can be eliminated and a matched first-frame paint control.

#### Is it worth recording a signature on the first idle document scan?

The production renderer records a signature after classifying each eligible element of a document scan. A later scan can compare it and skip classification. A research copy deferred that first record until the next eligible scan. It kept the backdrop lookup in the first scan, preserved invalidation and classified every element lacking a complete signature. Full visible passes used their normal separate signature store.

Two runs on Windows in isolated Brave (Chromium 158.0.8127.42) used the same 300-card loading route. After the window and nested gestures and the first queue drain, the harness inserted two successive stylesheets that changed alternating tiles. Each edit was measured through its own queue drain. Each run included two initial baseline repeats and four adjacent scored pairs, with the order reversed in the second run.

| Median browser task time in ms, current → deferred | Run 1 | Run 2 |
| --- | ---: | ---: |
| Theme activation through both gestures and queue drain | 996 → 864 | 673 → 640 |
| First stylesheet edit through drain | 221 → 408 | 183 → 319 |
| Second stylesheet edit through drain | 194 → 207 | 162 → 179 |
| Sum of the three windows per trial | 1,402 → 1,451 | 1,019 → 1,142 |

The first edit cost more in all eight pairs. Across the three windows, the candidate cost more in seven pairs. The window-scroll frame p95 improvement in the first run did not repeat. The first sampled notice paint, settled notice and independent control agreed across policies. After each edit, the sampled changed and unchanged tiles agreed in settled paint and geometry. The edit checks did not capture first-frame pixels. These runs measure task time on a fixed fixture, with theme activation after the document was built. They do not measure live navigation latency.

Keep eager recording in production. For the next investigation, prioritize synchronous work that overlaps physical input. On carousel clicks, compare the elements that require a new rule by first motion with those that keep their paint. Measure the cost and false matches of any proposed eligibility check before using it to bypass classification. Include the generated-border and inherited-ink controls. On startup, use matched content and the same first-wheel trigger before attributing a latency gain to shorter full passes.

Run `node --experimental-websocket tools/research/scroll-during-load.mjs --compare-admission` and repeat with `--reverse`. The reports end in `1795263899556` and `1795263943242`. Both recorded matching source seals and complete cleanup.

### 3. Determine which stylesheet edits really require a global resample

#### First-wheel attribution and skipped image signatures

Two fresh anonymous Amazon.es loads on 21 November recorded 12 and 16 full visible passes, taking 669 and 762 ms respectively over the observation window. The stylesheet audit found one equal serialization across separate mutation batches in each load. The other 43 equal observations were repeats within a batch. Each load also recorded an actual rule replacement across batches. This provides little support for adding a CSSOM comparison to discard repeat stylesheet refreshes.

A separate physical-wheel run completed two Simulated Native trials and one excluded trial. Another excluded visit returned a 39-node page with no storefront navigation and was omitted from timing. From arming the first wheel to observed movement, the themed trials took 507 and 209 ms. Full visible passes occupied 141 and 54 ms of those windows, including explicit stylesheet loads or insertions and root attribute edits. The excluded trial took 296 ms, with substantially different content at the time of input. These samples attribute work within the themed windows. They do not support a paired claim about the extension's input delay.

The full visible pass always re-inspects images so resource-backed classification can respond to its context. It now omits their unused signature while populating the same batch backdrop cache entry. The local comparison used a 300-card catalogue with 300 decoded multicolor images, two initial baseline repeats, and four adjacent baseline/candidate pairs. Each 12-edit stream retained its refresh and inspection counts. It skipped 576 signature builds per stream. Median browser task time for broad edits fell from **1,566 to 1,471 ms**, with all four pairs saving work. Median JavaScript time fell from **832 to 767 ms**. The narrow stream had mixed results, with task medians of 984 and 974 ms. The change stays limited to full viewport image signatures.

First-frame and settled sampled paint matched in every trial. Small settled screenshot differences of 45–50 pixels appeared against the first baseline in both baseline repeats and the candidate. In a three-trial follow-up (`image-signature-images-1795249812465`), the second baseline and candidate produced byte-identical PNGs for the affected state. Each differed from the first baseline by the same 50 pixels at a maximum channel delta of one. The no-image control skipped zero signatures. The benchmark measures a CPU reduction on a fixed image-heavy workload. The production effect on live first-wheel latency remains unmeasured.

Evidence under `research-artifacts/diagnostics/` includes `amazon-first-sheet-inventory-1795249092713`, `amazon-first-wheel-attribution-1795249279917`, `image-signature-images-1795249335097`, and the no-image control `image-signature-1795249164808`. Runs used Windows and isolated Brave (Chromium 158.0.8127.42). This focuses the next startup comparison on shorter full passes and the rendering cost of genuine authored changes.

#### First-wheel dispatch and frame presentation

The earlier Amazon figures timed the page's first observation of movement. Chromium can scroll on its compositor thread while the renderer main thread is busy. Also, DevTools queues a synthetic scroll gesture before any wheel packet is dispatched. A refresh inside the interval from arming input to a JavaScript scroll callback therefore gives an opportunity for investigation, without establishing how long the user waited for pixels. [RenderingNG architecture](https://developer.chrome.com/docs/chromium/renderingng-architecture) · [Chromium input handler](https://github.com/chromium/chromium/blob/main/content/browser/devtools/protocol/input_handler.cc)

The new probe locates the first synthetic platform wheel dispatch and the earliest presented scroll update. It requires a completed frame-presentation substage on the same process and asynchronous track within the update's EventLatency interval. It records the JavaScript callback independently. This follows Perfetto's use of a submitted-to-presentation stage to identify presented updates. The probe requires the swap-end-to-presentation stage available in this build. These are headless Brave compositor timestamps and describe the injected gesture path. [Perfetto scroll-event SQL](https://github.com/google/perfetto/blob/main/src/trace_processor/perfetto_sql/stdlib/chrome/event_latency.sql)

**Matched loading experiment.** The local server holds the HTML response open after the same 300 cards are constructed. In the edit condition a real stylesheet reveals a fixed notice and recolors the tiles just before the first 420 px gesture. The other condition retains the original stylesheet. An explicit exclusion supplies the source comparison. Each cell below is the median of four fresh tabs in a mixed-order run on Windows, Brave Chromium 158.0.8127.42. The first sampled notice, independent control, entering tile and geometry agreed with their settled references in the final normal-scheduling run.

| Fixed catalogue | Arm to first presented update | First platform wheel dispatch to first presented update |
| --- | ---: | ---: |
| Excluded, no edit | 51.6 ms | 10.0 ms |
| Simulated Native Off, no edit | 58.8 ms | 8.6 ms |
| Excluded, stylesheet edit | 52.9 ms | 10.0 ms |
| Simulated Native Off, stylesheet edit | 69.7 ms | 10.7 ms |

In a reverse-order comparison before the workload was extracted into the opt-in fixture, the edited cases measured 56.5 / 72.9 ms from arm and 12.0 / 16.5 ms from dispatch (excluded / themed). Much of the measured wait preceded dispatch. A fresh anonymous Amazon comparison gave 39.9 and 74.8 ms from dispatch to presentation in the two themed visits, and 137.4 and 12.4 ms in the two excluded visits. A separate comparison returned 20.8 and 24.8 ms themed, and 20.7 and 174.9 ms excluded. Documents and readiness differed. In one themed visit the page's scroll callback came 82 ms after the first presented update. In an excluded visit it ran 92 ms before presentation. These samples do not establish a storefront slowdown percentage or a physical-wheel latency estimate.

**What the refresh spends time on.** In four separate anonymous themed profiles, eight complete full visible refreshes began after arming and finished before first presentation. Their combined 229.3 ms included 3,090 style signature evaluations taking 112.8 ms, visible-target collection taking 37.6 ms, 129 classifications taking 32.0 ms, and output application taking 0.5 ms. The remainder includes other work in the refresh, browser style resolution and measurement overhead. These are synchronous wall times, including browser work triggered by property reads. The sums span four navigations and supply no per-click savings estimate.

A finer profile on four additional visits found six qualifying passes (204.8 ms) with 96.9 ms in 2,350 signature evaluations. Reading the element's own computed CSS took 34.5 ms, generated layers 22.1 ms, backdrop resolution 17.1 ms, setup including geometry and source lookup 14.7 ms, attribute and image fields 4.3 ms, and final string construction 3.5 ms. The detailed timers are inside the signature timer. Neither classification nor output writes explain the largest measured portion of these refreshes. The next performance experiment should count how many signature checks can be safely omitted for narrowly scoped stylesheet edits. Count matched elements, inherited and generated paint dependencies, and unrelated changes sharing the same refresh before trying to narrow the work. Retain the full pass for unresolved dependencies.

**Rejected scheduling experiment.** A research-only policy delayed the next background idle scan for 50 ms after one full visible refresh. The visible pass still ran immediately. Across four pairs the arm-to-presentation median changed from 65.4 to 61.0 ms. The reverse-order run changed from 66.2 to 76.7 ms. The entering tile still showed its previous fill on the first sampled frame in six of eight candidate trials and on the following frame in four. The current policy had zero mismatches in all eight controls. Completed route and drained tail paint agreed. The mismatch is a computed paint observation at frame callbacks, with no pixel capture of the intermediate tile. A third comparison on the final portable fixture (report ending in `1795270558386`) found stale first and following samples in three of four delayed trials and one of four current-policy trials. Across all three comparisons, first-sample mismatches were nine of twelve delayed and one of twelve current. The current-policy occurrence remains an open local rendering case. Keep production scheduling intact.

Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture` and repeat with `--reverse`. Add `--compare-idle` for the preservation challenge, which fails if the old fill persists. Use `--gesture --live` for aggregate-only anonymous attribution and add `--phases` or `--signature-phases` in separate profiled sessions. The shared tracer retains raw events in memory on live visits. The fixed catalogue reports end in `1795269988541` and `1795270147111`, scheduling comparisons in `1795269881642` and `1795269906490`, live timing in `1795270070312` and `1795270177550`, and phase attribution in `1795270302707` and `1795270392322`. The timed-out configuration pilot and early paint-control failure remain recorded separately. The experiment changes only research tools, the opt-in fixture and documentation.

#### Can an edited selector narrow the first-wheel refresh?

Keep the current full visible refresh. Across eight fresh anonymous Amazon.es visits in isolated Brave on Windows (Chromium 158.0.8127.42), the proposed filter qualified zero of 2,762 existing style signatures for omission between arming the wheel and the first presented scroll frame. The denominator counts visits to previously sampled, non-image elements with a recorded signature. An element can be counted on multiple refreshes.

| Per four-profile run | Full passes ending in the first-wheel window | Existing signatures in that window | Proposed skips | Full passes from activation through observation after the gesture | Existing signatures in that wider window |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial audit | 5 | 1,719 | 0 | 46 | 9,081 |
| Repeat with declaration categories | 3 | 1,043 | 0 | 44 | 8,061 |

All eight first-wheel passes had head structure changes, other DOM mutations and another refresh cause. Six included observed stylesheet edits. None yielded a selector within the audited subset. In the repeat, ten examined rule differences in the first-wheel window hit a layout property as their first unsupported declaration. Across the wider 90 passes the filter also proposed zero skips. Both reports contain successful renderer identity and profile cleanup checks for every visit. These instrumented visits measure opportunities. They provide no load-time or latency improvement estimate.

**The local control explains why relaxing the filter costs correctness.** On the fixed 300-card catalogue, changing a parent's ink proposed skipping 83 of 89 checks while retaining the inherited label. Adding or removing a generated border proposed skipping 85 of 89, retaining the host. A concurrent root-class edit and a grouped media rule each triggered the full fallback. The decisive case paired the ordinary border edit with an independent label-color change through another stylesheet's `insertRule()`. The filter again proposed 85 skips. One skipped label had a different signature and required different paint, changing from `rgb(246, 246, 246)` to `rgb(255, 61, 105)` in production. Updating the stylesheet rule list does not require changing its owner element's text. [CSSOM rule insertion](https://drafts.csswg.org/cssom/#dom-cssstylesheet-insertrule) · [DOM mutation observation](https://dom.spec.whatwg.org/#mutation-observers)

The probe keeps the production signature decision and computes the full classification for every proposed skip. On four narrow local passes, 67 elements per pass had an equal signature but would generate a different paint-rule key under redundant full classification. One heading had no individual paint rule and already displayed the color that full classification would declare explicitly. Key differences alone cannot establish a visible difference for the other elements. A second clean profile loaded the unmodified extension and reproduced all eight settled states for the inherited label, generated edge, independent label, notice visibility and heading. The checks cover computed paint at sampled states. Intermediate pixels and a live production A/B remain unverified.

The scope audit compares the ordered rules of observed inline sheets, keeping old and new selector hosts, their descendants and ancestors. It limits diffs to 32 rules and simple selectors with literal paint or visibility changes. Missing source history, larger sheets, unsupported rules, other mutations or another refresh cause retain the existing pass. The local probe can retain one example of differing rule keys per pass. Live output contains counts and timings. Reproduce with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --scope-audit` or add `--gesture --live` for four new anonymous profiles. Local reference report ends in `1795271853712`, live reports in `1795271449929` and `1795271695276`.

#### Where does Chromium resolve pending style during a full refresh?

The first read after disabling the theme sheet asks for the document root's computed `color-scheme`. It precedes the first element signature. On eight fresh anonymous Amazon.es visits with Simulated Native and border emphasis Off in isolated Brave on Windows (Chromium 158.0.8127.42), seven complete visible refreshes began after arming the wheel and ended before the first presented scroll update. Six visits contributed at least one qualifying refresh. The two other visits remain in the report.

| Combined synchronous time in seven full refreshes | Calls | Wall time | Overlap with Blink style update or layout |
| --- | ---: | ---: | ---: |
| Entire refresh | 7 | 280.7 ms | 47.1 ms |
| Collect visible targets with the theme sheet active | 7 | 29.4 ms | 0.2 ms |
| Read the authored root color scheme after disabling the sheet | 7 | 46.8 ms | 46.0 ms |
| First signature, including obtaining its style and reading its geometry | 7 | 2.1 ms | 0.9 ms |
| All subsequent signatures, including obtaining each element's style | 2,817 | 140.2 ms | 0.0 ms |
| Full classification of elements needing inspection | 183 | 55.8 ms | 0.0 ms |
| Apply resulting paint | 7 | 1.2 ms | 0.0 ms |

The two independent four-profile runs attributed 75.4 and 64.8 ms to subsequent signatures. Neither recorded an overlapping `UpdateLayoutTree` or `Layout` slice in those checks. This time includes reading resolved properties across the browser API, JavaScript and measurement overhead. Blink can perform work outside the two traced event types. Removing the root read could move the pending style resolution into the next property or geometry read. A change would need to reduce total refresh work to count that time as saved. [Chrome forced reflow insight](https://developer.chrome.com/docs/performance/insights/forced-reflow)

The diagnostic retains production call order and signature inputs. Two marks per measured pass align page-clock intervals with the document navigation and renderer main thread. Clock-duration discrepancies were below 0.1 ms for the qualifying live passes. Overlapping Blink events count once, and the first geometry read is split out of the first signature body before summing. Numbers are rounded totals across refreshes. The entire refresh includes loop, timer and other unassigned work. Live trial reports store aggregate timing and counts only. Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --read-timing --live`; the two reports end in `1795278390911` and `1795278470440`. Both verified renderer identity and profile cleanup on all four visits.

**Fixed content and instrumentation control.** Four 16-trial runs used the same 300-card catalogue, viewport and scroll distance. Each run included four trials for every combination of an edited or unchanged stylesheet and Simulated Native or an explicit exclusion. The two profiled runs each had four qualifying edited/themed passes. Together, the root read took 37.1 ms, including 36.8 ms overlapping Blink events. The 800 subsequent signatures took 26.5 ms with zero measured overlap. The catalogue spends proportionately more time resolving root style than these Amazon visits.

| Edited catalogue, Simulated Native (four trials per row) | Median full-refresh time overlapping arm to first presentation | Median arm to presentation | Median dispatch to presentation | Stale entering tile at the following frame sample |
| --- | ---: | ---: | ---: | ---: |
| Read timers, original order | 13.0 ms | 71.5 ms | 12.0 ms | 2/4 |
| Timers off, original order | 17.0 ms | 82.7 ms | 12.3 ms | 1/4 |
| Timers off, reverse order | 17.9 ms | 73.1 ms | 13.7 ms | 0/4 |
| Read timers, reverse order | 14.2 ms | 79.4 ms | 14.4 ms | 0/4 |

Both original-order runs finished their trials and failed the existing reveal assertion. The reverse-order runs passed. All 48 no-edit or explicitly excluded controls passed the reveal checks. The mismatch concerns a computed fill at two frame callbacks. The notice, independent control and settled route checks passed. Timing differences between probe settings are unsuitable for estimating a production gain. Run `--gesture` with and without `--read-timing` and repeat both with `--reverse`. Local reports in table order end in `1795278417436`, `1795278512481`, `1795278545904` and `1795278593430`.

#### Can computed border shorthands shorten a full refresh?

The experiment replaces four physical border-color reads with one computed `borderColor` read and four widths with `borderWidth`. It covers elements and generated layers. An empty shorthand uses all four longhands. The candidate lives in the research harness. The decision requires matching change detection, first-reveal and settled paint controls, and at least 5% lower median full-refresh time in both orders of the fixed catalogue comparison. The 5% is a decision threshold for this small experiment.

The element, `::before` and `::after` each exercised 76 comparisons for color and 76 for width. Across all 456 samples, equal four-side tuples always had equal compact keys and different tuples always had different keys. Controls included one-sided edits, shorthand and longhand authoring, one- through four-value patterns, transparency, `currentColor`, wide-gamut colors, actual fractional computed widths and CSS zoom 1 and 1.25. No tested computed shorthand was empty. A separate synthetic style object exercised that fallback. CSS defines the top, right, bottom and left ordering for the shorthand. [CSS Backgrounds and Borders](https://www.w3.org/TR/css-backgrounds-3/#border-width)

The fixed 300-card, heavy-CSS catalogue used 16 fresh navigations per run. Adjacent pairs used the same viewport, stylesheet edit and wheel gesture. Their order alternated, with the initial order reversed on the repeat. A query parameter selected the signature function once per document in a research renderer containing both implementations. Every trial verified which function ran, the initialized renderer identity and settled control paint. Each edited document produced one complete refresh within the trace. The timing below excludes per-function instrumentation.

| Median over eight trials per implementation | Current full refresh | Shorthand full refresh | Reduction | Current arm to first presentation | Shorthand arm to first presentation |
| --- | ---: | ---: | ---: | ---: | ---: |
| First order | 13.20 ms | 12.60 ms | 4.5% | 72.35 ms | 75.80 ms |
| Reverse order | 13.12 ms | 12.32 ms | 6.1% | 68.85 ms | 66.57 ms |

The shorthand won five of eight adjacent pairs in each run. Dispatch-to-presentation medians were 16.53 and 13.25 ms for the current and candidate versions in the first run, and 16.47 and 12.37 ms on the repeat. The time from arming the gesture to its first presented frame moved in opposite directions between runs. These synthetic samples establish no Amazon interaction gain.

Two separate profiled runs each measured 101 signature calls per refresh. Median time inside those calls went from 3.75 to 3.30 ms and from 3.60 to 3.35 ms in reverse order. All four timing runs completed their 16 trials and failed the existing entering-tile assertion. With per-function timers off, the old computed fill persisted through the following frame sample in 8/16 current and 5/16 shorthand trials. With timers on, the counts were 5/16 and 4/16. The final fill, text color and geometry checks passed. These frame-callback samples cannot establish which pixels the compositor presented.

The standalone current and candidate renderers both passed the existing signature invalidation guard in all three custom themes with border emphasis Off and Maximum. Authored, cached, freshly classified and restored facts matched across the implementations. All 12 pairs of settled screenshots had identical RGBA pixels. The guard reports end in `1795279202720` and `1795279148824`, respectively.

Keep this candidate in research. The saving was below 1 ms on this workload, the first run missed the preselected 5% threshold, and the first-frame requirement remains open. Prioritize tracing the stale tile from its first viewport intersection through classification, paint application and presentation. That measurement can distinguish a late repair from a callback that sampled before an on-time repair. A fresh live Amazon comparison was deferred after the local decision.

Reproduce with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --border-pair` and repeat with `--reverse`. Add `--phases` in a separate pair of runs for function timing. The two reports without function timers end in `1795278986830` and `1795279031456`. The profiled reports end in `1795279065416` and `1795279105539`. All four retained equal source and fixture seals and complete profile cleanup. The setup attempt ending in `1795278929756` timed out before its first trial while checking the still-streaming page. The mode check now runs after the response ends. Each pair report directory contains the standalone research renderer as `candidate.js` for the existing `check-signature-invalidation.mjs` guard via `NDM_SIGNATURE_RENDERER`.

#### Did the old tile fill reach a presented frame?

Yes, on the fixed 300-card catalogue. In the first 16-trial run, two of four stylesheet-edit trials with Simulated Native and border emphasis Off presented the old fill after the tile became visible. The other 12 trials covered an unchanged stylesheet or an explicit exclusion. Their located tile pixels matched the settled fill. The captures were made in isolated Brave on Windows at 1440 × 1000, DPR 1, with a synthetic wheel gesture during a streamed response.

| Instrumented trial | First matched presentation with old fill | Renderer inspected tile in idle scan | Cleared old paint | Last matched presentation with old fill | First matched presentation with settled fill |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10 | 142.0 ms | 422.0 ms | 422.3 ms | 425.5 ms | 433.7 ms |
| 15 | 146.0 ms | 437.4 ms | 437.8 ms | 437.6 ms | 445.9 ms |

Times are relative to arming the wheel and editing the stylesheet. In both trials, the tile already had a sample. The full refresh checked its geometry while it was below the viewport and excluded it. A subsequent collection passed it over because it still had a sample. Scrolling brought its existing paint into view. The background scan eventually inspected it and removed the obsolete override. In the two successful themed edits the idle scan reached the same tile before its first observed reveal. The ordering explains how the same source and scroll distance produce different results.

The opt-in `firstwheel&revealtrace` fixture places a magenta canvas in the page margin, level with the tile. It identifies the clipped tile in each filmstrip image even while the compositor scrolls independently of main-thread callbacks. The probe samples a three-by-three grid inside the tile and compares against the previous and settled fills with a 12-channel-value JPEG tolerance. It retains unlocated, mixed and unknown frames. A frame contributes to presentation timing only when its source and sequence match a unique presented pipeline in the document's renderer process and that pipeline contains swap-to-presentation feedback. Capture timestamps can differ from presentation. Missing frames leave gaps in the timing evidence. This measures browser output and does not measure monitor scan-out. [Chromium filmstrip capture](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/content/browser/devtools/protocol/tracing_handler.cc)

Reproduce with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --reveal-trace`. Add `--reveal-stock` to omit renderer instrumentation and `--reverse` to reverse trial order. Pixel analysis uses Python with Pillow. The local report directory retains the JPEGs and stage timings for each trial. In `first-wheel-refresh-1795284470782/trial-10`, frames `032.jpg` and `033.jpg` show the previous and corrected fill at the same scroll position. Measured centers were RGB (44, 50, 53) and (164, 187, 171). The authored edit had changed the tile's background to RGB (164, 185, 170).

Across four completed 16-trial matrices, 5/16 edited Simulated Native trials contained the previous fill in a matched presented frame. The other 48 trials had zero observed stale frames. The first and last confirmed stale samples in each affected trial were separated by 225–292 ms. Gaps between captured frames leave the exact display duration unknown. Two runs used stage markers and two omitted them. The final stock run loaded a byte-identical renderer file. In its trial 10, 14 matched frames showed the old fill between 190.0 and 431.7 ms, with corrected pixels at 448.5 ms. All 32 final-run settled PNGs independently verified the target position and expected paint.

Reports end in `1795284470782`, `1795284501720`, `1795284630672` and `1795284677469`. Each completed its trials and reported a failed reveal assertion, equal source/fixture seals and complete profile cleanup. The first stock copy used normalized line endings. Separate setup attempts exposed two collection issues. Browser-endpoint tracing yielded no screenshots, so filmstrip recording uses the owned page target. Requiring a sampled filmstrip frame at the exact final scroll position also aborted one preliminary run. A separate settled PNG now verifies that position. Setup attempts are excluded from the counts.

#### Resampling after a stylesheet change

Simulated Native now tracks which source refresh each sample belongs to. The viewport and scroller collectors can revisit elements sampled before the latest refresh. A matching signature in the full refresh or idle scan counts as a current sample and keeps the existing paint. A refresh invalidates the cached empty scroll collection, allowing a later jump to find stale elements beyond the original lookahead.

The settled-scroll browser check now jumps to a previously sampled card at 4,925 CSS pixels, beyond the lookahead of the 800-pixel viewport. It runs the scheduled refresh and reveal in one task so idle work cannot preempt the test. At reveal the original renderer kept RGB (18, 18, 18). The repair exposed the authored RGB (38, 57, 77) before returning from the viewport flush. Both versions skipped all viewport collections on 24 settled scroll steps spanning 768 CSS pixels. The original and repaired check reports end in `1795285023463` and `1795285024961`.

The final renderer passed two 16-trial filmstrip runs in opposite orders in isolated Brave on Windows (Chromium 158.0.8127.42). All 8 edited Simulated Native trials and 24 controls showed the expected fill in all 539 classified tile frames matched to presentation feedback. There were also zero first or following frame callback mismatches. Both runs used the byte-identical worktree renderer, retained equal source and fixture seals, and verified profile cleanup. Reports end in `1795285163988` and `1795285194892`. An earlier repaired run also saw zero stale frames, and its seal changed during the run when the automated scroll check was edited. It is excluded from the two final matrices.

Median dispatch to first presentation for the edited Simulated Native trials was 10.2 ms and 8.2 ms in the two final runs. The earlier stock matrix measured 10.2 ms. These are descriptive results from four trials per run. Clean-scroll collection counts provide the stronger preservation check. Original-page occurrence and performance on Amazon remain unverified.

Complete browser verification passed all 14 stages, including 375 shared rendering combinations, stylesheet signature invalidation and the expanded settled-scroll guard. Session `dbfa2cf4-271f-4733-91d1-fb9c582bb283` retained equal source and fixture seals. The coverage inventory was updated after the browser run.

#### Amazon.es loading with and without Simulated Native

Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --live-loading`. Each adjacent pair opens two fresh anonymous Brave profiles at the same Amazon.es URL, alternating which condition goes first. The renderer file is byte-identical to the worktree copy. The reference uses an explicit exclusion and shows Amazon's original styles. The themed condition uses Simulated Native with border emphasis Off. The viewport is 1440 × 1000 at DPR 1.

The document records navigation milestones, the latest LCP observation and long tasks at roughly five seconds after navigation. A separate browser counter records main-thread task, script, style recalculation and layout time from immediately before navigation to the first read after the checkpoint. Those counters describe the page and extension together and can overlap. The wheel gesture follows the checkpoint, so it leaves the paint observations undisturbed and measures the first scroll from that point in the visit. The trace distinguishes dispatch-to-presentation from the time spent waiting for synthetic input to be issued. Only aggregate timings, page dimensions, element counts and request counts are retained. [LCP measurement](https://web.dev/articles/lcp)

Report `first-wheel-refresh-live-1795285662633` completed eight pairs on Windows / headless Brave (Chromium 158.0.8127.42). All 16 visits reached a normal storefront with complete navigation milestones, matched renderer identities, equal source seals and successful profile cleanup.

| Median across eight visits per condition | Excluded | Simulated Native | Pairs higher with Simulated Native |
| --- | ---: | ---: | ---: |
| Time to first byte | 87.6 ms | 89.6 ms | 4/8 |
| First contentful paint | 312 ms | 372 ms | 6/8 |
| Largest contentful paint observed before input | 1,084 ms | 962 ms | 3/8 |
| End of DOMContentLoaded | 699 ms | 739 ms | 6/8 |
| End of load event | 1,042 ms | 1,476 ms | 7/8 |
| Main-thread task time | 2,065 ms | 4,628 ms | 8/8 |
| Script time | 433 ms | 2,011 ms | 8/8 |
| Style recalculation time | 145 ms | 1,140 ms | 8/8 |
| Layout time | 87 ms | 107 ms | 7/8 |
| Long tasks of at least 50 ms | 2 | 11 | 8/8 |
| Blocking portion of long tasks after FCP through the checkpoint | 231 ms | 541 ms | 8/8 |
| First wheel dispatch to presentation, after five seconds | 17.3 ms | 16.5 ms | 2/8 |
| Largest gap between traced presented scroll updates | 8.5 ms | 20.8 ms | 7/8 |

Mean load-event time was 1,078 ms excluded and 1,490 ms themed. The median paired difference was +450 ms and the range was −78 to +758 ms. Main-thread task time rose by 2.40–2.72 s in every pair. The first scroll update after five seconds appeared in similar time across conditions, while the largest gap later in the gesture was higher in seven pairs. Two themed visits had a traced gap above 125 ms. The longest excluded gap was 25 ms. The gap measures traced scroll updates with presentation feedback. Frames without a traced update can fall within the interval.

Page payload varied. Across conditions the median DOM size was 3,176 versus 3,245 elements, median scrollable document height was 4,078 versus 3,882 CSS pixels, and median resource entry count was 161 versus 180. The LCP differences ranged from −556 to +540 ms by pair. The observed load difference includes differences in the storefront served on each visit. Similar server response times and consistently higher script and style recalculation times point to additional work in the renderer as the stronger performance signal.

Two supplemental `--gesture --live` runs measured first scroll as soon as a normal scrollable storefront appeared, with four visits per condition. Dispatch-to-presentation medians were 84.6 ms excluded and 22.8 ms themed. The observed ranges were 24.9–194.6 ms and 19.6–90.8 ms, respectively. Readiness differed at input, individual visits varied and there were only four samples per condition. The themed traces also included 24.1–58.4 ms of full viewport refresh work before presentation. The trial is descriptive and cannot establish a speedup during loading. Reports end in `1795285810457` and `1795285827397`.

Setup report `1795285581755` timed out waiting for the page observer with the CDP Page domain disabled, then verified cleanup. Its isolated profiles overlapped the corrected run and could have contributed machine contention. That setup report supplied no measurement data.

The reverse-order repeat `1795285902662` ran by itself and confirmed the load and main-thread differences. It supplied seven complete pairs. The eighth pair is excluded because one navigation did not reach the normal storefront. Mean load-event time was 1,015 ms excluded and 1,466 ms themed. All seven pairs were slower by that measure. Themed main-thread task time rose by 2.36–2.86 s per pair. The median largest traced scroll gap was 16.5 ms excluded and 33.3 ms themed, with a larger themed gap in six pairs. Source and fixture seals matched, and profile cleanup completed for all attempts.

Across the 15 verified pairs, mean load-event time was 1,049 versus 1,479 ms (+41%), and themed load-event time was higher in 14 pairs. Median total main-thread task time was 2.07 versus 4.65 seconds, script time was 442 versus 1,992 ms, style recalculation was 150 versus 1,085 ms, and layout was 88 versus 111 ms. All pairs had more main-thread task time with Simulated Native. Median dispatch-to-first-scroll presentation after the checkpoint was 16.6 versus 16.5 ms. Median largest traced scroll gap was 8.5 versus 25.0 ms, and was higher with Simulated Native in 13 pairs. Median FCP was 308 versus 376 ms. Median observed LCP was 944 versus 844 ms, with differences in both directions across the live pairs.

#### Attributing the first five seconds of Amazon startup

Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --live-loading --startup-study`. Add `--reverse` to reverse the first pair. Both sides use Simulated Native at border emphasis Off. The stock copy controls for tracing overhead, browser configuration and the work Amazon itself does. The profiled copy measures renderer paths from navigation to 5,000 ms. Both visits must reach the storefront, show the theme's computed CSS marker at the checkpoint and match the expected initialized renderer.

The profiler counts each element's first classification and later classifications by identity, including elements the renderer previously forgot. Other timings cover signature reads, visible target collection and paint application. Outer renderer paths are disjoint. A full viewport pass nested inside a viewport callback belongs to the full pass. Inner classification and signature timings are included in their enclosing paths. Style and layout slices are merged before matching them to each path on the document's main thread. Style resolution outside those paths can include effects of renderer writes and the website's own work. Live reports store counts and timings without the raw trace.

The first valid run `1795457622421` completed four paired fresh visits per implementation on Windows in isolated Brave (Chromium 158.0.8127.42). All eight identities, theme checks, source seals and profile cleanups matched. Median end-of-window main-thread task time was 4,090 ms stock and 4,152 ms profiled. Profiled-minus-stock differences per pair ranged from −280 to +199 ms. Storefront content differed between visits. This bounds observed variation and supplies no isolated estimate of instrumentation overhead.

| Median across four profiled visits | Wall time |
| --- | ---: |
| Background idle scans | 806 ms |
| Full visible refreshes | 595 ms |
| Other viewport work | 405 ms |
| First-time classification across those paths | 490 ms |
| Repeat classification across those paths | 595 ms |
| Signature checks across those paths | 408 ms |
| Collect visible targets | 117 ms |
| Apply paint rules | 10 ms |

The first three rows are outer paths. The remaining rows break down parts of the same work. Repeat classification exceeded first-time classification in three of four visits. On the other visit the full visible refresh ran three times instead of 11–13, and repeat classification took 87 ms. The traced Blink style/layout overlap inside the measured renderer paths was 223–607 ms per visit. The summed outer renderer paths accounted for 1.43–2.06 seconds per visit, which leaves time in page scripts, other callbacks and browser work outside the probe. The early setup attempt `1795457462151` reached the storefront with a null preset and supplied no attributed sample. Its temporary profile was retained by the cleanup timeout and subsequently removed after verifying the isolated process had exited.

The follow-up `1795457830717` collected four more pairs in the opposite starting order. All eight visits matched renderer identity and theme checks, and verified source seals and cleanup. Median total task time was 4,017 ms stock and 4,019 ms profiled, with individual paired differences of −149 to +625 ms. The measured median repeat cost was 604 ms, first-time classification was 437 ms, and signatures were 484 ms. Signature timings begin at the function entry, after the caller obtains the computed style handle.

| Repeat classification, four profiled visits | Median time | Median time for repeats that proposed the installed rule | Range for repeats that proposed the installed rule |
| --- | ---: | ---: | ---: |
| Source generation advanced since the previous classification | 431 ms | 348 ms | 245–484 ms |
| Same generation with sample retained | 139 ms | 127 ms | 14–156 ms |
| Same generation with sample forgotten | 32 ms | 21 ms | 5–31 ms |

The paint comparison treats two absent overrides as equal. The renderer still runs the existing classification and application paths. Of 3,264 measured applications in the same-generation, retained-sample group, 283 proposed a different rule. After a generation advance, 1,366 of 5,674 proposed a different rule. A generation identifies the renderer's refresh requests. It does not capture every local style or state change. Equal outputs identify work worth investigating, and do not prove equal inputs or capture the classifier's other effects.

Prioritize the work triggered by global source refreshes. It accounts for most repeated classification in the follow-up, in addition to the associated signature reads. A shortcut confined to retained samples within one generation offers at most 156 ms in the measured equal-rule cases before accounting for validation cost. The prospective 500 ms startup goal needs broader coverage. The next candidate is to measure which pending rescans cover the same work and coalesce only those that have yet to start. Keep the immediate visible refresh and revalidation on reveal. Use the existing scroll-pixel checks and compare total five-second task time against stock on the same fixture before a live timing comparison.

#### Do pending subtree scans duplicate Amazon startup work?

The renderer already drops queued document subtrees when a full document scan is requested. It also skips a pending subtree whose parent or grandparent is still queued. The experiment tested deeper overlaps beyond those two guards and pending descendants already included in a newly started ancestor snapshot. It leaves the active iterator alone. A later request can queue a subtree again, and an explicit root whose descendants would be scanned differently keeps its own request. Shadow trees retain their own queues.

The first audit `1795458171408` ran four profiled and four stock visits in isolated Brave on Windows. In the first five seconds, the four audited visits started 34 idle scans, including eight local roots, and collected 14,290 eligible items into batches. The audit found zero additional scans under an ancestor still pending and zero scans of previously queued descendants from an earlier covering snapshot. It saw 15 pending descendant entries at snapshot creation. None turned into an additional matching scan in the window. The audit records work the existing scheduler actually started. It includes the document scan and does not equate a batched item with a full classification. Identity, theme marker, source seals and profile cleanup matched on all eight visits.

A deterministic scheduler check using the actual idle loop exercised both enqueue orders with a depth-three subtree. The candidate reduced item visits from 56 to 31 in either order, with equal unique coverage. A single-root control stayed at 29 visits. Requeuing the child after the scan began retained all 54 expected visits. Independent roots, shadow trees and explicitly queued elements that a covering scan would exclude were preserved. This check isolates queue behavior with a synthetic DOM. The local Brave filmstrip provides a separate rendering check.

The stock and candidate filmstrip runs each completed 16 local trials in opposite orders. Both passed the edited and unedited Simulated Native conditions and the excluded controls, with zero stale pixels in 512 classified tile samples matched to compositor presentation feedback. Median first-wheel dispatch to presentation was 8.2 ms in both sets of edited Simulated Native trials. This is a preservation check on the catalogue. It supplies no measured startup saving. Reports end in `1795458338131` and `1795458372195`. The separate far-jump, closed-shadow and settled-scroll guard also passed with the candidate, in report `empty-scroll-1795458536940`.

The reverse-order audit `1795458404777` added document-scan counters. It again found zero overlapping local scans among 41 starts and 15,690 eligible batch items. Across both audits, the candidate had zero observed opportunities in 75 starts and 29,980 batch items across eight profiled Amazon.es visits. All eight corresponding stock visits completed. Page content and readiness varied, so the stock/profiled timing differences cannot measure candidate speed or profiler overhead in isolation.

| Document-scan counters in the four follow-up profiles | Count |
| --- | ---: |
| Document scan requests | 71 |
| Requests with a document scan already pending | 45 |
| New requests queued while a document scan was active | 11 |
| Such follow-up scans that started within five seconds | 10 |
| Follow-ups whose source generation changed since the previous scan began | 10 |
| Eligible items in document-scan batches | 15,614 |
| Eligible items in follow-up batches | 12,245 |

Keep the candidate in research. The measured queue already absorbed 45 duplicate document requests before execution. Roughly 78% of document-scan batch items in the follow-up were in scans requested during an active scan, all after a source generation change by the time they started. These items include signature hits and necessary work. Treat them as the population to investigate. A useful follow-up would tag which items the outgoing scan sampled after the newest invalidation and compare their next decisions against full checks. Cover changed ancestry, inserted and moved nodes, independent shadow trees, far jumps and first-presented reveal paint before any change to scheduling. The generation alone is insufficient for reuse.

Reproduce the live audit with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --live-loading --startup-study --pending-study`. The filmstrip candidate uses `--gesture --reveal-trace --reveal-stock --coalesce-pending` on the fixed catalogue. The candidate runs in an isolated renderer copy.

#### Can a document follow-up reuse the outgoing scan's checks?

The audit ties each document follow-up to the active scan that caused it to be queued. It tags the actual check for each element in a batch. The proposed skip requires a check by that exact predecessor after a source refresh, the same current generation, the same parent, and the same stored inspection signature. The normal signature check and full classifier still run. The audit compares missed decisions with the installed paint-rule key. Element visits may repeat within one navigation.

Report `1795459603015` completed four profiled visits and four stock controls in isolated Brave on Windows (Chromium 158.0.8127.42). All themes, renderer identities, profile cleanup and source seals matched. Page contents and progress differed between some adjacent visits. One profiled visit reached a scrollable storefront late and had no follow-up inside the five-second window.

| First-five-second follow-up visits | Count across the four profiled visits |
| --- | ---: |
| Follow-up scans | 9 |
| Element checks in those follow-ups | 8,439 |
| Checked by the exact outgoing scan | 5,997 |
| Checked by the outgoing scan after the latest refresh | 1,332 |
| Qualified for the proposed shortcut | 1,326 |
| Confirmed the same signature under the current check | 1,201 |
| Had a different signature under the current check | 125 |
| Required a different paint rule | 115 |

The 1,201 matching checks took 79.0 ms in total across all four visits. The per-visit totals were 0, 17.6, 26.1 and 35.3 ms. These are measured read times for checks we can identify in hindsight. They bound the available work before the cost of proving reuse and preserving the existing backdrop-cache reads. The proposed provenance check itself would miss 115 paint decisions, around 8.7% of the qualified visits. Keep the normal checks on this path. The measured matching work falls well below the prospective 500 ms startup goal.

The opt-in `signature-invalidation.html?followup` fixture makes the outgoing and follow-up scans long enough to edit the edge between reads. Of 55 eligible checks, 54 matched and one CSSOM insertion changed the paint rule. The stock decision changed the edge from RGB (18, 18, 18) to RGB (38, 57, 77). The independent control stayed RGB (18, 18, 18). The standalone command is `node --experimental-websocket tools/research/check-followup-cssom.mjs`. Report `followup-cssom-1795459860234` retains the facts.

The audit copy also passed 16 catalogue trials, including the known stale-tile reproduction and the unthemed controls. All 281 classified tile samples matched to presentation feedback showed the intended paint. There were zero first or following callback mismatches. Report `1795459685142` used `--gesture --reveal-trace --reveal-stock --followup-study`. These checks cover the instrumented renderer, which executes every normal style check.

Reproduce the live differential with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --live-loading --startup-study --followup-study`. The profiler reports aggregate counts and timing without page content or raw traces.

#### What causes the longer gaps during Amazon scrolling?

Record the same 480 CSS pixel wheel gesture shortly after the five-second loading checkpoint, with Simulated Native and an explicit exclusion in fresh anonymous profiles. The probe groups scroll updates by unique presentation timestamp for the gesture and examines gaps of at least 24 ms. It records input dispatches in each gap, wait before the next submitted frame reaches presentation, and overlap with main-thread tasks, Blink style/layout work and selected renderer callbacks. Main-thread tasks include the nested style and renderer work. The renderer total uses the union of the selected callback intervals. Chromium's Scroll Jank V4 classification is retained independently of the gap threshold. No live screenshots, URLs from script callbacks or raw traces are stored. [Chromium scroll-jank trace schema](https://chromium.googlesource.com/chromium/src/+/HEAD/base/tracing/protos/chrome_track_event.proto)

The first run `1795460202454` attempted eight adjacent pairs in isolated Brave on Windows (Chromium 158.0.8127.42). Four visits did not reach the normal scrollable storefront at the checkpoint. Five pairs completed both conditions. The successful traces, including two unpaired themed visits used only for attribution, contain five gaps at least 24 ms in each condition. Wheel dispatches continued during all ten gaps. All ten next updates carried Chromium's scroll-jank flag.

Two themed gaps of about 33 ms lay entirely within a viewport callback's local inspection, with zero overlapping traced style/layout events. Another 33 ms gap overlapped about 6 ms of idle inspection. The longest themed gap lasted 150 ms and contained 19 wheel dispatches. A main-thread task covered the interval and none of the marked renderer paths overlapped it. Both excluded gaps of at least 50 ms also occurred with input continuing. Different main-thread activity can coincide with similar presentation stalls. Treat overlap and the browser classification as evidence for where to investigate, with a controlled intervention required to establish how much can be removed.

The reverse-order run `1795460453256` completed six pairs and two additional themed visits. Two excluded visits did not reach the storefront. The batch probe attributed all three themed gaps of at least 24 ms to a local viewport inspection that occupied the interval. The batches included 1,095, 935 and 1,011 targets and occupied 285, 396 and 434 ms of synchronous wall time, respectively. Each was a viewport request with lookahead and no queued dirty or nested-scroll roots. The traced style/layout overlap during those gaps ranged from zero to 33.1 ms. One excluded trace also produced a roughly 50 ms gap with continued input and no tagged extension work. Across all 11 complete pairs, the median largest scroll gap was 16.6 ms excluded and 25.0 ms themed, with a higher themed result in seven pairs. Five themed gaps contained more than half their duration in a local viewport inspection. This singles out the renderer's large lookahead batches as an intervention target.

The research candidate changes vertical lookahead from 1.25 to 0.25 viewport heights for the existing unpainted-only animation-frame path when neither dirty, nested-scroll nor preload work is queued. Other sampling paths and the horizontal lookahead keep their behavior. Its comparison scores local batch sizes and timing alongside scroll presentation gaps. The existing filmstrip and far-jump checks cover timely recoloring before any candidate timing can support a production change.

The candidate passed all 16 local filmstrip trials with 274 classified presented tile samples and zero stale colors in report `1795460724784`. It passed the separate far-jump, shadow-tree and settled-scroll guard in report `1795460785941`. Run the filmstrip with `--gesture --reveal-trace --reveal-stock --short-lookahead`.

The first live candidate comparison `1795460787758` completed four pairs with both versions using Simulated Native. Median maximum local batch size was 1,049 stock and 906 candidate, with a smaller candidate batch in three pairs. The largest scroll gap was below 9 ms in three stock runs and all four candidate runs. The fourth stock run reached 133.2 ms during a 1,145-element viewport batch. This isolated tail difference motivates the reverse-order repeat, while page contents varied between visits. Run the comparison with `--gesture --live --live-loading --scroll-gap-study --lookahead-pair`.

The reverse-order candidate comparison `1795460892618` completed four more pairs. The median largest scroll gap was 29.2 ms in both conditions. The two pairs with comparable document sizes had smaller peak candidate batches (91 to 36 and 97 to 4 elements), while the candidate performed more batches in both pairs. Their total time in local viewport inspections moved in opposite directions, from 39.5 to 47.7 ms and from 65.7 to 32.9 ms. The other pairs compared substantially different document sizes. One candidate run reached a 116.7 ms scroll gap with 87.9 ms of measured renderer overlap, including 56.5 ms from a full visible resample. This was outside the lookahead change's scope. All eight pairs across the two comparisons matched renderer identities and passed profile cleanup with equal source seals.

Keep the shorter lookahead in research. It reduces the size of some synchronous scroll batches. The live runs establish insufficient evidence of a repeatable improvement in scroll presentation, and the filmstrip preservation evidence applies to the fixed local catalogue. A same-content scroll route that repeatedly exercises a dense offscreen lookahead region would provide a stronger test of both effects.

Reproduce with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --live-loading --scroll-gap-study`. Use `--reverse` for the opposite starting order. The local `--gesture --scroll-gap-study --pilot` checked the timing marks and captured 36 distinct scroll presentations, five viewport batches and no gaps above the threshold in report `1795460435920`.

#### Fixed-content comparison of scroll lookahead

The `denselookahead` catalogue adds 960 painted elements at CSS y=1,790 px. They stay below the viewport and outside the shorter lookahead throughout the fixed 420 px gesture, while entering the stock lookahead. Both conditions load the same document and wait for the renderer to drain. Immediately before the gesture, the test edits the stylesheet through CSSOM and drives the same synchronous visible refresh in both conditions. It isolates the interval before background resampling and then resumes the document scan after checking a direct jump to the band. The fixture checks the intended difference in offscreen paint before the jump and exact agreement after reveal and drain.

Use `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --dense-lookahead-pair` for task and scroll timing. Add `--reveal-trace --reverse` for presentation-matched tile pixels in the opposite starting order. Both modes run in the same copied renderer selected by a query parameter. The Chrome task counter measures from arming through the completed route and again after the direct jump and queue drain. The latter includes work deferred by the shorter lookahead. The dense region is a controlled workload inspired by the large Amazon batches. Its measurements apply to that known offscreen placement.

In the initial pilot `1795461495518`, the stock batch reached 1,078 elements and the shorter batch reached 25. The pilot recorded 12 stale stock tile frames with compositor presentation feedback. The shorter version had zero stale samples. Both conditions also passed the direct jump's computed-paint check. The pilot report's failed assertion applied to both conditions. The scored comparison retains stock failures as observations and requires the candidate's first-frame and settled checks to pass.

| Median across eight timing trials per mode | Stock 1.25 viewport heights | Short 0.25 viewport heights |
| --- | ---: | ---: |
| Largest inspection batch | 1,073 elements | 24 elements |
| Longest local inspection | 74.0 ms | 2.5 ms |
| Total local inspection through the recorded gesture | 81.1 ms | 8.7 ms |
| Main-thread task time through the gesture | 214.8 ms | 212.6 ms |
| Main-thread task time through the direct jump and drain | 568.3 ms | 581.3 ms |
| Largest gap between presented scroll updates | 8.41 ms | 8.42 ms |

Report `1795461560756` completed all eight timing pairs. The large viewport inspection shrank consistently. Median total task time through the gesture changed little, and median task time through drain increased by 13 ms. Presented scroll updates continued at roughly one refresh interval in both modes. The fixture establishes a large reduction in synchronous inspection size with later work still due.

The separate filmstrip comparison `1795461597858` completed four pairs. All four stock trials presented the previous tile fill, for 31 stale and 41 correct classified frames. The shorter lookahead had 62 correct classified frames and zero stale frames. All first and following callback samples had correct paint in both modes. The direct jump, settled paint and independent viewport control agreed across modes. Filmstrip recording adds work, so the pixel result applies to presented frames in the measured capture setup. Both scored reports matched the expected renderer, verified profile cleanup and retained equal source and fixture seals.

Keep the shorter lookahead in research for now. It improves first-visible paint on this dense fixture and reduces synchronous batch size. Its local scroll gap is unchanged at the measured precision, and the live candidate results vary by storefront. Full visible refreshes remain a separate measured source of stalls. A focused full-refresh experiment can use the earlier per-phase split and retain current reveal checks.

#### Replacing the second lookahead scan with a generation change

When a full refresh and a lookahead request share a callback, the current renderer paints the visible set, then walks the lookahead to forget samples outside that visible set. The candidate advances the existing sample generation before the full visible pass. That pass records the visible samples in the new generation. The ordinary lookahead on the following frame then finds older samples through the same membership check used for a source refresh. This uses the original lookahead distance. It keeps older inspection history and can invalidate a current sample farther away than the old second scan would reach.

The dense 300-card fixture applies the same CSSOM edit and queues both a full refresh and a lookahead in both arms. It explicitly flushes that shared branch before the real 420 px wheel gesture. The 960-element band exercises the lookahead in both conditions. The measured task time through drain includes direct reveal of that band and the scheduled background scan.

| Median across eight timing pairs | Current second scan | Generation candidate |
| --- | ---: | ---: |
| Timed second-scan block | 14.93 ms | 0.005 ms |
| Main-thread task time through the gesture | 256.9 ms | 245.1 ms |
| Main-thread task time through direct reveal and drain | 558.8 ms | 547.1 ms |
| Time from arming to first presented scroll update | 149.9 ms | 146.4 ms |
| Largest gap between presented scroll updates | 8.42 ms | 8.44 ms |

The timing run `1795514837001` spent less task time through the gesture in seven of eight pairs and through queue drain in six. The second-scan timer measures the block where the collection used to run. The candidate's generation change happens before the visible pass and is included in the overall task metrics. The fixed route showed a small task-time saving and comparable presentation intervals.

The separate reverse-order filmstrip `1795514871166` found no stale fill among 55 current and 60 candidate tile frames with presentation feedback and a usable locator. Both modes also matched first and following frame-callback samples and the settled control. The far-jump guard `1795514925637` verified that the 100th card still had previous paint before a direct jump beyond the original lookahead. Both modes produced the updated fill at the first computed sample after the jump and viewport callback. These checks used isolated Brave on Windows (Chromium 158.0.8127.42) and verified renderer identity, profile cleanup and source seals.

Keep the candidate in research pending coverage of intervening sampling and invalidation in ordinary page callbacks. The local comparison forces the coalesced route and supplies no live estimate of how often the saving would apply. Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --generation-lookahead-pair` for timing, add `--reveal-trace --reverse` for the filmstrip, or add `--generation-jump-control --pilot` for the far jump.

#### Full visible refreshes during scrolling

The phase probe records which signals reached a full viewport pass, how many visible targets that pass sampled or kept, and how much synchronous time went into candidate collection, the authored root color scheme read, signature checks, classification and applying paint. It also times the second collection and sample invalidation when a scroll lookahead and a full refresh land in the same frame. The live report attributes overlap with scroll presentation gaps using the top-frame navigation and renderer thread. Signal counts describe requests combined in one pass. Phase timers include work performed during style reads, and overlap describes timing rather than the effect of a proposed change.

Across 31 usable themed visits in the four preceding live scroll studies, 16 gaps reached 24 ms and only one overlapped a full visible refresh. That 116.7 ms gap contained 56.5 ms of full refresh work in the shorter-lookahead condition. The other gaps should be investigated using their individual traces.

On the local catalogue pilot `1795462204587`, a stylesheet text edit triggered a 29.5 ms pass before the first wheel arrived. It visited 84 targets and kept 67 based on their signatures. The root scheme read and signatures together accounted for 18.1 ms, classification for 5.6 ms, collection for 4.8 ms and paint application for 0.1 ms. No pass used the additional lookahead collection. The browser process exited, but the runner reached its cleanup deadline before seeing the exit and retained the profile. An external check confirmed that the process had exited and the profile was removed separately.

The final local pilot `1795462673837` captured the coalesced route. The stylesheet text edit triggered a 35.3 ms pass with the same 84 targets and 67 signature matches, including 12.5 ms for the second lookahead collection and sample invalidation. First-frame paint and the independent control matched the settled result. Browser and profile cleanup completed.

The two live runs completed 12 anonymous visits in isolated Brave on Windows (Chromium 158.0.8127.42), with matching renderer identities, successful cleanup and identical start and end source seals. The early runs armed when the storefront was scrollable and the theme active. The later runs armed after the five-second loading checkpoint and renderer identity verification.

| Amazon.es scroll measurement | Early, 1.38–1.85 s after navigation | Later, 5.10–6.21 s after navigation |
| --- | ---: | ---: |
| Usable visits | 4 | 8 |
| Visits with a full refresh in the trace window | 4 | 1 |
| Full refresh passes | 9 | 1 |
| Gaps of at least 24 ms between presented scroll updates | 9 | 2 |
| Such gaps with overlapping full refresh work | 2 | 0 |
| Visits with a full refresh before first wheel arrival after arming | 2 | 0 |

In the early run `1795462540294`, the two overlaps were roughly 9 ms each in 33 ms gaps. Both were associated with root state changes combined with a deferred head script signal. The larger effect was before the first wheel arrived in two visits, where full passes occupied 68.2 and 207.5 ms between arming and the first wheel arrival. The longest early pass took 205.6 ms. Its 398 targets included 116 classified elements, and the classifier consumed 171.1 ms. A pass with similar source signals and 397 targets in another visit took 45.5 ms, including 16.7 ms to classify 114. Collection and invalidation of lookahead samples took 6.9–10.9 ms where it ran during the early traces.

In the later run `1795462379968`, the two largest gaps (150 and 158 ms) had no full-refresh overlap. The one recorded pass ran outside a qualifying gap and took 262.1 ms, including 103.3 ms in classification, 96.3 ms across the root scheme and signatures, and 47.0 ms in the extra lookahead collection and invalidation. It combined stylesheet text edits with deferred head script signals. None of the ten measured full passes was attributable to head script signals alone. The later and earlier visits loaded different storefront states. These timings give attribution within each trace. They do not estimate the effect of delaying or skipping work.

The next renderer experiment should split classification time by operation and overlap it with Blink style and layout on the same trace. Start with the two early passes that visited nearly the same number of targets and took very different amounts of time. Keep the current refresh policy and second collection while measuring. The scan's 47 ms result is a concrete case to revisit if it recurs on a route with visible delay. The measured cost of applying paint was below 1 ms per pass in these traces.

Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --full-refresh-study --live` for the early window. Add `--live-loading` for the later window. Replace `--live` with `--pilot` for the controlled local trace. Live results retain timings and cause labels without raw traces or page contents. The harness now requests a graceful close from the owned browser connection before the existing bounded process-exit fallback. It still verifies process exit and profile removal separately. The parent-disconnect check `1795462646891-f58023df` confirmed from outside the runner that the owned processes exited and the profile was removed after its supervisor was terminated. [Chrome DevTools Protocol Browser.close](https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-close)

#### Which operations dominate classification before the first scroll?

The classification probe partitions calls to `inspect()` inside full viewport refreshes. It times authored style snapshots, transitions, artwork and glyph handling, backdrop and contrast work, edges and generated layers, and the final declarations. Each interval is compared with the union of `UpdateLayoutTree` and `Layout` events and with `MinorGC` and `MajorGC` events on the same renderer main thread. Time outside those events includes JavaScript, browser API work without a matching trace event, and possible scheduling delays. It cannot be interpreted as JavaScript CPU time.

The first local pilot `1795463020332` exercised a stylesheet edit and captured 17 inspections in 3.1 ms. The stylesheet refresh did contain Blink style and layout events outside the classification intervals. The expected first-visible and settled paint and independent control passed. A synthetic trace cross-check confirmed that a nested layout event counts once, a different thread is excluded, and GC overlap is attributed to the correct interval.

The first live run `1795463030346` completed eight anonymous early-scroll visits in isolated Brave on Windows (Chromium 158.0.8127.42). Six visits captured full refreshes. Across 13 passes and 648 inspection calls, classification took 147.4 ms in total, with 0 ms of traced style/layout overlap and 0.9 ms of GC overlap. Individual passes classified elements in 2.7–34.0 ms. The earlier 171.1 ms outlier did not recur, so its cause remains open. The longest single inspection in this run was 1.3 ms.

Edges and generated layers accounted for 60.2 ms, about 41% of measured classification, followed by image and glyph checks (24.4 ms), authored paint snapshots (16.5 ms) and artwork and backing checks (15.7 ms). The largest single pass spent 14.7 ms on edges and generated layers. These measurements cover only classification within full visible refreshes during the early scroll window. They do not represent all startup or offscreen classification.

The second live run `1795463171293` split the edge and generated-layer block. Four of eight visits contained full passes. The seven passes classified 543 elements for 125.8 ms, with zero overlap with the selected style/layout and GC events. The largest classification took 36.2 ms and the longest single inspection took 3.1 ms. Both live runs matched renderer identities, removed every temporary profile and retained equal source and fixture seals.

| Operation in the second run | Total across seven passes | Maximum in one pass |
| --- | ---: | ---: |
| Image and glyph checks | 19.8 ms | 8.8 ms |
| Artwork and control details | 19.3 ms | 5.1 ms |
| Authored paint snapshot | 13.5 ms | 3.5 ms |
| Authored frame | 9.8 ms | 2.5 ms |
| Label and field frames | 9.2 ms | 2.9 ms |
| Artwork and backing | 9.1 ms | 2.3 ms |
| Separators and control glyphs | 8.6 ms | 2.1 ms |

Across both live runs, the 20 full passes took 923.0 ms in total. They visited 5,942 targets and kept 4,751 based on their signatures. The root scheme and signature reads took 439.2 ms, classification took 273.2 ms, and paint application took 3.4 ms. Whole-pass work remains the higher-value target if a controlled case can identify a redundant refresh and preserve the first visible frame. The detailed repeat gives no single classifier operation a large enough observed ceiling to motivate a production experiment on its own. A recurrence of the earlier outlier should retain both wall and main-thread CPU timing before attributing it to one operation.

The final local run `1795463278727` completed all 16 fixed catalogue trials, including the unthemed and no-edit controls. The four themed edits each classified 17 elements in 2.1–4.0 ms. First and following reveal samples matched settled paint in every trial. These checks compare computed paint at frame callbacks. Cleanup and source seals passed.

Reproduce locally with `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --classification-study --pilot`. Omit `--pilot` for the fixed catalogue controls. Use `--live` for the eight anonymous early-scroll visits. Live reports store aggregate timings and the timing breakdown of the slowest inspection per pass, with no element identifiers, page contents or raw traces.

#### Can consecutive pre-paint refreshes share one microtask checkpoint?

The animation-frame path already merges pending full viewport requests. Root and stylesheet attribute changes can also request a full pass in a pre-paint microtask so a reveal inside a page animation callback receives the theme in that frame. The proposed change adds one microtask hop to that pre-paint path only when a full resample is already pending. This may absorb another observer delivery that is queued behind the first paint callback. A paint in another checkpoint falls outside this candidate.

The fixed 300-card catalogue changes a root class in a page animation callback, then replaces that class in a queued microtask. The final class recolors the tiles and reveals a fixed notice. Both modes use the same content and wait for the renderer queues to drain before the edit. A V8 trace verifies that the two stock passes occur in one `RunMicrotasks` interval. The candidate must make one pass and match the notice, the changed tile and the independent control at the next frame callback and after all queued work. A separate filmstrip run matches notice pixels to Chromium compositor presentation feedback. [V8 microtask trace implementation](https://chromium.googlesource.com/v8/v8.git/+/refs/heads/lkgr/src/execution/microtask-queue.cc)

The live audit stamps stock full passes and reads only the same-document main thread's user timing and microtask events for the first five seconds. It counts earlier full passes in a checkpoint with multiple pre-paint full passes as an upper bound on candidate work. The bound still includes any passes whose paint could be read by page code before the next observer delivery. Full passes ending after the cutoff are outside the measurement. The initial broad trace `1795513523068` exceeded the 48 MiB cap in all six visits. The reduced trace uses two categories and stores only aggregate results for the page.

| Median over four fixed-catalogue timing pairs | Stock | Extra pre-paint microtask |
| --- | ---: | ---: |
| Full pre-paint passes | 2 | 1 |
| Total time inside the full visible passes | 26.6 ms | 13.5 ms |
| Main-thread task time through the first sampled state | 34.8 ms | 22.4 ms |
| Main-thread task time through queue drain | 160.1 ms | 147.2 ms |

The timing run `1795513656077` used four adjacent pairs with alternating order and no filmstrip. All four pairs saved main-thread work through the first sample. Three saved work through drain. The reverse-order filmstrip `1795513664475` verified the same reduction in pass count. All 27 compositor-matched notice frames showed the settled color across its eight trials. The affected tile, notice geometry and independent control matched at the first sample and after drain. The previous dense-lookahead filmstrip entry point also passed its two-trial pilot after the shared pixel helper gained a fixed notice target.

The final live audit `1795513603650` completed six anonymous Amazon.es visits on isolated Brave in Windows (Chromium 158.0.8127.42). It recorded 80 full passes occupying a total of 3,451 ms across the visits. Sixty-eight ran from an animation-frame callback. All 12 microtask passes mapped to V8 checkpoints, and each used a distinct checkpoint in its visit. The same-checkpoint candidate therefore had zero live opportunities in this sample. All measured visits and scored local runs verified renderer identity, cleanup and source seals.

Keep the extra microtask in research. It eliminates one pass on the constructed sequence. The larger observed workload is the animation-frame route, which already merges requests pending before the callback. A further whole-pass experiment needs a repeatable invalidation that can be omitted while preserving the first visible paint and intervening page state.

Run `node --experimental-websocket tools/research/refresh-coalescing.mjs` for the fixed timing comparison, add `--reverse --pixels` for a separate filmstrip, or use `--live` for the six-visit Amazon audit.

#### What triggers full refreshes during Amazon startup?

The cause audit counts requests per full visible pass. It attributes a fired debounce timer to the deferred requests that started it and includes absorbed deferred requests when an immediate signal consumes them. A pass with multiple cause types is counted once under mixed. The paint counter records elements whose installed Simulated Native rule changed or was removed during the visible pass. Geometry, offscreen state, authored paints without an override and future invalidations are outside that counter.

Six anonymous Amazon.es visits in Brave on Windows (Chromium 158.0.8127.42), report `1795513947079`, captured 70 full passes ending in the first five seconds. They spent 3,260 ms in total across the visits. All runs matched renderer identity and source seals and removed their isolated profiles.

| Cause in the visible pass | Passes | Time across visits | Passes with no paint-rule change |
| --- | ---: | ---: | ---: |
| Mixed | 42 | 1,596.1 ms | 1 |
| Head script activity only | 12 | 1,092.4 ms | 2 |
| Other head structure only | 4 | 233.7 ms | 1 |
| Stylesheet load only | 6 | 165.0 ms | 4 |
| Stylesheet text only | 4 | 142.0 ms | 0 |
| Stylesheet added outside head only | 2 | 30.5 ms | 0 |

Script-only passes occurred in every visit and consumed 127.7–275.6 ms per visit. Ten of 12 changed an installed paint rule, and the two with the same rules consumed 275.6 ms in one visit. The four unchanged-rule stylesheet-load passes consumed 93.9 ms across six visits. Treat these totals as upper bounds on work associated with the trigger. A cause label records what asked for the pass and does not identify what changed the underlying page state.

The fixed catalogue control `1795514058235` confirms the previously documented head-script dependency on a tile fill. Inserting a nonexecuting script activates an authored `:has()` selector. With the current debounce, the tile changes from RGB (45, 50, 54) to RGB (173, 187, 146). The research copy that suppresses the head-script refresh retains RGB (45, 50, 54) after its queues drain. The unrelated script control retains the correct color in both modes. Geometry and the independent control agree throughout. Broad suppression remains unsuitable. A future proposal needs a source-dependency proof that includes relational selectors and CSSOM changes.

Run `node --experimental-websocket tools/research/refresh-coalescing.mjs --live` for the attribution and use `--head-script-control` for the four local controls.

#### Can the renderer read the stylesheets it would need to rule out a head dependency?

The visibility audit checks whether `cssRules` can be read from enabled top-level source sheets in the document and connected shadow roots known to the renderer. It includes adopted source sheets, deduplicates shared sheets, and excludes the renderer's own sheets. It counts opaque sheets with matching sheet-level media separately. The audit runs immediately after a full visible pass with only head-script causes, with its time recorded separately from the pass. It retains counts, with no selectors, CSS payloads or asset identifiers. No page or extension behavior depends on the result. [CSSOM stylesheet access rules](https://drafts.csswg.org/cssom/#dom-cssstylesheet-cssrules)

An opaque, enabled sheet with matching media is enough to rule out a general proof based on available CSSOM. An all-readable result would require additional checks for imports, nested rules, unobserved roots and CSSOM changes before it could establish that a script is irrelevant. The top-level inventory measures only this access prerequisite.

Six fresh anonymous visits in isolated Brave on Windows (Chromium 158.0.8127.42), report `1795514253540`, captured 85 full refreshes in the first five seconds. The 18 script-only passes took 1,467.3 ms across the visits, and 16 changed installed paint rules. At every script-only pass the page had eight enabled source stylesheets with matching media that threw `SecurityError` when reading `cssRules`. There were 16–27 readable sheets per pass. The inventory took a median of 0.15 ms, a maximum of 1.2 ms and hit no limits. All six visits verified renderer identity, cleanup and source seals.

The local report `1795514329383` includes matching readable-sheet and opaque-sheet dependency controls. The opaque CSS was served from a separate loopback origin. It applied a 7 px border radius to the independent control and changed the tile through a `:has()` rule after an inert head script was inserted. The current renderer refreshed the tile to RGB (173, 187, 146) in both dependency controls. Suppressing the refresh left RGB (45, 50, 54) in both. In the unrelated script control, both modes preserved tile paint and geometry.

An access-based guard would have had zero eligible passes in this sample. Keep the existing refresh policy for these changes. Run `node --experimental-websocket tools/research/refresh-coalescing.mjs --live --sheet-visibility` for the audit and replace `--live` with `--head-script-control` for all six local controls.

#### Earlier stylesheet inspection and inventory

The current full visible pass exposes the source sheet state, visits every visible candidate and compares full signatures. The fixed narrow stream spent 582 ms in signatures and 11 ms classifying elements across the measured paths. Accelerating only known mismatches barely changed broad-stream browser task time (3,910 → 3,870 ms, within repeat variation). A potentially larger saving is to avoid initiating a redundant full pass. This needs evidence about the stylesheet *and all other reasons coalesced into the same pass*. In the two detailed earlier Amazon startup profiles, passes attributed solely to stylesheet text occupied 75 and 264 ms. Those totals include necessary work and are descriptive ceilings for eliminating those sole-cause full calls in those runs. [Fixed benchmark and startup causes](PERFORMANCE-NEXT-STEPS.md#full-pass-signature-shortcut-on-a-fixed-stylesheet-workload)

An audit of the older `c3-rule-scope-probe.mjs` found two measurement defects. It recurses on `rule.cssRules` before collecting the rule's own selector. A normal style rule can expose an empty child list, and a nested style rule can contain its own declarations as well as children. It also starts reading at the previous rule count, missing replacements at the same length and removals. Its zero affected counts cannot establish that a sheet change had no effect. Dark Reader keeps serialized rule keys and tracks grouping context and deletions when modifying stylesheets. That is a useful precedent for the research inventory. Its caches do not establish that our contextual repairs can skip an element. [CSS Nesting CSSOM](https://drafts.csswg.org/css-nesting-1/#cssom) · [Dark Reader stylesheet modifier](https://github.com/darkreader/darkreader/blob/main/src/inject/dynamic-theme/stylesheet-modifier.ts)

The corrected research probe compares ordered top-level CSSOM serializations including nested content, records style rules with their own declarations/children, distinguishes first observation from replacement, and labels multiple records delivered in the same observer batch. Two isolated controls each detected six expected states, including a same-length replacement, append, removal, comment-only equality and a nested rule. Both subsequent anonymous Amazon visits returned a complete 39-node page without the expected storefront navigation. No storefront rule distribution or new live timing was obtained. Both profiles were removed and start/end source seals matched (`amazon-first-sheet-inventory-1795111786866`). Equal observed rules alone cannot prove unchanged paint. Sheet ordering, enabling, media, imports, intervening CSSOM changes, relational selectors on the style element and unrelated coalesced causes still matter. Keep full processing for uncertain cases. Only count a possible saving after isolating the affected pass and testing the first frame of a real reveal.

### Persistent artwork verification on repeat visits

The prototype runs the renderer's real static-artwork verification on 32 distinct synthetic SVGs with 320 paths each. It first reads the bytes using the renderer's existing resource path, then matches media type and a SHA-256 digest against the persisted verification result. It stores the verification result without image bytes or page content. For this experiment, a scope qualifies after two visits with at least 8 ms spent on verification. The threshold is specific to the workload. The single small-image control spends 0.1–0.2 ms on verification and creates no entries.

The comparison alternates two policies across six pairs in each run. Both start with a warm browser HTTP cache, and the local server saw zero artwork requests during all scored visits. The order is reversed on the repeat, which also verifies a different renderer instance on every navigation. Measurements start after the fixture and theme are ready and include resource reads, lookup, hashing and verification. They describe serialized verification of the full image batch, which in the actual renderer can be queued behind visible paint.

| Median per 32-image batch | First run | Reverse order |
| --- | ---: | ---: |
| Warm HTTP cache with fresh artwork verification | 78.8 ms | 77.9 ms |
| Warm HTTP cache with persistent verification | 30.5 ms | 27.2 ms |
| Fresh artwork verification portion | 39.6 ms | 38.2 ms |
| Persistent storage lookup and hashing, separate medians added | 1.4 ms | 0.9 ms |

The persistent arm used all 32 records in every scored visit and returned the same results. Its batch duration was lower in all 12 timing pairs. Browser resource-read times also varied between arms. The measured verification portion establishes roughly 38–40 ms of skipped work on this workload. These are local repeat-visit results for this stage rather than page load or scroll timings.

The 32 entries used 3,515 bytes in the path scope and 3,506 in the website scope when each was seeded separately. The extension storage API reported 7,021 bytes in total, with the cheap path at zero. Repeated hits left usage flat. Clearing the website entry preserved the separately seeded path entry. Setting Never cache for the remaining path removed its results and blocked writes on the next two visits. The policy preference is stored separately from the cache bytes. The prototype adds no size limit or eviction. [Chrome extension storage byte accounting](https://developer.chrome.com/docs/extensions/reference/api/storage#property-local)

Replacing one SVG at the same URL after clearing the browser's HTTP cache produced one verification miss and 31 hits. The result matched a fresh verification of the changed content. This tests the cache's byte validation once the browser supplies the changed bytes. Both reports, `1795515575899` and `1795515602887`, completed with matching source and fixture seals and profile cleanup on Windows and isolated Brave (Chromium 158.0.8127.42).

Run `node --experimental-websocket tools/research/persistent-artwork-cache.mjs` and repeat with `--reverse`. The prototype creates a temporary extension copy and exercises scoped storage commands directly. A live or fixed image-bearing page still needs an integrated comparison to determine how much this work delays rendered paint before a production cache and its UI are worthwhile.

#### Does persistent verification make artwork visible sooner?

The integrated fixture uses 32 linked monochrome SVGs and one multicolor preservation control. The monochrome assets retain the geometry and paint of the verified static artwork fixture, with additional off-canvas paths to exercise the verifier at a fixed cost. The test copy routes the renderer's real asynchronous verification queue through a scope-local result store, keyed by current media type and image-byte digest. A seed navigation fills the store after its paint checks. All subsequent test routes have a warm HTTP cache, and the two policies alternate on the same browser and viewport. The test verifies the initialized renderer and a fresh renderer instance on each visit.

| Document-start to first matching frame callback | First run, fresh → persisted | Reverse order, fresh → persisted |
| --- | ---: | ---: |
| Dark canvas active | 76.3 → 78.8 ms | 74.6 → 77.7 ms |
| First logo has its themed filter | 248.1 → 246.4 ms | 257.9 → 258.4 ms |
| All 32 logos have their themed filter | 450.5 → 407.1 ms | 447.3 → 437.4 ms |

Timing reports `1795515913723` and `1795515931672` ran six pairs each without filmstrip recording. All-logo computation completed sooner in 11 of the 12 pairs, with median paired gains of 51.4 and 28.7 ms. Persisted runs reused all 33 verification results and skipped about 38 ms of verification per visit while using 3,581 stored bytes. No scored visit made an artwork request to the fixture server.

Separate filmstrips `1795516012307` and `1795516024389` matched 196 themed screenshot samples to compositor presentation feedback. The first captured presented frame with all sampled logo pixels correct arrived earlier in four of six pairs, with a median paired gain of 26.9 ms and large variation. The first correct logo arrived earlier in one of six filmstrip pairs. These timelines measure the first classifiable captured presentation. All scored visits, including the timing runs, matched settled screenshot pixels, computed filter and backing, and element geometry. The multicolor image kept its authored inks.

These results establish a small repeat-visit advantage for completing a synthetic logo-heavy page. Startup canvas and first-logo gains remain unestablished. A production decision requires coverage and a repeat-visit benefit on realistic pages with qualifying artwork. Reproduce with `node --experimental-websocket tools/research/persistent-artwork-paint.mjs`, repeat with `--reverse`, and use `--filmstrip` separately for pixel timing. All scored runs verified source seals and browser cleanup on Windows with isolated Brave (Chromium 158.0.8127.42).

#### Automatic admission on realistic pages

Automatic now counts only verification time that produces a reusable result. A 32-image negative control spent 56.8 and 47.8 ms verifying unsupported artwork on two visits. It created zero cache bytes. The qualifying control still stored its results and hit all 32 records in every scored warm visit. The changed-byte, scope clearing and Never cache controls also passed in report `1795516550380`.

The public-page audit observes actual calls to the same renderer verifier. It records aggregate counts and timing around five seconds after navigation, and samples again one second after jumping to the footer on the two project sites. It excludes cross-origin results from the candidate's reuse total and saves no cache data or page contents. All six anonymous visits in `1795516612848` verified the themed renderer and cleanup in isolated Brave on Windows (Chromium 158.0.8127.42).

| Page, two visits each | Reusable results per visit | Time spent producing those results |
| --- | ---: | ---: |
| Amazon.es homepage | 0 | 0 ms in both visits |
| Gradle Plugin Portal | 3 | 2.3 and 2.1 ms |
| JitPack | 2 | 6.0 and 8.0 ms |

The footer checkpoints added no verification calls. None of the pages met the prototype's two-visit 8 ms admission rule. These timings bound the verification work the current same-origin cache can reuse on the observed routes. They do not cover other image processing or later page interactions. For Amazon startup, this cache has no measured opportunity. The updated integrated fixture also passed its warm reload and settled paint checks in `1795516669655`. [Gradle Plugin Portal](https://plugins.gradle.org/) · [JitPack](https://jitpack.io/)

Reproduce with `node --experimental-websocket tools/research/persistent-artwork-paint.mjs --live-coverage`. Run `node --experimental-websocket tools/research/persistent-artwork-cache.mjs` for the Automatic controls. Keep the cache in research until a realistic repeated workload qualifies.

#### Image paths beyond static artwork verification

The broader audit wraps the renderer's existing image and signature helpers in an isolated copy. It samples the first five seconds, then uses a physical 780 px wheel gesture and waits 750 ms for nearby work. Reports contain only timing and counts. Async totals are elapsed across separate calls and can overlap other work. Inclusive synchronous timers also overlap when one helper calls another. Use the values to rank leads rather than adding them into a load-time estimate.

Report `1795516930566` completed two anonymous visits each to the Amazon.es homepage, Amazon.es search results and BOOTH in isolated Brave on Windows (Chromium 158.0.8127.42). Runtime identity, source seals and cleanup matched. The local Amazon image-label fixture exercised the thumbnail and paint paths in report `1795516924070`.

| Page | Work in the first five seconds |
| --- | --- |
| Amazon.es homepage | Four successful overlay thumbnails per visit. Image-label paint consumed 181.6–210.8 ms. Source signatures consumed 564.8–585.4 ms. |
| Amazon.es search results | No image-label paint. Each visit attempted two CSS background samples with no result. Source signatures consumed 622.7–689.6 ms. |
| BOOTH homepage | 123–139 artwork pixel reads, including 58–63 successful reads. Reads occupied 76.8–96.9 ms. Source signatures consumed 235.6–421.3 ms. |

The Amazon homepage wheel gesture added two completed thumbnails per visit. The exact-color reuse audit `1795517024476` found 18 and 26 repeated pure color decisions through the scroll checkpoint. Repeating those calculations accounted for just 0.8 and 0.6 ms. The ink snapshot audit `1795517079962` matched all 42 eligible authored-ink reads across two visits. Reads in the narrowly equivalent sheet-disabled path consumed 0.1 and 0.7 ms respectively, while the broader source ink helper took 252–331 ms inclusively through the scroll. That broader path includes exposing source styles and resolving inherited ink. Persisting the color decision does not avoid that work.

Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --live` for the three-page comparison. Add `--label-reuse` or `--ink-snapshot` for the narrower Amazon audit. Omit `--live` to verify the probes on the local Amazon image-label fixture.

#### Persistent thumbnails for the cross-origin fallback

The overlay path first tries to sample the image element as actually displayed. The research cache is limited to the existing fallback that reads image bytes through CORS and decodes those bytes. It keeps that same resource read and verifies a digest of the actual bytes, media type and thumbnail dimensions. It stores exact RGBA data. Crop geometry, inherited ink, destination styles and contrast decisions still come from the current document.

The digest-only audit `1795517332527` compared two visits per route without saving live images. Four Amazon.es homepage thumbnails on the second visit matched the first visit byte for byte at the same dimensions. Their aggregate elapsed decode time was 275.5 ms after the existing resource reads. This includes asynchronous waits and cannot establish main-thread savings. Amazon search and BOOTH did not use this fallback in the sampled windows. The report stores aggregate counts, with no asset URLs, digests or live screenshots. Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --live --thumbnail-bytes` to reproduce.

The controlled experiment serves the Amazon image-label fixture and its original JPEG on separate loopback origins. The original image remains a regular cross-origin img. The renderer reads the bytes via the same credential-free CORS fallback used for live images. Across six pairs per order in reports `1795517218045` and `1795517292258`, the median post-fetch stage fell from 8.2–9.8 ms to 1.8–1.9 ms. The stored thumbnail used 30,866 bytes. The changed-image control replaced bytes at the same URL, refreshed the browser HTTP cache, missed the saved thumbnail, and matched the fresh decoded result.

Thumbnail bytes, computed paint, and geometry matched in every completed comparison. The early pixel guard captured variability in photographs on cold versus warm visits and on a warm stock repeat. It now scores differences outside the photographic cards separately and checks exact thumbnail bytes. The two scored runs showed identical settled screenshot pixels. A future claim about live paint timing needs a controlled presentation comparison.

The first live cache experiment `1795517555407` populated 123,230 bytes in one temporary Amazon.es browser profile. It hit nine of 16 thumbnail inputs across four warm visits. None of the four adjacent baseline visits had an identical batch of thumbnail inputs to its warm counterpart. Batch completion timings from those pairs are descriptive only. The browser and its cache were removed when the experiment finished.

The reverse-order run `1795517629873` stored 161,195 bytes and hit 12 of 14 warm inputs. Scoring only cache hits that had identical bytes, media type and dimensions on the paired fresh visit produced nine matched image comparisons. Median elapsed post-fetch work was 99.6 ms fresh and 2.9 ms warm, with eight of nine faster. Those timings can include scheduling waits around asynchronous decode. The only pair with the same entire batch completed its last thumbnail later in the warm visit (713.2 versus 644.7 ms from navigation), even though its cumulative post-fetch work fell from 226.6 to 66.0 ms. Page-loading, first-paint and scroll improvements remain unverified. The final local multi-entry implementation passed the unchanged-byte and same-URL replacement controls in `1795517701584`.

Run `node --experimental-websocket tools/research/persistent-overlay-thumbnails.mjs` on the fixed fixture. Use `--amazon` for the anonymous storefront on a disposable profile, and add `--reverse` to switch pair order. Live reports only retain timing, storage size, and match counts. These results favor comparing actual thumbnail readiness by verified input before considering a user-facing cache. The separate signature and authored-style costs remain greater opportunities for general page speed.

The applied-label probe in `1795519491680` pairs cache hits with fresh labels when the image bytes and dimensions, sampled colors and weights, and generated label declarations agree. It skips keys with multiple possible matches in a visit. The timer measures when the renderer installs the first fallback and first sampled rules. It does not measure when a browser frame presents them. All 20 matched Amazon labels had a fallback backing in both arms. The cache shortened the interval between rules for 10 labels. Three of four visit pairs reached the sampled rules later from navigation with the warm cache. The complete thumbnail sets differed in all four pairs, so per-label matches do not control for other page work.

The reverse-order run `1795519638951` yielded ten label matches in three of four pairs before the shutdown check reported incomplete cleanup. An external process check subsequently verified the isolated browser had exited and the temporary profile was removed. Eight of the ten fallback intervals were shorter with the cache, concentrated in two visit pairs, while the third pair was slower. The overall comparison does not establish a reliable reduction in the fallback interval or in navigation-to-sampled-rule time.

The local JPEG comparison caught an identical photograph-only variation on both a cached and an uncached visit. The 12 pixels initially labeled as outside the cards were all in row 134, which overlaps the rasterized top edge at CSS y=134.4375. The check now tests pixel-area intersection with the same DOM bounds. It still compares exact decoded thumbnail bytes, computed paint, layout and pixels wholly outside the cards. The 16-visit local run `1795519808441` passed, including the changed-byte cache miss at the same resource URL and the comparison with its fresh result.

The early-read variant starts the extension storage read alongside the first eligible CORS request. It still hashes the current response before using a stored thumbnail. With 65 ms of injected latency in both the resource and storage stages, the controlled local run `1795521542632` reduced median wait after fetching from 79.6 ms to zero and shortened the median paired time to the decoded thumbnail by 79.0 ms. The ordinary local run `1795521562055` reduced that median wait from 0.3 ms to zero, with essentially equal label fallback intervals. Both runs checked exact bytes, paint, geometry, and the changed-byte miss at the same URL.

The Amazon comparison `1795521573127` matched seven image inputs that hit in both arms. Starting early reduced median storage wait from 2.1 ms to zero and median paired work after the fetch by 1.3 ms. Among 14 matched labels, four got their sampled rule sooner from navigation and four spent less time using the fallback rule. Only one visit pair had the same full thumbnail set. The experiment confirms the storage overlap and leaves a useful storefront or page-loading gain unverified. Run `node --experimental-websocket tools/research/persistent-overlay-thumbnails.mjs --prefetch` locally, add `--injected-latency` for the positive control or `--amazon` for the live comparison.

#### Reusing a signature from earlier in the same inspection

When a recorded signature differs, the renderer classifies the element and computes a new signature for the next refresh. The audit retains the first newly computed signature for comparison while the current second read still runs. It counts identical values, changes to the associated label image, and results for elements outside native controls and visible open shadow roots. This is an attribution check with the current renderer behavior.

All 758 repeated signatures in the startup samples agreed in report `1795517827808`, including 738 under the narrower ordinary-element guard. On the two Amazon search visits, the repeated reads accounted for 14.1 and 21.6 ms of startup wall time. The narrower guard would cover 11.3 and 18.8 ms. Through the wheel checkpoint, the total rose to 17.0 and 24.7 ms. The Amazon home visits spent 7.7–8.5 ms in startup and 9.4–10.0 ms through the wheel checkpoint. BOOTH spent 5.6–8.4 ms. The local authored stylesheet edit in `1795517951261` exercised and matched the two reads. These totals describe the available work before a proof of equivalence. Overlay label association and shadow registration remain dependencies, so the evidence supports a narrower ceiling than the full signature totals.

Reproduce with `node --experimental-websocket tools/research/cache-work-coverage.mjs --live --signature-replay`. Omit `--live` for the stylesheet-edit control.

#### Repeated denied canvas reads on BOOTH

The pixel audit `1795517958404` compared complete same-element samples with matching source and dimensions, plus separate same-source comparisons across elements. Through the wheel checkpoint, BOOTH performed 60 and 97 repeated denied reads in two visits. Those calls occupied 31.7 and 59.1 ms inclusively. The same visits repeated 18 and 27 readable results byte for byte. The first read can include synchronous decoding and browser scheduling delays. The audit's equality checks only establish what repeated in the sampled documents. Amazon homepage had no repeated image-element read in either measured visit.

The research candidate remembers an actual canvas `SecurityError` for that element and loaded HTTP(S) source when the image has no CORS attribute. It discards the entry on a captured load or when the renderer is deactivated, and keeps the original credential-free CORS resource fallback. The fixed test switched the same URL from no-CORS to anonymous CORS and back. The first image state stayed tainted, the second yielded pixels, and the third was tainted again. A real load removed the stored denial. On 100 repeated probes of the fixed tainted image, time fell from 3.9 to 1.4 ms (`1795518201342`). [Fetch response tainting](https://fetch.spec.whatwg.org/#concept-request-response-tainting)

The two live comparisons `1795518090105` and `1795518121949` skipped 40 and 60 denied BOOTH reads. The size and timing of the readable-image work varied between visits. Total measured canvas time moved in opposite directions across the two comparisons, and Amazon recorded no hits. The result is a reliable reduction in denied calls on BOOTH with a small controlled timing gain. Keep the change in research absent a larger demonstrated benefit.

Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --live --pixel-reuse` for repeat counts, use `--denial-reuse` for the candidate and add `--reverse` to reverse order. Run `--denial-reuse` without `--live` for the reload and repeated work controls.

#### Cross-visit reuse of calculated paint

The audit compares the first classified result for each element in each startup sampling path across two visits to the same route. It matches a digest of the current source signature or a cheaper key based on local attributes and computed ink. It compares the resulting declarations, including generated layers and transition state, and refuses to predict from prior keys with conflicting results. Timing accumulates over matched calls inside the classifier and includes any reads it triggers. The audit still runs the classifier on every observation and writes only aggregate results.

The first anonymous Brave run, `1795518404787`, saw equal outputs for all existing-signature matches, while the cheaper key gave four wrong predictions on Amazon.es home, three on Amazon.es search and one on BOOTH. A repeat in isolated Brave on Windows (Chromium 158.0.8127.42, `1795518704198`) found three wrong predictions on Amazon even with the existing signature:

| Page | Return-visit observations | Same output with existing signature | Different output with existing signature | Classifier time on the same-output calls |
| --- | ---: | ---: | ---: | ---: |
| Amazon.es homepage | 2,687 | 1,680 | 2 | 371.6 ms |
| Amazon.es search results | 1,146 | 1,085 | 1 | 160.9 ms |
| BOOTH homepage | 1,546 | 1,428 | 0 | 169.1 ms |

The unchanged local image-label fixture matched all 40 observations. In a separate local control, adding `aria-disabled` to a text element's ancestor changed the themed ink while keeping its sampled signature. This produced two wrong predictions across the full and idle paths. Adding a disabled-ancestor check eliminated both local errors and left all three live Amazon errors in place. Their causes were not isolated. These controls rule out general replay with either tested signature. See `1795518585763` for the local comparison.

Collecting source signatures across the startup window still took 935.6 ms on the homepage repeat, 563.8 ms on search and 270.4 ms on BOOTH. The matched classifier times do not measure page speed or the cost of checking a cache before classification. Investigate a narrow calculation whose inputs can be validated cheaply on the current document. Check its output on changed ancestors and paint layers before trying to skip that calculation. Use `node --experimental-websocket tools/research/cache-work-coverage.mjs --style-revisit` for the local controls and add `--live` for the public pages.

The property-level audit `1795518876699` reproduced two stale homepage predictions, both in `background-color` during idle classification. Search and BOOTH had no complete-signature discrepancies in that repeat. BOOTH had a transition discrepancy with the shorter key. The local disabled-ancestor control reproduced its two `color` discrepancies in `1795518847534`. The reports contain declaration property names and counts, with no values or live selectors.

The same audit checks three calculations with explicit inputs: `readableColor`, `perceptualHeadingColor` and `chromiumBackdropShadow`. The sum of their inclusive timers was 6.8 ms on the return to the Amazon homepage, 6.6 ms on search and 5.4 ms on BOOTH. Prior-visit keys covered first calculations totaling only 0.6, 0.2 and 0.9 ms respectively. Even eliminating all measured calls would save little, and much of this reuse is available within a single document. These are accumulated instrumented timings over the startup window, with no persistent storage or cache lookup activated.

The six-visit Amazon homepage run `1795519147478` compared each visit with the previous one. Across the five comparisons, 18 equal-signature observations produced different paint. All 18 changed the image-label rules and the resulting background color. Six also changed text color. None introduced an unseen initial surface, card surface, artwork backing, icon mask, separator rule or expander rule for that prior result. Image-label classification can depend on the pixels underneath the label, the label crop and whether the image has decoded. This comparison identifies the differing rule but does not establish which of its inputs changed. Preserve live label association and classification when experimenting with reusable thumbnail data.

Add `--repeat-home` to the live style revisit command to run the six-visit comparison. The audit freezes collection before exporting the observations in bounded batches. The local disabled-ancestor and unchanged-image controls passed with that reader in `1795519124942`.

The overlay-input audit `1795519327483` found 13 stale existing-signature predictions in another six Amazon homepage visits. Of these, six changed from pending thumbnail to sampled, four from sampled to pending, and two from sampled to outside the sampling area. All 12 changed the label's measured color input and final rule. The associated image source and resolved contrast policy still matched. The crop data were present on the sampled side only in these comparisons, so the result does not establish changes in crop geometry. One other mismatch had no change in the recorded inputs. The local fixture exercised both pending and sampled labels in `1795519305409`. This instrumentation compares hashes in temporary memory and reports counts and fixed diagnostic state names.

#### Style signature cost by read phase

The audit `1795519962653` separates signature timings by full or idle path and cache check or save, then attributes time to individual reads. Across two anonymous visits per page, the first five seconds had these aggregate durations:

| Page | Element computed styles | Geometry | Derived backdrop | Generated pseudo properties |
| --- | ---: | ---: | ---: | ---: |
| Amazon.es homepage | 263–284 ms | 203–216 ms | 109–114 ms | 15–18 ms |
| Amazon.es search results | 174–197 ms | 261–265 ms | 54–56 ms | 20–21 ms |
| BOOTH homepage | 72–83 ms | 47–61 ms | 34–41 ms | 12–13 ms |

The geometry column can include browser work flushed by the first read. In `1795520088461`, the first idle check per batch accounted for 150.3 of 158.7 ms charged to geometry on Amazon home, 105.1 of 105.6 ms on search, and 51.2 of 54.7 ms on BOOTH. Moving the geometry read after computed styles dropped those idle geometry totals to 10.0, 1.0 and 4.0 ms. At the same time the first idle check's element-style read grew from 17.4 to 225.1 ms on Amazon home, from 2.5 to 66.8 ms on search and from 3.7 to 89.5 ms on BOOTH. The visits sampled different content and batch counts. These measurements support attribution to the batch's first style-dependent read and give no controlled evidence of a page speedup from reordering it.

The local comparison `1795520077239` checked both orders against a generated-border change and an unchanged sibling. Both reached the same computed paint. Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --signature-phases` to get the breakdown and add `--live` for Amazon and BOOTH. Add `--geometry-order` to compare both read orders.

The separate backdrop comparison `1795520171917` keeps both original caches. On a signature-cache miss it checks whether the paint cache already contains the same projected backdrop. Equal values accounted for 28.6–28.7 ms of startup reads on Amazon home, 11.9–15.4 ms on search and 12.3–14.5 ms on BOOTH. Most of that work was saving a signature after classification. Only two of the observed signature checks had an available paint-cache value. The caches disagreed on 146 idle saves across the two homepage visits and on 17 idle saves across the search visits. No differences were observed in the full path or on BOOTH. These observations rule out unconditional sharing, and the timed matches are a ceiling before any validation or dependent cache work. Add `--signature-backdrop` for this audit. The local generated-frame control passed in `1795520165830`.

#### Which saved signatures pay back

The usage audit `1795520323270` instruments the current maps without changing admission or equality. It records each first save for an element in the current map separately from replacement saves. A hit on the first check avoided a classification. An unread entry may still help after the checkpoint, unless it was replaced or invalidated first.

| Page | First idle saves | Hit at first check | Miss at first check | Unread at five seconds |
| --- | ---: | ---: | ---: | ---: |
| Amazon.es homepage, two visits | 2,419 / 2,608 | 2,078 / 2,337 | 341 / 271 | 0 / 0 |
| Amazon.es search, two visits | 677 / 358 | 290 / 19 | 67 / 71 | 320 / 268 |
| BOOTH homepage, two visits | 1,455 / 1,454 | 1,363 / 544 | 91 / 62 | 1 / 848 |

Every first idle save on the measured Amazon home visits was checked within five seconds. Skipping first saves would remove the cache's ability to skip inspection for thousands of these elements the first time they were checked. Search and BOOTH showed substantially different usage between visits. Unread first idle saves took around 17–18 ms on search and 0–53 ms on BOOTH. The wheel checkpoint led to 242 additional first-save hits on the second search visit, though some of those saves happened after the startup snapshot. These observations give little support to a blanket delay in signature admission. Add `--signature-use` to the cache-work command. In the local generated-frame control `1795520317166`, the authored edit produced two misses and five hits, including the unchanged control.

The compact builder reads `::before` and `::after` content once each and appends the same fields directly to the signature array. It does not change admission, cache keys, batch size or marker handling. The fixed 300-card catalogue finishes seven document scans with alternating authored pseudo-border changes and an unchanged control. Each scored visit finished 665 batches with 9,492 hits and 1,050 misses, and compared computed pseudo paint and geometry at every step. The separate dual-read pass compared over 13,000 signatures in each run and found equal strings.

The four matched pairs in `1795520513113` showed a median gain of 62.6 ms over the seven scans. The reverse order in `1795520559415` showed a median loss of 28.6 ms. Initial stock repeats varied by 105 and 175 ms in the two runs. Keep the candidate in research because the gain did not survive pair order or exceed repeat variability. The fixed scans exercise the normal per-batch renderer under synchronous control; the totals do not measure navigation or scroll latency. Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --signature-packing`; add `--reverse` to switch the test order.

The live correctness audit `1795520612127` compared 56,495 signatures through initial load and one wheel gesture per visit across Amazon home, search and BOOTH. All strings matched. The live audit ran both builders and retained the original result, so it establishes observed equivalence and supplies no speed estimate. Add `--live` to reproduce.

#### Wider idle groups

The research variant changes the maximum Simulated Native idle group from 16 to 32. It keeps the same callback deadline checks and signature policy. In the fixed seven-scan catalogue stream, both sizes still produce 9,492 hits and 1,050 misses. All stages agreed on installed rule content for every catalogue element and computed pseudo paint and geometry at the probes. The number of batches fell from 665 to 336. Median paired scan work fell by 247.9 ms in `1795520741437` and 41.9 ms in the reverse run `1795520800236`. Two reverse pairs were slower with groups of 32, and stock repeats varied by 490 ms in that run.

In the anonymous live pilot `1795520824213`, the wider groups reduced idle callback counts on each page in the first five seconds. They increased the number of callbacks longer than 16 ms in each comparison:

| Page | Idle calls, 16 → 32 | Idle calls over 16 ms, 16 → 32 | Browser style recalculation count, 16 → 32 |
| --- | ---: | ---: | ---: |
| Amazon.es homepage | 108 → 40 | 15 → 23 | 564 → 564 |
| Amazon.es search | 53 → 15 | 2 → 8 | 356 → 301 |
| BOOTH homepage | 151 → 103 | 5 → 7 | 654 → 508 |

The largest Amazon search idle callback rose from 39.1 to 101.2 ms. Total browser task time moved in different directions across the live routes, and the wheel observations track animation callbacks rather than compositor presentation. These one-pair-per-route observations describe the tradeoff under differing live workloads.

The inherited-paint control exposed a repeatable correctness failure. In the four-visit reverse-order run `1795520943249`, both runs at 16 agreed and both runs at 32 changed the same inherited label from RGB (215, 86, 105) to RGB (255, 95, 107) in the settled initial state. The disabled and restored states agreed across all four visits. This reproduced the original paint discrepancy from `1795520889917`. That first run also reported a fraction-of-a-pixel geometry difference while restoration was still moving. The repeat waited for motion to end and compared dimensions to a thousandth of a CSS pixel. The larger cap is rejected. Matching paint on the synthetic catalogue alone was insufficient to validate changing which ancestors and descendants are sampled together.

The one-label intervention `1795521092800` traced the source read at the point of classification. With groups of 16, the parent was outside the label's group and retained its themed RGB (255, 95, 107). With groups of 32, both were in the same group and removing the parent's marker exposed RGB (204, 12, 57) to the label. Temporarily restoring just the parent's marker in the wider group reproduced the original sampled ink and initial output. It changed the final restored state of that label after the carousel returned, so it is a diagnostic intervention only. A wider group must preserve the sampling context through the whole document lifecycle.

The live boundary audit `1795521154884` kept stock groups of 16. It paired full consecutive document groups within one sample generation and checked whether a node in the second group had an ancestor, slot or shadow host in the first. The dependency occurred in 427 of 463 pairs on Amazon home, 67 of 85 on search and 120 of 132 on BOOTH. The check consumed up to 3.0 ms per startup window. Only around 8% of the homepage pairs could even pass this one test. Pairs spanning idle callbacks also have scheduling dependencies, and matching the ancestry test does not prove that authored paint or geometry would stay the same. This puts a low ceiling on the usefulness of merging only ancestry-independent pairs.

Use `node --experimental-websocket tools/research/cache-work-coverage.mjs --idle-groups` for the fixed stream, add `--reverse` for the alternate order and add `--live` for the public routes. Use `--group-ancestry` with `--idle-groups` to reproduce the candidate's inherited paint failure.
Add `--group-parent-control` to the local ancestry run for the one-label intervention or `--idle-boundaries` to the live run for the stock-group dependency audit.

#### Reusing the computed-style object within an inspection

The candidate reuses the browser's live computed-style object from the authored snapshot for classification and the immediately following signature save. It reads the properties at their existing points and leaves native-control setup, generated layers, batch boundaries and cache hits alone. It does not reuse the property's old value.

Each scored fixed-catalogue trial avoided 2,690 classifier lookups and 2,614 signature-save lookups, including initial sampling. Stock and candidate agreed on installed paint, geometry, and cache hits and misses. Median paired time over the seven measured scans increased by 34.8 ms in `1795521329931` and by 31.9 ms in reverse order in `1795521349715`. The timings measure the complete candidate with its added lookups and bookkeeping. The eliminated calls cannot be treated as a standalone saving.

In verification mode, both objects supply each accessed property and the probe compares their values. The six public Amazon home, Amazon search and BOOTH visits in `1795521369302` matched all 2,065,122 observed property values through the wheel checkpoint. That mode adds extra reads and provides no performance estimate. The local verification mode also matched every observed value. Keep the candidate in research. Run `node --experimental-websocket tools/research/cache-work-coverage.mjs --style-object-reuse`, add `--reverse` for the other fixed order or `--live` for property comparisons on the three routes.

### When to revisit broader architectures

For the current persistent cache investigation, keep reuse limited to research. The prior-visit thumbnail prototype can save decode work after verifying the resource bytes, with no repeatable improvement to the Amazon fallback interval or navigation timing. Static artwork verification offered little reusable work on Amazon, Gradle Plugin Portal and JitPack. BOOTH repeatedly accessed image pixels, but skipping denied reads had a small controlled gain. Replaying full paint can change image labels and inherited colors. The current per-document style signatures pay back on Amazon's homepage, and grouping their checks more aggressively changed paint in a regression fixture. Reopen persistent thumbnail rollout if equal-input visits show a reproducible improvement in presented paint, or a costly repeated resource workload shows a larger gain.

### Presented label fallback on the fixed Amazon-derived fixture

In isolated Brave on Windows (Chromium 158.0.8127.42), the local `large-image-label` subtitle showed an extension-generated contrast backing while image sampling was pending. A 350 ms hold after the image response produced the same temporary appearance and made the transition easy to identify in the compositor filmstrip. The first fallback-rule application preceded the image response in the hold and first-wheel probes. The extension-disabled page went from the initial page paint to settled artwork without that crop signature. The authored-backing control retained its own backing. The fixture uses the pinned public artwork and modeled layout.

Reports `1795522750673` and `1795522700646` contain six alternating cache-bypass/warm pairs each, with opposite starting orders. Median paired post-response thumbnail work fell by 7.4 and 8.2 ms. The first matched presentation of settled subtitle pixels was a median 8.0 ms earlier in one run and 4.5 ms later in the other. The observed interval from first confirmed fallback pixels to first confirmed settled pixels improved by a median of about 0 and 4.1 ms respectively. One pair lacked a presentation match for the fallback image. This interval describes sparse screenshot observations. Frame counts and exact fallback durations require denser evidence. A repeated bypass in `1795522750673` differed by about one 8.3 ms compositor interval in first settled presentation. Settled paint and geometry matched, the image replacement at the same URL missed and matched fresh decoding, and profile cleanup completed.

The separate first-wheel reveal captured the backing with the hold. The ordinary bypass had a fallback application mark and a matching settled presentation, with no confirmed screenshot showing the backing at the final scroll position. Its visible duration remains inconclusive. Neither the navigation comparison nor the wheel probe supports advancing persistent caching for this symptom. The backing is intentional when the renderer considers the crop unknown. Its fallback tests the proposed text color against both dark and light pixels, so removing the backing wholesale would sacrifice readability on some images. A future renderer experiment needs live evidence tying the reported flash to this fallback and a way to establish contrast while the sample is pending.

Run `node --experimental-websocket tools/research/persistent-overlay-thumbnails.mjs --filmstrip` and add `--reverse` for the other starting order. The local frame-crop analysis uses Python with Pillow. Both runs retain their source and fixture fingerprints.

### Sample invalidation and image-crop reuse on Amazon

An image load clears that element's artwork state and queues its associated label consumers. Thumbnail completion queues its waiting label if the source and sample still match. Both paths already operate locally. The fixture control `1795523190171` replaced the first card's picture and observed one image load and two additional label queues with the same document sample generation. A following authored stylesheet edit advanced the generation. Page scripts can still make separate DOM and style changes in response to an image event.

Two measured batches each included two Amazon.es homepage and two search visits with anonymous navigation and a wheel scroll in isolated Brave on Windows (Chromium 158.0.8127.42). In the second batch, startup and scroll delivered 146–158 image loads per homepage visit and 82–83 per search visit. On the homepage, 995–1,456 inspections found a prior sample from an older generation with a deferred source edit as the latest global invalidation. The comparable count for immediate head or stylesheet edits was 167–296. On search, deferred edits accounted for 662–1,145 such observations and immediate head or stylesheet edits for 868–1,115. A sample can span multiple refreshes, so these counts describe the latest invalidation seen at classification. They do not measure how many inspections a specific edit caused or how many could safely be skipped. The existing relational CSS control and opaque stylesheet observations establish why suppressing the deferred refresh can leave stale paint.

The crop probe records ordered thumbnail-space word rectangles in a bounded set per decoded thumbnail. The homepage visits completed 32 and 44 crop samples through the scroll checkpoint, with 22 and 30 repeats against the same thumbnail. Repeated pixel loops cost 2.0 and 2.5 ms. Even eliminating every successful pixel loop in those visits would cover only 5.5 and 3.7 ms of observed work, before cache overhead. The word bounds still need to be collected to validate a hit. Neither search visit exercised this path. These are same-document observations and give no cross-visit hit estimate. They do not support building persistent crop storage for Amazon.

Reproduce with `node --experimental-websocket tools/research/cache-work-coverage.mjs --sample-invalidation`. Add `--live` for Amazon homepage and search. Reports `1795523145186` and `1795523196748` retained renderer identity and source seals and completed profile cleanup. The audit leaves production caching unchanged.

### Early wheel with stylesheet refresh attribution

The fixed catalogue run `1795523688329` alternated an explicit site exclusion and Simulated Native, with and without an authored stylesheet edit during loading. All 16 visits agreed on the expected reveal and settled computed paint for their controls. All four themed edit visits showed one full visible refresh of 16.3–27.2 ms before the first presented scroll update. Each refresh considered 84 targets and reused 67 recorded decisions. Its signatures took 4.3–7.7 ms and its 17 classifications took 2.5–5.2 ms. The edited visits had median arm-to-presentation times of 51.7 ms excluded and 89.8 ms themed. Median dispatch-to-presentation times were 9.4 and 8.2 ms. No gap between traced scroll presentations reached the 24 ms attribution threshold. The arm interval includes the synthetic gesture's dispatch wait.

The anonymous Amazon.es run `1795523741665` completed four pairs with alternating order in isolated Brave on Windows (Chromium 158.0.8127.42). The same 480 px first-wheel gesture began when a normal storefront became scrollable. One visit was still in `loading` and seven were `interactive`. Document size at the input ranged from 779 to 1,985 nodes. Median dispatch-to-first-presentation was 85.1 ms excluded and 29.1 ms themed in this batch. The controls had gaps up to 66.7 ms, including one with 64.2 ms of traced page script. The first presentation in all four themed visits was preceded by 54.7–161.1 ms of full-refresh work. During one themed gesture a full refresh occupied 54.2 ms of a 58.3 ms presentation gap, and other gaps overlapped local inspection or had no marked renderer work. Changing storefront content and progress limit comparisons between conditions. The traces identify overlapping work within a visit. An intervention is needed to measure recoverable latency.

The reuse audit evaluates the signature built on a cache miss against the signature built again after classifying the same element in the same full pass. It retains both reads and records the cost of the second. The local pilot `1795523849995` found 17 repeated signatures, all equal, and 0.8 ms of second-read work. The reversed, instrumented Amazon batch `1795523853648` completed four fresh pairs. Three themed visits had a full refresh before first presentation, and two had a full refresh overlap a scroll gap. Across all 12 recorded full passes, 185 repeated signature reads agreed. The second reads took 0.1 ms in each of the two recorded passes completed before first presentation for which the audit captured a repeat, and 0.1–0.3 ms per pass overlapping measured scroll gaps. The largest possible saving from a single pass was 8.9 ms in a pass well after both the first presentation and the measured scroll gaps. The observations supply an upper bound for removing these reads and do not measure the speed or correctness of a cache change. Retain both reads because the measured opportunity on the interaction path is too small to explain the stalls.

Run `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --full-refresh-study` locally and `node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --live --early-refresh-pairs` for the live comparison. Add `--refresh-reuse-audit` to count the second reads and `--reverse` to reverse starting order. Source and fixture seals matched and all isolated profiles were removed.

An earlier specificity-preserving index for generated paint rules lowered median style work by 19.846% on the varied-color catalogue, with nearly flat action time. The shared-color control had only seven paint entries and slightly higher completed work. Consider reviving that candidate only if a current costly interaction spends appreciable time matching our generated rules. Blink looks up attribute rule lists by attribute name and may skip a list using its value. Chrome's Selector Stats distinguishes elapsed matching time, attempts, and matches, and adds tracing overhead. Run it for attribution, then disable it for timing. The current settled-scroll intervention recorded zero style recalculation in both conditions, so indexed CSS cannot explain that particular saving. [Earlier experiments](../PLAN.md) · [Blink rule collector](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/css/element_rule_collector.cc) · [Chrome Selector Stats](https://developer.chrome.com/docs/devtools/performance/selector-stats)

A stylesheet-first renderer remains a larger architectural possibility for pages with widely shared base declarations. Our mirror experiment established a counterexample where an edit from another isolated world leaves cached source ink stale, and full-sheet validation was more expensive than source exposure at scale. Reopen this route when there is a bounded source policy with reliable invalidation and enough measured coverage to retire existing per-element work. A second complete pipeline would add startup work. [Mirror experiments and opportunity measurements](PERFORMANCE-NEXT-STEPS.md#authored-paint-separation-prototype-18-november-2026)

### Decision gates

Use a paired comparison of the current renderer and one candidate, with repeat controls and identical physical input on the same fixed content. For settled scrolling, measure renderer task time across the completed route, frame tails and time to first correctly themed newly exposed content. For startup, use navigation-to-first-movement and match content and response timing as far as possible. For the carousel, use actual click-to-first-motion and check both directions. Require a gain exceeding repeat variation on the user-visible metric before claiming smoother interaction. A reproducible decrease in CPU work with equal frames is a separate valid outcome. Keep exact sampled first-frame and settled appearance, geometry and source restoration checks. Recheck a normal anonymous storefront before attributing any fixture improvement to Amazon.

## Assessment against our evidence

We have not established a hard performance ceiling. We have established that two additional sample-reuse candidates did not justify promotion. The latest narrow candidate skipped zero elements: median idle callback work was 381.45 versus 379.00 ms and median largest frame interval was 50.10 versus 50.00 ms. Those are aggregate callback work and frame intervals, not page-load time or INP. They do not measure the extension's overhead against an unmodified page. See [the retained experiments](PERFORMANCE-NEXT-STEPS.md).

The earlier K2 loading confirmation failed its normalized-work gate, while its promising interaction results used differing live content. Repeated inspections are therefore a lead, not proof that their results can safely be reused. Source/resource invalidation and different sampling contexts matter.

The present implementation already uses constructed stylesheets, CSSOM insertion and shared output rules keyed by paint. It skips unchanged output, reuses unused rule entries, batches authored reads in several paths, prioritizes visible work, and performs bounded idle batches. Suggestions to introduce these mechanisms from scratch would misdescribe the code.

Our largest remaining opportunities appear to be reducing how often authored styles must be exposed and sampled, and reducing the number of elements that need contextual classification. This is an engineering inference, not a measured speedup prediction.

## Browser mechanisms and their implications

**Invalidation is deferred work.** Blink builds invalidation sets from stylesheet features, accumulates affected nodes, and processes pending invalidations when styles are needed. Its sets deliberately allow some extra work to preserve correctness. A style read can consequently pay for earlier writes. [Blink design](https://chromium.googlesource.com/chromium/src/+/master/third_party/blink/renderer/core/css/style-invalidation.md)

For our renderer, the relevant unit is the entire write/read/recalculate sequence, not just JavaScript time in a color function. Track stylesheet/root-scheme exposure, marker changes, computed-style and geometry reads, and the subsequent restoration cost. Inclusive JavaScript durations and nested style/layout events must not be added together as independent work. Historical measurements before K1 are useful attribution evidence, not today's complete cost distribution.

**Read/write ordering matters.** Chrome documents that reading geometry after changing styles can force synchronous layout, and recommends batching reads before writes. This does not imply every computed-style call triggers layout. [Layout thrashing guidance](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing)

We already apply batching. Further changes must preserve the authored sampling state and transitions. Combining groups is only useful if reduced recalculation outweighs a longer uninterrupted task. The current 6 ms budget is checked between groups; it cannot interrupt one expensive browser style flush. Never yield while the theme sheet is disabled or authored-sampling markers are temporarily removed.

## Candidate directions

### 1. Coalesce pending subtree scans before execution

Dark Reader's tree observer collects additions, moves and deletions, removes immediate-parent duplicate additions/deletions, and handles very large mutation batches separately. This is evidence for normalizing pending work, not a transferable performance result. [Observer source](https://raw.githubusercontent.com/darkreader/darkreader/main/src/inject/utils/dom.ts)

Our `schedule()` already collapses document-root work. `paintBatch()` also checks whether a pending parent or grandparent covers a selected root. A bounded next experiment can measure deeper ancestor overlap and roots enqueued in the opposite order.

- Count overlapping pending roots and the actual repeated element visits they cause, including the cost of identifying overlap.
- Coalesce only work whose scan has not begun, within the same tree and compatible invalidation requirements. Keep active iterators separate.
- Retain a follow-up scan for mutations after an active scan's snapshot; cover detached/reparented nodes and shadow roots.
- Stop if the avoidable work is small. Do not broaden cache reuse to make this experiment appear successful.

This differs from the rejected candidate: one future scan covers two requests, rather than a previous classification being assumed fresh. Expected magnitude remains unknown.

### 2. Prototype a stylesheet-based base layer with contextual repairs

Dark Reader's stylesheet modifier transforms declarations while retaining selectors and rule grouping, caches modified rules, and skips rebuilding when rules and theme have not changed. [Modifier source](https://raw.githubusercontent.com/darkreader/darkreader/main/src/inject/dynamic-theme/stylesheet-modifier.ts)

The architectural hypothesis is to transform eligible source color declarations once and let the browser apply them to matching elements and states. Keep our existing element inspection for backdrop-dependent contrast, image labels, functional glyphs, generated layers and semantic borders. A shared rule used by hundreds of ordinary elements could then avoid hundreds of equivalent classifications. This is the strongest candidate for a substantial change in work volume, but also the largest implementation risk.

Critical feasibility question: **can we identify a useful set of safe cases without first paying the full per-element inspection cost?** A hybrid that runs both complete pipelines could be slower. Start with one explicit, conservative class of declarations on synthetic repeated components, with transparent/image backdrops and inherited color as contrasting controls. Measure fallback coverage and its cost before proposing a renderer rewrite.

Preserve cascade order, specificity, importance, layers, variables, media/container conditions, inline styles, dynamic CSSOM changes and shadow-root scope. A declaration's role alone does not establish its final backdrop or semantic role. Class-name-only caches would lose this context. The ordinary browser CSSOM can also deny access to cross-origin stylesheet rules; unsupported sheets need a conservative fallback within our existing resource-access policy. [CSSStyleSheet documentation](https://developer.mozilla.org/en-US/docs/Web/API/CSSStyleSheet)

The base layer must not contaminate the authored values read by the repair layer. If repairs still require repeated whole-sheet disabling, much of the expected saving may disappear. Exact existing output on a fixture is a gate, not proof of universal compatibility. This proposal neither establishes that Dark Reader is faster than our renderer nor adopts its site-specific exceptions.

### 3. Narrow invalidation by recorded dependencies

Our latest reason probe rejected 908 checks per cycle because a source/resource invalidation was newer. That count combines reasons and does not show that those invalidations were unnecessary. A useful follow-up, only if attribution supports it, is to distinguish global stylesheet changes from a resource completing for a small known set of dependent labels or glyphs.

Record which consumers depend on an analyzed image/resource and invalidate those consumers where the dependency is complete. Ancestor backdrops, descendants and shared resources can expand that set. Unknown dependencies retain broad invalidation. This is a bounded dependency map for our own repairs, not a reimplementation of Blink's selector engine. First measure how many global invalidations originate from local resource completions and how much work they actually cause.

### 4. Improve scheduling only where pauses justify it

`scheduler.yield()` resumes in a new task with a prioritized continuation; it can improve responsiveness during long JavaScript work. [Chrome scheduling documentation](https://developer.chrome.com/blog/use-scheduler-yield)

Changing from idle callbacks is not automatically an optimization: our background work already yields. Consider an experiment only if traces show a harmful scheduling pattern or oversized groups. Compare input-to-presentation latency, frame intervals, queue-drain time and transient visual correctness together. Deferring restyles can reduce immediate work while leaving stale paint visible; that is a behavior tradeoff requiring explicit evaluation.

## Attractive suggestions with limited fit

| Suggestion | Assessment for this renderer |
| --- | --- |
| Move classification to a worker | Workers cannot directly access the page DOM. Pure image/color calculations could move, but authored reads and applying paint still need the document thread. Include transfer, scheduling and stale-result handling in any test. |
| Rewrite calculations in WebAssembly | Only useful if remaining pure computation occupies a substantial measured share. It does not eliminate browser style invalidation, layout or DOM access. Our image-luminance optimization already substantially reduced one numerical hotspot. |
| Replace appended style elements with CSSOM | Already implemented. Shared output rules also already exist. Further gains would concern rule matching, churn or sampling, not simply changing the insertion API. |
| Add `content-visibility` or containment everywhere | Unsuitable as a blanket extension optimization: containment can change containing blocks, stacking and clipping. Prefer respecting existing page containment where safe. Geometry/style reads can undermine skipped rendering. |
| Cache by class or a smaller style fingerprint | The repaired pseudo-border and side-width collisions demonstrate the correctness risk. A shared class is not a complete rendering dependency. |

Sources: [worker capabilities](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers), [content visibility and forced rendering](https://web.dev/articles/content-visibility), [containment effects](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/contain). The WebAssembly recommendation is an inference from which work remains on the document thread, not a new benchmark.

As a simple upper bound, if a pure kernel accounts for 10% of total work, eliminating it entirely can save at most 10% of that total. This is an illustration, not an estimate of our current kernel share. A small average share can still matter if concentrated in one interaction stall.

## Measurements that can decide these proposals

1. Use the existing runner: disabled/plain, current production and one candidate. Match instrumentation between conditions, preserve equal physical actions and source identity, and alternate order. A warmed same-document comparison reduces network/content variation; separate fresh-load trials are still necessary. Discarding unpaired failures or missing controls would bias the result.
2. Separate DOM traversal, authored sampling, classification, output writes, browser style/layout, and paint. Record global-toggle counts and affected-element counts. Use nested trace accounting rather than summing overlapping timers. Quantify how much work an intervention could remove before building it.
3. Use Selector Stats only for attribution. It identifies expensive matching but adds recording overhead; final timings need equivalent lighter instrumentation. [Chrome Selector Stats](https://developer.chrome.com/docs/devtools/performance/selector-stats)
4. Long Animation Frames can describe slow frames, but Chrome explicitly excludes isolated-world extension scripts from script attribution. An empty attribution list does not exonerate the extension. Keep CDP traces, renderer counters and controlled condition differences. Also retain shorter frame intervals: a frame need not exceed the API's 50 ms threshold to be visibly late. [Chrome LoAF documentation](https://developer.chrome.com/docs/web-platform/long-animation-frames)
5. Preserve intermediate and final paint, geometry, controls, resize, source-scheme changes and generated-layer invalidation. Synthetic acceptance precedes live confirmation. Do not rename total idle work or a maximum frame interval as INP.

Recommended order: one bounded pending-root overlap experiment; targeted invalidation attribution if it explains meaningful work; then a small hybrid feasibility prototype if a substantially larger improvement remains the objective. Set numerical promotion gates before candidate timings and require evidence beyond ordinary run variation. Stop each direction when its measured opportunity is too small or preservation fails. Native remains the default; this research proposes no product-mode change.
