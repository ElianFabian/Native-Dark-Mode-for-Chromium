# Measuring renderer performance after 0.17.0

The goal is to bring Simulated Native as close as practical to the performance of the same page with its authored styles alone, while preserving the intended dark appearance from the first visible frame. Start with the first scroll during loading. Compare with 0.13.2 to determine whether a measured cost is recent or was already present after the earlier optimizations. Use this file for priorities, progress and decisions. The [research log](PERFORMANCE-WEB-RESEARCH.md) holds the detailed experiments.

## Starting evidence

On 5 December 2026, the fixed 300-card catalogue ran on Windows in isolated headless Brave (Chromium 158.0.8127.108). Each gesture inserted four batches and decoded 32 images. The table gives median browser task time **during the gesture**, in milliseconds. Each visit used a fresh profile. The exclusion used the current extension with website darkening off.

| Condition | Visits | Window scroll | Scroll inside panel |
| --- | ---: | ---: | ---: |
| Site excluded | 3 | 48.62 | 42.25 |
| Simulated Native 0.13.2 | 4 | 456.02 | 100.29 |
| Simulated Native 0.17.0 | 4 | 466.46 | 105.33 |

The version ranges overlapped. The median per-run p95 animation-callback interval was 13.4–13.5 ms in all conditions. This establishes appreciable task cost on this route. First input latency, presented pixels, a recent release regression and the recoverable share of that cost remain open. Local evidence ID `version-scroll-1796480174232` contains the comparison driver and `results.json` under `research-artifacts/diagnostics/`. These artifacts are ignored by Git.

## Distance from the page's own performance

Use the page with its authored CSS and media intact for every reference run. Measure the same navigation milestone, action and viewport in three conditions. Rotate their order within each session and repeat controls to measure their own variation.

| Condition | What the comparison measures |
| --- | --- |
| Fresh profile without the extension | Reference for the total experience. Drive the same local fixture and input through the browser. Confirm that the extension is absent and the page reaches the expected authored state. |
| Extension installed, site excluded, media dimming off | Comparing this condition with the clean profile isolates the cost present even when website styling is off. Verify the exclusion and authored appearance. |
| Simulated Native active, media dimming off | Comparing this condition with the exclusion measures the additional cost of applying the theme. Comparing it with the clean profile gives the total remaining gap. |

Report milliseconds for first scroll presentation, frame gaps and completed-route task time separately. For each metric, subtract the matched reference from the themed result in each block, then report the median and range of those differences. With a candidate, record both its remaining gap and the milliseconds recovered from stock. If stock's gap is positive and clearly exceeds control variation, also report the fraction recovered as `(stock − candidate) / (stock − reference)`, using the same reference and matched blocks. Keep signed differences and report measurement uncertainty when the gap is small.

The earlier catalogue run gives a starting estimate against the **exclusion** of **417.84 ms** for the window and **63.08 ms** for the panel (differences of group medians). These are additional task times accumulated during the gestures. Prioritize a repeatable visible delay first. Where presentation matches the reference within measured variation, use remaining task time through queue drain to guide CPU work. Record what still costs time, what has been recovered, and which further shortcuts fail the visual checks before closing a scenario.

### First-wheel baseline, 7 December 2026

The streamed catalogue pilot completed all six conditions in headless Brave on Windows (Chromium 158.0.8127.108). Two opposite-order series then completed 32 visits each, with fresh profiles and confirmed cleanup. Computed paint at the first sampled reveal matched settled paint in all 64 visits. Both series used the unmodified 0.17.0 renderer. The quick source verification overlapped the first series. The reverse-order series reproduced the task-time gap without it.

| Workload | Simulated Native minus clean, first series | Simulated Native minus clean, reverse series |
| --- | ---: | ---: |
| Gesture task time, no stylesheet edit | +288 ms (+276 to +316) | +278 ms (+269 to +282) |
| Gesture task time, stylesheet edit | +309 ms (+297 to +323) | +312 ms (+271 to +328) |
| Dispatch to first presentation, no edit | 0 ms (−27 to +10) | −5 ms (−13 to 0) |
| Dispatch to first presentation, stylesheet edit | +5 ms (−8 to +14) | +6 ms (−7 to +6) |

Values are medians and ranges of the four matched block differences per series. For blocks with a repeated condition, use its median. The task-time gaps exceeded the largest clean or themed repeat difference in each workload and series. The exclusion was within about 5–7 ms of the clean task-time reference by paired median. The edited route's dispatch-to-presentation difference against exclusion was about +6 ms in both series, below one observed display interval (about 13.4 ms). Arm-to-presentation was dominated by variable synthetic dispatch timing, with clean repeats differing by up to 176 ms. The current evidence establishes a task-time gap. The size of any visible first-scroll penalty remains unresolved.

Local run IDs under `research-artifacts/diagnostics/` are `first-wheel-refresh-baseline-1796643174014` (pilot), `first-wheel-refresh-baseline-1796643194297`, and `first-wheel-refresh-baseline-1796643252409` (reverse).

The separate 16-visit attribution run `first-wheel-refresh-1796643321473` found one full visible pass before first presentation on each of the four themed edit visits. These passes took 13.5–16.0 ms each, visited 84 targets and reused 67. Signature work took 3.5–4.5 ms per pass. The four themed no-edit visits still accumulated 32.4–47.8 ms of idle-callback wall time before presentation without a full refresh. In the single instrumented pilot `first-wheel-refresh-1796643099043`, the trace contained about 279 ms across 40 closed idle-callback intervals, about 242 ms of that after first presentation. These intervals include nested browser work and the trace extends past the gesture. Use them to prioritize a representative breakdown of initial idle inspection through queue drain. Measuring only the full visible pass would miss most of the work in this pilot.

### Work through queue drain, 7 December 2026

The six-visit pilot `first-wheel-refresh-drain-1796643502444` and 32-visit series `first-wheel-refresh-drain-1796643532491` completed in isolated Brave with matching renderer identities for installed conditions, unchanged source seals and zero first sampled reveal mismatches. Task time starts just before arming the gesture. The last checkpoint follows document completion and the renderer's empty scheduling queues. The classification counters start at navigation and include work before arming the gesture. They measure wall time inside synchronous functions, including nested browser work.

| Median over themed visits | No stylesheet edit | Stylesheet edit |
| --- | ---: | ---: |
| Additional task time after the gesture through drain | 127.0 ms | 218.3 ms |
| Idle callback wall time from navigation | 310.4 ms | 366.4 ms |
| First idle inspections | 1,314 | 1,308 |
| Time inside those first inspections | 191.3 ms | 175.7 ms |
| Idle signatures | 1,508 | 3,018 |
| Time inside signature reads | 58.9 ms | 112.9 ms |
| Time applying idle paint updates | 2.8 ms | 2.3 ms |

The matched gap to the clean profile through drain was 435 ms without an edit (346–573 ms across blocks) and 515 ms with an edit (470–743 ms). The detailed probe adds overhead and uses separate counters with nested scope. Use these figures for attribution. Re-establish the gap with lightweight instrumentation when scoring a candidate. The same document's first idle inspections dominate both workloads. The edit largely adds signature checks. Earlier experiments found that deferring the first signatures increased total work on subsequent edits, and that skipping checks on the follow-up scan could miss real authored paint changes. Keep both controls in candidate comparisons. [Earlier admission experiment](PERFORMANCE-WEB-RESEARCH.md#is-it-worth-recording-a-signature-on-the-first-idle-document-scan) · [Earlier follow-up audit](PERFORMANCE-WEB-RESEARCH.md#can-a-document-follow-up-reuse-the-outgoing-scans-checks)

The six-visit detailed pilot `first-wheel-refresh-drain-1796643658277` and 32-visit reverse series `first-wheel-refresh-drain-1796643670855` checked disjoint stages within each inspection. Their times sum to the instrumented inspection duration. In the reverse series, the three largest stages of first idle inspection had the following medians across six themed visits per workload.

| First idle inspection stage | No edit | Edit |
| --- | ---: | ---: |
| Authored paint snapshot | 26.5 ms | 35.3 ms |
| Image and glyph checks | 24.3 ms | 25.3 ms |
| Artwork and control details | 18.6 ms | 20.9 ms |

These are traced costs for entire blocks, including every successful repair. A narrower change can recover only part of a block. Choose the next experiment by measuring how much work is spent reaching empty repair results across several blocks, and compare the ordinary catalogue with the icon, toolbar and repeating-banner cases. Keep native controls, generated layers and authored state changes in that comparison. Start with a timing-only probe and check exact current output before testing faster rejection of inapplicable repairs. The largest individual first-inspection stage offers little room against the 10% route threshold by itself. Leave scheduling and signature admission unchanged during this experiment.

The lightweight drain-timing series `first-wheel-refresh-drain-1796643789657` and `first-wheel-refresh-drain-1796643847147` each completed 32 visits with no sampled reveal mismatches. The extension copy adds a queue-state read. It keeps per-inspection and per-callback timers out of the measured path.

| Simulated Native minus clean, task time through drain | First series | Reverse series |
| --- | ---: | ---: |
| No stylesheet edit | +351 ms (+340 to +419) | +338 ms (+321 to +643) |
| Stylesheet edit | +441 ms (+436 to +477) | +514 ms (+424 to +867) |

These are paired block medians and ranges. On individual themed visits, the median task time after gesture completion was 63 ms without the edit in both series and 159–165 ms with the edit. The greatest difference between repeated themed visits in a block was 223 ms in the first series and 279 ms in the reverse series. The clean-profile gap is measurable, but this variation is large enough to mask a modest candidate. Keep every visit in the baseline. Before accepting a modest change, reproduce the long tail and identify which scan or browser task accounts for it, or use a more stable comparison with matching paint and completed work.

### Recent repair eligibility, 7 December 2026

The pilot `repair-rejection-1796645123642` and the three-block series `repair-rejection-1796645141295` ran on Windows in isolated headless Brave after the Kotlin Blog fix at `08cb08f`. The latter completed 30 visits. The stock and instrumented copies agreed on all sampled computed paint and geometry. The audit measures exclusive synchronous time inside 15 repair helpers. A call returning empty can be a rejection or an asynchronous result that remains pending. Timers, calls outside the selected helpers and resource completion carry their own costs.

| Fixture | Median empty-return time | Range |
| --- | ---: | ---: |
| 300-card catalogue | 36.1 ms | 32.9–39.3 ms |
| Gmail navigation icons | 5.8 ms | 5.8–6.8 ms |
| Google Docs toolbar controls | 5.2 ms | 4.4–5.3 ms |
| BOOTH repeating banner | 3.9 ms | 3.9–4.5 ms |
| Kotlin Blog header and warning | 5.3 ms | 5.0–5.7 ms |

Across audited visits, empty-return time was at most 5.7% of reported task time. The catalogue had no successful result in any tracked helper. Each targeted fixture exercised at least one successful repair. Treat these numbers as attribution in the instrumented copies. Removing eligible calls still has a validation and correctness cost. The results leave little room for a candidate that only shortens these rejections.

An exploratory 45-visit clean, excluded and themed comparison (`repair-reference-1796645228272`) used about:blank as its first counter checkpoint. Its follow-up trace pilot (`repair-resources-1796645287805`) found a large discrepancy between the accumulated CDP counters and the traced page-main-thread intervals. The timing windows were different and the about:blank transition can cross renderer processes. Retain the runs for diagnosis. Use a same-origin precursor and require the trace checkpoints to share the renderer thread before using the totals to select a resource optimization.

The rerun `repair-reference-1796645362397` completed 45 visits from a tiny same-origin precursor. All profiles were removed. The checked paint and geometry matched between authored conditions and across repeats of the themed condition. CDP task times below run from just before fixture navigation to the first completed load and quiescent renderer checkpoint. They are accumulated browser task times. They do not measure first presentation or user input latency.

| Fixture | Clean median | Excluded median | Simulated Native median | Themed minus clean, paired median and range |
| --- | ---: | ---: | ---: | ---: |
| 300-card catalogue | 72.0 ms | 314.5 ms | 677.5 ms | +394 ms (+393 to +605) |
| Gmail navigation icons | 23.1 ms | 28.7 ms | 81.7 ms | +59 ms (+48 to +79) |
| Google Docs toolbar controls | 104.2 ms | 129.6 ms | 278.4 ms | +174 ms (+116 to +226) |
| BOOTH repeating banner | 36.6 ms | 43.9 ms | 135.4 ms | +99 ms (+11 to +102) |
| Kotlin Blog header and warning | 33.8 ms | 38.8 ms | 215.7 ms | +179 ms (+152 to +314) |

The matched-thread trace pilot `repair-resources-1796645354255` retained six successful visits. The two themed traces showed more function-call work than their source controls. The Google Docs trace also showed more style recalculation. Their inclusive events can nest. The counters and trace still differ after controlling the renderer process (for example 262 ms of CDP task time versus 121 ms of traced page-thread task intervals on the themed Kotlin fixture). These observations support investigating the asynchronous resource path separately. They do not establish the time spent decoding or painting the original SVGs. A next experiment can time bounded resource read, parse, raster sampling and paint publication within the sprite and wordmark paths, with exact local paint controls, before proposing reuse.

### SVG resource phases, 7 December 2026

The local pilot `repair-svg-phases-1796646545045` and full runs `repair-svg-phases-1796646551792` and `repair-svg-phases-1796646609702` compared unmodified behavior and separately instrumented extension copies. The paint/geometry probes matched across visits. Read and decode timings are elapsed waits on the measured path. Crop jobs may overlap. The application marker identifies the first installed CSS rule for a measured consumer. This does not timestamp the first presented pixel.

- Google Docs used one 824,794-byte source and three eligible cropped glyphs per visit. In the first full run, source decoding, document parsing and validation took 27–43 ms after the byte read. Each crop's clone, viewport setup and serialization took 6.7–12.8 ms synchronously. Its decode wait was 40–162 ms and the canvas draw/readback took 3–10 ms. Individual ready crops waited up to 85 ms for the shared publication. These waits include time spent waiting for other crops. The first fast crop would expose mixed paint if published immediately, so this evidence does not justify bypassing the cohort.
- Kotlin Blog used a 2,657-byte source. In the second full run, the narrow inline stage probe isolated 2.2, 103.6 and 93.9 ms in converting the single literal `black` before the two transparency-mask probes. Parsing and static verification from the bytes checkpoint took about 1.2–1.3 ms total; the parallel mask stage took 3.6–5.2 ms. Test a literal RGBA value in the timed copy. Score the complete request-to-application interval and browser task time so any displaced canvas initialization remains visible.

The six alternating pairs in `repair-svg-literal-1796646660912` compared two instrumented copies. The candidate substitutes the RGBA value for literal `black` and runs the same SVG checks and masks. Sampled computed paint and geometry matched in all 12 visits. The color conversion fell below timer resolution in the candidate. The first mask's draw/readback then took 7.5–93.2 ms across candidate visits, compared with at most 1 ms in the matching stock visits. This indicates that much of the cost moved to the first mask read.

| Candidate minus stock | Paired median | Range | Pairs improved |
| --- | ---: | ---: | ---: |
| Resource-job start to CSS rule application | −34.8 ms | −79.7 to +8.1 ms | 5/6 |
| Navigation to CSS rule application | −39.6 ms | −169.0 to +37.3 ms | 4/6 |
| Browser task time through drain | +13.0 ms | −53.0 to +78.3 ms | 2/6 |

Keep the literal candidate in research. Rule application moved earlier in several runs, but it does not prove earlier presented pixels. Total work failed to improve consistently. For Google Docs, the next meaningful resource experiment is to test how much repeated crop preparation can be shared while retaining per-crop static proof and atomic publication. Price the preparation separately from overlapping decode waits. Stop if the available synchronous work cannot clear the route-level threshold.

### Sharing sprite serialization, 7 December 2026

The research copy serializes the validated sprite descendants once per source. Only the SVG root's dimensions, viewport and aspect ratio are serialized per crop. The ordinary preparation remains the fallback if the serialized root context cannot be reproduced. Each crop still decodes, proves its visible silhouette and enters the same publication cohort.

The separate pilot `repair-svg-shared-1796646853384` compared both full SVG strings for all three Google Docs crops. They were byte-identical. Both copies produced the same sampled paint and geometry. This verification serializes both versions and is excluded from timing. The timed series compares the two instrumented copies directly with fresh profiles, six balanced pairs and two stock-repeat pairs. It requires the three known crops to complete, use sharing in the candidate and reach publication.

The two timed series `repair-svg-shared-1796646857642` and `repair-svg-shared-1796646909191` completed all 32 visits on Windows in headless Brave. All 15 sampled paint and geometry probes matched. The table shows the candidate minus stock paired median, range across the six pairs, and maximum absolute stock-repeat difference in each session.

| Metric | First series | Reverse series | Largest stock repeat, first / reverse |
| --- | ---: | ---: | ---: |
| Synchronous preparation of all three crops | −12.0 ms (−13.3 to −9.6) | −11.2 ms (−18.4 to −8.9) | 1.8 / 0.8 ms |
| Browser task time through drain | −24.8 ms (−119.0 to +144.7) | −18.4 ms (−99.3 to +105.0) | 62.3 / 14.5 ms |
| Navigation to last measured CSS rule application | −13.6 ms (−96.3 to +120.1) | −14.2 ms (−85.0 to +89.3) | 78.7 / 39.6 ms |

Sharing saves preparation time in all 12 scored pairs. The route-level gains fall short of the initial 10% task-time gate in both sessions, and the first task-time median and both application medians fall inside stock-repeat variation. CSS rule application also differs from compositor presentation. Keep the candidate in research and avoid adding the retained serialized source to production for this isolated gain.

### Settled scroll and carousel, 7 December 2026

The local runner uses a 420px physical wheel gesture on the fixed 300-card catalogue and both directions of the 489px carousel in `inline-motion-dependency.html`. The control conditions use the same local document and input. It measures wheel presentation feedback in Chromium, accumulates browser task time through renderer queue drain, and records the first carousel position change of at least 2px in a frame callback. The first sampled paint and unchanged neighbour are checked independently of timing.

The exploratory timing series `settled-interaction-1796647232456` and `settled-interaction-1796647287161` each completed 36 fixture visits. The clean first carousel click sometimes took over 150 ms to enter a motion callback, even when total browser task work was below 20 ms. Those runs did not explicitly require the page's first contentful paint before input. Retain them as exploratory evidence and repeat with a browser-reported first contentful paint, document completion, two frame callbacks and empty renderer queues as the common start.

The separate click trace `settled-interaction-1796647367224` compared themed and excluded copies. Each themed click included one viewport-local inspection of 256–257 elements before the sampled motion. That pass accounted for 22.8–45.0 ms across six clicks. Total traced Blink style/layout overlap in those click windows was 1.3–3.9 ms. Region intervals can nest. Do not sum viewport and inspection times. The independent small visits and idle batches add work, but the large subtree inspection is the first place to investigate if the guarded results reproduce the interaction cost.

The filmstrip pilot `settled-interaction-1796647381581` linked local JPEG frames to Chromium presentation feedback. All three profiles showed settled paint on the first located scroll tile with sampleable pixels. Previous showed settled paint in all three profiles. Next's first located JPEG sample fell outside the narrow color tolerance even in the authored controls, though the frame-callback styles matched the expected result. The earlier filmstrip `settled-interaction-1796647220216` did classify both themed directions, with the expected color. Missing and ambiguous captures leave universal first-presented-frame correctness unverified.

The guarded series `settled-interaction-1796647408454` and `settled-interaction-1796647476821` each completed 36 fixture visits in headless Brave on Windows, with fresh profiles for each condition/block and confirmed cleanup. All 36 scroll reveals and 72 carousel clicks matched settled paint at their first measured reveal or motion. For the scroll, the median per-visit p95 presentation gap stayed at 13.37–13.41 ms across all six condition/session cells. The medians of the themed-minus-clean task-time differences were −0.9 and +0.4 ms. This route shows no repeatable penalty after the page and theme settle.

| Simulated Native minus clean, paired carousel difference | First series | Reverse series |
| --- | ---: | ---: |
| Next, click to first motion sample | +29.6 ms (+18.9 to +37.5) | +25.2 ms (+16.9 to +33.1) |
| Previous, click to first motion sample | +28.1 ms (+9.7 to +46.1) | +21.9 ms (+15.8 to +34.7) |
| Next, task time through drain | +82.9 ms (+78.8 to +90.7) | +72.8 ms (+62.5 to +84.5) |
| Previous, task time through drain | +79.7 ms (+65.8 to +113.2) | +71.3 ms (+65.2 to +87.3) |

### Can the carousel skip unchanged paint?

The read-only audit `settled-interaction-1796648037736` completed three blocks, twelve fixture visits and 48 clicks on Windows with headless Brave (Chromium 158.0.8127.108). It ran the ordinary inspection and counted changes to installed declarations, transition guards and generated-layer rules. The first click collects reference samples. A later signature match requires a prior audited sample with the same output as the currently installed rule. A null result on a node without a rule counts as unchanged.

| Simulated Native fixture | Unchanged outputs per pass | Changed outputs per pass | Incorrect matches after the first click |
| --- | ---: | ---: | ---: |
| Carousel | 255–256 | 1 | 0 with either signature on this fixture |
| Carousel with inherited text, generated border and disabled ancestor | 275–278 | 25–26 | 6 per pass with either signature |

The cheap signature of the element's computed paint took 1.5–5.2 ms per pass. The existing document-scan signature cost a further 6.7–21.4 ms after the cheap read. Both predicted reuse for six descendants with changed paint output on every returning click in the ancestor fixture. The descendants' signatures omitted the changed disabled context. This result applies to reusing signatures in the motion path. The current renderer still runs its ordinary inspection there. The timings measure read overhead in an instrumented build. A production fast path would need separate latency measurements.

The reverse-order audit `settled-interaction-1796648101427` completed another twelve visits and 48 clicks. Adding a disabled-ancestor check to the document-scan signature caught all 54 wrong predictions from the unguarded signature in that run. It cost up to 1.2 ms per pass on top of the signature. After the first round trip, 254–255 elements in the simple carousel and 265–268 in the ancestor fixture matched the guarded signature. The ordinary renderer still did every inspection. Computed paint at the first sampled motion matched settled paint on all clicks, including inherited text, the generated border and the descendant ink samples. One disabled descendant visibly changed computed color, from translucent gray to opaque gray. These cases establish the need to preserve ancestor state, and leave the guard's general correctness and net speed unverified.

The measured first-motion delay was positive in all 24 paired clicks. Combined with the separate trace, this supports investigating the 256–257 element viewport pass on authored track changes. The next candidate needs to preserve descendant color changes caused by attribute selectors, inherited state and generated layers. Historical deferral moved the carousel earlier while showing stale backing. Keep the existing foreground and generated-frame controls and use compositor pixels before accepting a scheduling change. These measurements cover the fixed local fixture and Simulated Native.

### Sharing computed-style objects during one inspection

The candidate retains the browser's live computed-style objects for the element and its `::before` and `::after` layers during one invocation of the local element inspection. It drops the objects as soon as the invocation ends. Ancestors and other elements still use ordinary reads. The candidate runs every paint decision, including later reads of properties from a shared style object.

In the separate audit `settled-interaction-1796648678682`, the candidate avoided 766–769 browser calls per basic carousel pass and 324–330 per ancestor fixture pass. All 16 clicks matched at their first motion sample. The ordered outputs of the viewport pass also matched between the current renderer and the candidate, including declarations, transition guards and generated-layer rules. Measurements use local fixtures and headless Brave on Windows.

The timing sessions `settled-interaction-1796648703020` and `settled-interaction-1796648770783` used opposite condition orders, four blocks per session, a clean profile and two copies of the current renderer per block. Each completed 32 fixture visits and 64 clicks, with the read audit disabled. The table shows medians of paired click-to-first-motion differences. Positive values mean the candidate is slower. Variation is the largest absolute difference between the two stock copies in the same session.

| Fixture and direction | Candidate minus stock (first / reverse) | Stock variation (first / reverse) | Candidate minus clean (first / reverse) |
| --- | ---: | ---: | ---: |
| Carousel, Next | +2.4 / +1.7 ms | 11.1 / 7.8 ms | +19.2 / +13.0 ms |
| Carousel, Previous | +5.1 / −0.4 ms | 14.7 / 6.2 ms | +23.7 / +10.3 ms |
| Ancestor fixture, Next | +1.8 / +1.3 ms | 2.0 / 13.1 ms | +38.6 / +30.2 ms |
| Ancestor fixture, Previous | −6.7 / +0.9 ms | 19.6 / 8.6 ms | +33.7 / +29.6 ms |

Task time through drain also showed no repeatable gain beyond the stock variation. Computed paint at the first sampled motion matched settled paint on all 128 timing clicks. The candidate stays in research. Sharing handles removes calls while retaining the computed property reads and paint classification. Attribute those costs separately before testing another candidate.

### Reading CSS properties and deciding paint

The phase-only copy times source capture, base paint, generated-layer and control repairs, boundary and field repairs, and rule construction. These inclusive times cover the per-element inspection and exclude viewport selection and rule application. A separate copy wraps the live computed-style objects to count and time property access. It returns the browser's values and compares the resulting rules with the phase-only copy. Each recorded repeat revisits the same property on the sampled element or the same generated layer within one inspection. Related elements contribute to read counts and timing, but are excluded from repeat counts.

In `settled-interaction-1796649404896`, 32 physical clicks completed on both local fixtures, with eight cleanly closed Brave profiles on Windows. The ordered viewport paint outputs matched and the first motion samples matched settled paint on all clicks.

| Median time per pass with phase timers only | Carousel | Ancestor fixture |
| --- | ---: | ---: |
| All element inspections | 22.4 ms | 35.4 ms |
| Source paint capture | 6.6 ms | 8.0 ms |
| Base paint | 5.4 ms | 11.8 ms |
| Generated layers and controls | 5.1 ms | 6.8 ms |
| Boundaries and fields | 5.9 ms | 6.8 ms |
| Rule construction | 0.2 ms | 1.5 ms |

Across passes the property audit observed about 27,000 reads in the carousel and 34,211 in the ancestor fixture. About 14,826 and 18,635, respectively, were repeat reads of the sampled element or its generated layers. No repeated value changed in these fixed fixtures. The base paint section accounted for most repeats. The most repeated property was the element's own `backgroundImage`, with 3,881 and 4,594 repeat reads per pass averaged across directions.

The audit observed median intervals of 15.4 and 19.7 ms around property accesses. The same instrumentation increased inspection time to 62.4 and 83.0 ms, so those intervals cannot be subtracted from the phase-only timings to recover an exclusive classification cost. The call counts identify where to test reuse. The timed getter includes access to the browser object through the probe, while the rest includes JavaScript decisions, other DOM operations and probe overhead.

The reverse run `settled-interaction-1796649470854` completed another 32 clicks. It instrumented one element in four, rotating the offset across the four blocks. Getter intervals were 4.0 and 5.9 ms for the sampled elements, and total inspection times were 33.2 and 50.6 ms. With phase timers alone the same session measured 20.2 and 29.6 ms. The sampled run reproduced the ranking and found 3,705 and 4,660 repeat reads in the sampled portion, with zero changed values. Every ordered output matched the phase-only copy and every first motion sample matched settled paint. The browser trace accounted for a median 2.0–2.1 ms of style and layout in the basic phase-only click window and 4.2–4.3 ms in the ancestor fixture across both runs. These intervals can overlap inspections.

Test a small set of plain property values, starting with `backgroundImage`, within one authored element inspection. Recheck animated paint, temporarily changed style scope, generated layers and ancestor-dependent paint before any candidate can advance. Measure end-to-end timings against the clean and repeated stock conditions without diagnostic property wrappers.

### Reusing the computed background image within one inspection

The research copy shares the current element's `backgroundImage` string between source capture and paint classification. Both phases still obtain their normal computed-style objects. Reads using other objects, including ancestors and pseudoelements, keep their original property access. The cached string is cleared after the element inspection and at each explicit paint-sheet switch within the inspected code. The comparison copy always uses the live value and the audit also reads the live value on each candidate hit.

The audit `settled-interaction-1796649819814` completed 24 clicks in four isolated headless Brave profiles on Windows, with both directions on each of three fixtures. It counted 3,624–3,646 hits per basic carousel pass, 4,557–4,627 in the ancestor fixture and 3,669–3,691 in the gradient fixture. It found zero divergent values. Ordered paint declarations, transition guards and generated-layer rules matched. The gradient fixture checks a style-attribute-driven change and a Web Animations background at two fixed timeline positions, and preserves both the fixed element and fixed generated gradient. In each click, first sampled paint matched settled paint. The audit did not exercise paint-sheet switches or a continuously advancing animation.

The pilot `settled-interaction-1796649994182` completed another 18 clicks with clean, stock and candidate conditions. Both source gradients changed as intended in the clean profile and its stable element and generated-layer controls kept their computed backgrounds. The themed paint comparison also passed in the repeated pilot.

The separate timing sessions `settled-interaction-1796649874150` and `settled-interaction-1796649936730` completed 64 clicks each in opposite condition orders, using four blocks per session. Property-hit counters and live verification reads were disabled. All 128 clicks matched settled paint at the first sampled motion.

| Click-to-first-motion median paired difference | Candidate minus stock (first / reverse) | Stock variation (first / reverse) | Candidate minus clean (first / reverse) |
| --- | ---: | ---: | ---: |
| Carousel, Next | −14.3 / +7.7 ms | 18.0 / 5.4 ms | +10.2 / +20.1 ms |
| Carousel, Previous | −0.1 / −6.9 ms | 15.1 / 12.8 ms | +14.6 / +18.1 ms |
| Ancestor fixture, Next | −11.9 / −0.5 ms | 20.5 / 9.5 ms | +31.6 / +28.1 ms |
| Ancestor fixture, Previous | −6.2 / +1.5 ms | 15.1 / 9.9 ms | +23.1 / +23.8 ms |

Stock variation is the largest absolute paired difference between stock runs in each session. The Next gain in the basic carousel reversed in the repeat. The task-time results through drain showed no repeatable gain beyond the stock variation. Keep the candidate in research and use the exact-output audit to evaluate changes that avoid groups of paint checks when the current source facts rule them out.

### Grouping checks by their required paint inputs

The research copy shares two eligibility checks in Simulated Native. An element with no own background image bypasses the relevant image conversions, veils, glyphs and sprite checks. Paint from parents, children, generated layers and inline SVG still uses its existing paths. At separator level Off, the candidate bypasses four edge routines that require emphasis. This also avoids evaluating the backdrop arguments for three routines.

The gradient and panel controls run at Maximum in a separate audit. A light gradient needs conversion, the paused animation retains the two expected sample states, and a generated gradient retains its source paint. The clipped content panel needs an inward outline. An otherwise equivalent open panel retains its ordinary edge. The clean profile checks that neither outline was authored.

The pilot `settled-interaction-1796650473384` completed 18 clicks. The balanced audit `settled-interaction-1796650528358` completed 36 clicks, with identical ordered paint declarations, transition guards and generated-layer rules in stock and candidate. In the basic carousel, all 256–257 element classifications per click could bypass both groups. The ancestor fixture had 300–304 such classifications. In the Maximum fixture, three elements per click took the image checks and all 263–264 classifications kept the emphasis checks. The clipped panel retained a 2px inward outline in both themed copies. First sampled motion and settled computed paint matched in all conditions.

The timing runs `settled-interaction-1796650559795` and `settled-interaction-1796650617550` completed 64 clicks each in opposite orders, with four blocks per run. All first motion paint samples matched the settled values. Timings use physical input, a fresh clean profile, two stock conditions and a candidate profile per block. The numbers below are medians of paired differences to the first sampled motion.

| Click-to-first-motion difference | Candidate minus stock (first / reverse) | Stock variation (first / reverse) | Candidate minus clean (first / reverse) |
| --- | ---: | ---: | ---: |
| Carousel, Next | −4.9 / −5.9 ms | 10.4 / 12.6 ms | +11.6 / +13.4 ms |
| Carousel, Previous | −4.5 / −2.7 ms | 7.4 / 14.2 ms | +15.6 / +18.4 ms |
| Ancestor fixture, Next | −0.4 / −0.5 ms | 9.7 / 20.7 ms | +27.5 / +34.7 ms |
| Ancestor fixture, Previous | +6.3 / +2.2 ms | 19.3 / 18.9 ms | +32.2 / +28.3 ms |

Stock variation is the largest absolute paired difference between stock runs. The basic carousel point estimates favor grouping, with median effects inside stock variation. For task time through drain, the reverse run favored the candidate more than the first run for both basic directions. The ancestor Next estimate saved 10.8 and 9.6 ms, exceeding stock variation in the first run. Keep the candidate in research. Attribute the outstanding through-drain work to passes and repeated targets before choosing another change to the classifier or scheduler.

### Carousel work through queue drain

The pass trace clips each synchronous renderer interval to the click-to-first-motion and first-motion-to-drain windows. It credits each part of an overlapping interval to the innermost measured phase. Main-thread task and style/layout traces provide separate totals. Task Duration also reports the full armed window from before dispatch until the queues drain. The trace and Task Duration windows have different endpoints. Browser work inside renderer phases can overlap the style/layout trace.

The pass-only series `settled-interaction-1796650963371` completed 36 clicks with fresh clean, excluded and themed profiles in headless Brave on Windows. The table gives themed medians for the named phases and paired task-duration differences from the clean profile. It does not include timing from the more expensive per-element audit.

| Fixture and direction | Viewport inspection before first motion | Idle inspection after first motion | Extra browser task time through drain vs clean |
| --- | ---: | ---: | ---: |
| Carousel, Next | 22.3 ms | 37.0 ms | 72.8 ms |
| Carousel, Previous | 19.0 ms | 32.2 ms | 61.7 ms |
| Ancestor fixture, Next | 35.5 ms | 56.5 ms | 108.1 ms |
| Ancestor fixture, Previous | 30.0 ms | 47.5 ms | 102.2 ms |

Across each basic click, total renderer time in paint application, visible collection and observer callbacks had separate medians of 0.3 ms, 1.0–1.2 ms and 0.4–0.6 ms. These steps accounted for little of the measured gap. Most idle inspection time followed the first sampled motion, and the renderer sometimes started an idle slice before that sample.

The separate per-element audit `settled-interaction-1796650948441` completed 12 themed clicks. It records repeat inspections by element identity within the same click. It compares paint declarations, transition guards and generated-layer rules. A missing result and a missing installed rule both count as no installed paint.

| Fixture and direction | Idle inspections | Repeated in the same click | Previous inspection was in viewport path | Repeats with changed rule output |
| --- | ---: | ---: | ---: | ---: |
| Carousel, Next | 361 | 256 | 256 | 0 |
| Carousel, Previous | 361 | 257 | 257 | 0 |
| Ancestor fixture, Next | 425 | 308 | 300 | 1 |
| Ancestor fixture, Previous | 425 | 312 | 304 | 0 |

The track style mutation queues a viewport inspection and an idle subtree scan. The ancestor fixture adds a disabled-state mutation and a second idle root within the track. Every measured repeat used the same sample generation. The basic idle scan had 104–105 elements the click had not inspected before, and the ancestor fixture had 113–117. Each basic idle result equalled the installed output. Identity and generation alone cannot justify skipping an idle inspection because the ancestor fixture changed a repeated output even without a new generation.

The repeat audit `settled-interaction-1796651039229` completed another 12 clicks with the same counts. For all three Next clicks in the ancestor fixture, the changed repeat removed an explicit rule from a label under the inherited-ink parent. The label's computed color and text fill stayed at RGB(124,175,244) before and after application, including two cases within the clipped window. All 60 clicks across the pass-only and two detailed series matched settled paint on the first sampled motion for the designated controls. The repeated rule difference shows that same-generation samples can have different outputs, while this observed change retained the computed paint.

Test a selective handoff from viewport sampling to the idle track scan. Keep the 104–105 further basic-carousel elements eligible and track dependent ancestry and generated layers. Compare the candidate against the ordinary scan at first motion, after idle and when previously uninspected content enters the viewport. Measure the saving with the per-element probe disabled.

### Reusing viewport samples in the idle subtree scan

The research copy shares a viewport result with the pending idle scan of the same single dirty root. It admits a plain empty inline-block span with no own rule, image, generated content, animation or shadow tree. It requires the same parent and sample generation, a matching authored paint signature and disabled-ancestor context, and a fresh sample. Authored DOM mutations discard the shared samples. The copy keeps the ordinary inspection for text, semantic wrappers and elements outside the recorded viewport batch.

The pilot `settled-interaction-1796651363382` matched 244 background inspections per basic carousel click and 243–244 in the far-reveal variant. The stock shadow audit found no case among the matched spans that required a paint rule. The candidate performed 117–118 further idle inspections in the eligible fixtures. The inherited-text fixture retained all 425 inspections. With an authored class change, the last card's swatch updates while clipped. A later transform-only movement reveals that updated color on the first sampled frame. The pilot compared clean, current Simulated Native and the candidate in headless Brave on Windows.

The two-block audit `settled-interaction-1796651429392` reproduced those counts and compared the clipped swatch across themed copies. It completed 36 main clicks and six far-card reveals, covering clean, stock and candidate. All six far reveals sampled RGB(166,18,72) on first entry, with the same paint after settling.

The two uninstrumented timing series `settled-interaction-1796651463348` and `settled-interaction-1796651524069` each completed 64 clicks in opposite condition orders. All sampled first-motion controls matched settled paint. Values below are medians of paired differences. Stock variation is the largest absolute paired difference between stock runs.

| Basic carousel measurement | Candidate minus stock (first / reverse) | Stock variation (first / reverse) | Candidate minus clean (first / reverse) |
| --- | ---: | ---: | ---: |
| Next, first motion | +6.3 / +18.8 ms | 10.7 / 10.3 ms | +23.8 / +34.4 ms |
| Previous, first motion | +15.2 / +18.0 ms | 9.3 / 23.6 ms | +28.2 / +26.8 ms |
| Next, task time through drain | −1.5 / +1.1 ms | 7.2 / 7.1 ms | +69.7 / +71.3 ms |
| Previous, task time through drain | +6.9 / +4.3 ms | 2.9 / 5.1 ms | +67.4 / +67.7 ms |

This handoff candidate stays in research. Comparing signatures during both passes avoided 244 classifications and added work to the visible pass. The measured first-motion differences were unfavorable in both orders, and the task-time measurements show no repeatable saving. The ancestor fixture, which admitted no samples, also showed no repeatable gain. Further tests of this candidate are unnecessary for an integration decision.

### First idle classification of plain text

The local candidate takes a shorter ink-only path for text-only block headings and paragraphs on an ordinary opaque light parent. It applies only to first inspections in the background document scan. The source snapshot, sample tracking and ink contrast policy are retained. The candidate excludes linked or interactive ancestry, explicit semantics, decoration, borders, effects, transitions and generated content. An inherited readable ink can yield no rule. Descendants with separate paint still go through the full classifier.

The preselected threshold is a repeatable saving of at least 10% of the matched stock-to-clean task time gap through queue drain, outside stock variation. Use the fixed streamed catalogue and 420px wheel with no concurrent stylesheet edit. The historical gap of 351–389 ms implies a starting target of roughly 35–39 ms. Keep near-reveal timing and paint in the comparison.

The two-block audit `first-wheel-refresh-drain-1796652294910` completed six visits with clean, stock and candidate. In each installed visit the guard matched 530 of 1,325 first background inspections. Stock shadow predictions had zero mismatched paint outputs, and the candidate took the shorter path for all 530. The generated marker, framed label and linked label exercised the fallback. The entering heading's first sampled paint matched its settled value and stock across both blocks. The existing tile and independent control also passed. All results are from local fixtures in isolated headless Brave on Windows.

The timing series `first-wheel-refresh-drain-1796652369150` and `first-wheel-refresh-drain-1796652408040` used opposite condition orders. Each completed 16 visits in four blocks, with a clean profile, two stock profiles and the candidate per block. All first and next tile reveals matched settled paint. The per-element audit and added controls were disabled.

| Median paired task time through queue drain | First series | Reverse series |
| --- | ---: | ---: |
| Stock minus clean | +399.2 ms | +341.4 ms |
| Candidate minus stock | +107.3 ms | +0.6 ms |
| Candidate minus clean | +529.5 ms | +352.8 ms |
| Largest absolute difference between stock copies | 153.4 ms | 153.7 ms |

The first series had higher candidate task time in all four blocks. The reverse series had differences in both directions. Using the cumulative renderer task counter at queue drain gave the same integration decision. These runs show no repeatable saving against the preselected threshold. The candidate stays in research. The measured variation also limits the power of this route to detect small savings. The audit establishes exact paint for these inputs and the benchmark establishes the outcome of this implementation. It does not isolate the cost of the new eligibility reads.

### Calibrating identical first-wheel runs

The calibration serves the same streamed catalogue and uses the same physical 420px wheel with no concurrent stylesheet edit. Both conditions load the identical Simulated Native renderer from the same directory and verify its identity in a fresh profile. Six adjacent pairs alternate AB and BA in each session. The second session reverses the starting order. First and following reveal samples still have to match settled paint.

The trace records disjoint renderer main-thread task windows from navigation to wheel arming, from arming through gesture completion, and from gesture completion until renderer queues drain. Each window also records elapsed time, Blink style/layout and idle-callback intervals, which are nested within main-thread tasks. The independent Task Duration counter retains the old armed-through-drain comparison. Count pairs within 35 ms alongside the median and maximum absolute differences. Use the 35–40 ms target from the cold-text experiment as the decision scale.

The pilot `first-wheel-refresh-drain-1796652972545` checked the trace boundaries. The full sessions `first-wheel-refresh-drain-1796652988244` and `first-wheel-refresh-drain-1796653015955` completed all 12 pairs and cleaned all 24 profiles. First and following reveal samples matched settled paint on every visit. The table excludes the pilot and compares absolute A/A differences.

| Window or counter | Median paired difference | Largest paired difference | Pairs within 35 ms |
| --- | ---: | ---: | ---: |
| Navigation to wheel arm | 9.8 ms | 54.7 ms | 11 of 12 |
| Wheel arm to gesture completion | 15.7 ms | 39.7 ms | 11 of 12 |
| Gesture completion to queue drain | 8.0 ms | 117.2 ms | 11 of 12 |
| Armed through drain, Task Duration | 23.1 ms | 158.1 ms | 9 of 12 |
| Navigation through drain, traced tasks | 17.0 ms | 211.6 ms | 10 of 12 |

The gesture contains the most main-thread work at a median of 309.9 ms, including 203.2 ms in idle callbacks. The largest A/A difference came after the gesture in the first reverse pair. That window differed by 117.2 ms, with 99.7 ms of difference in idle callbacks. The gesture itself and the initial load varied in that pair as well. This identifies the measured portion of the outlier and leaves the scheduling cause open. Starting the counter at navigation reduced the median variation and retained a larger extreme. Neither checkpoint supports a reliable 35–40 ms integration decision with the present run size and protocol.

Pause incremental candidates on this route. Keep the existing renderer and the reveal controls. Resume scoring when a new benchmark demonstrates lower A/A variability or a candidate targets a materially larger effect.

### Calibrating catalogue load without input

The next reference serves the same 300-card catalogue, the heavy stylesheet and the first-wheel fixture controls in a complete response. It sends no scroll or pointer input. The first checkpoint is the first frame callback after first contentful paint that observes the expected tile and independent control fills. The second follows document completion and an observed empty renderer queue in the installed conditions. The check compares the sampled and settled visible colors, tail paint, geometry, card count and scroll position. The visible checkpoint measures computed paint, with no compositor pixel claim.

Each block uses two fresh profiles with the same renderer fingerprint and a clean profile. Pairs alternate order and the second session reverses the opening order. The clean profile supplies a matched task-time reference. The trace separates navigation-to-visible tasks from visible-to-drain tasks. First contentful paint and elapsed times are reported independently of main-thread task time. This is a startup protocol with no input and a complete response. The paused streamed first-wheel protocol serves a different interaction workload.

The pilot `catalogue-load-calibration-1796654246847` validated the checkpoints. Full sessions `catalogue-load-calibration-1796654261951` and `catalogue-load-calibration-1796654290592` completed all 12 identical-renderer pairs and 12 clean references in headless Brave on Windows. The visible color controls matched settled paint, the tail was processed, geometry matched the clean reference, and all 36 visits ended at scroll position zero.

| Main-thread task window | Median stock-to-clean gap | Median identical-pair difference | Largest identical-pair difference | Pairs within 35 ms |
| --- | ---: | ---: | ---: | ---: |
| Navigation to sampled visible paint | +101.5 ms | 6.6 ms | 49.1 ms | 10 of 12 |
| Sampled visible paint to queue drain | +246.8 ms | 20.5 ms | 100.1 ms | 9 of 12 |
| Navigation through queue drain | +342.1 ms | 18.7 ms | 135.1 ms | 9 of 12 |

The largest gap and the largest variation are after the visible checkpoint. The themed median from visible to drain is 246.2 ms of main-thread tasks, with 215.4 ms in idle callbacks. The median identical-pair difference in elapsed time to first contentful paint was 22 ms, with a 116 ms extreme. Elapsed time to observed queue drain had a 39.5 ms median difference and a 230.4 ms extreme. These timing measurements have different boundaries and describe different outcomes.

This route removes scrolling from the workload and reduces the typical variation in total task time. It still leaves three of twelve identical pairs more than 40 ms apart, above the roughly 34 ms target implied by the measured gap. Close the incremental tuning phase with the stock renderer. Reuse these controls when a larger change can be measured or when the evaluation protocol can demonstrate lower tail variation.

#### Repeated idle inspections and paint marker writes

The 300-card catalogue provides a fixed load that reaches an empty renderer queue. In each stock audit (`catalogue-load-calibration-1796660463027` and `catalogue-load-calibration-1796660544400`), idle work classified 1,508 elements, including 194 visits to elements already classified during the navigation. Of those repeated inspections, 127 agreed with the installed paint rule and 67 changed it. The 127 equal-rule inspections accounted for 18.3 ms of measured classifier wall time in the second audit, including any browser work those reads triggered. Skipping every repeat would lose actual rule updates. The measured equal-rule population is small relative to the 34 ms route target, before paying for eligibility checks.

The candidate retained each inspection, the existing signature behavior and the 16-element batch. It applied changed idle rules directly at the end of local sampling, avoiding reattaching their old marker before immediately replacing or clearing it. The first audit reduced idle marker restores from 154 to 87 with identical inspection counts. In the second audit the candidate had 140 sampling removals and 84 restores, with 56 changed owned rules. Startup ordering produced 180 repeated classifications in that candidate visit while total idle classifications stayed at 1,508. The independently sampled settled paint digest matched across 1,509 elements, including selected computed paint properties, generated layers and geometry.

Two four-pair timing sessions used no detailed audit and reversed the opening order. All 24 visits reached the queue checkpoint with matching visible and far-catalogue paint controls in both themed conditions. The main-thread comparison is candidate minus stock through drain.

| Timing session | Paired task changes | Median change |
| --- | --- | ---: |
| `catalogue-load-calibration-1796660487086` | −3.4, +14.6, −3.9, −136.5 ms | −3.6 ms |
| `catalogue-load-calibration-1796660504332` | +158.3, −14.0, −13.0, −146.8 ms | −13.5 ms |

The cumulative browser task counter gave the same decision. Keep the candidate in research. The median gains fall below the 34 ms target and the typical 18.7 ms identical-pair difference, and individual results vary in both directions. The operation count confirms less DOM churn without establishing a usable performance gain. Spend the next attribution pass on work with enough measured cost to recover, such as repeated document-wide invalidation or a longer active scan with a stable workload. Keep startup and first-scroll responsiveness as separate outcomes.

An uninstrumented research copy also passed the source-scheme and apps-launcher controls in isolated Brave on Windows, including first-frame paint retention after marker removal and restoration in all three custom themes.

```text
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --idle-markers --inspection-audit --pilot
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --idle-markers
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --idle-markers --reverse
```

#### Cost of exposing the authored color scheme

This experiment uses the same fixed 300-card catalogue, the light browser preference, the 16-element idle groups and the checkpoint at an empty renderer queue. The original catalogue exercises per-element sampling under an authored root scheme of `normal`. A separate synthetic variant adds `:root { color-scheme: light }` and exercises removal and restoration of the root declaration. Keep the fully disabled stylesheet reads and all paint classification enabled. Use at least 35 ms saved on main-thread tasks through drain as the threshold for further candidate testing.

The diagnostic ablation disabled temporary local and root scheme writes. In the normal-root pilot `catalogue-load-calibration-1796661199681`, stock recorded 1,620 local target exposures and no root exposures. Omitting the writes saved 145 ms of task time. In the explicit-light pilot `catalogue-load-calibration-1796661206214`, stock made 96 root exposures and omission saved about 1.50 s. Both pilots changed the same native button background from RGB(38,38,38) to RGB(107,107,107). These timings estimate the size of the mechanism with changed paint. The sample of the initial full-pass computed root read took about 5–7 ms in those stock visits.

A local candidate used a light scheme marker for individual elements inheriting the extension override, leaving the global branch available before the authored scheme was identified. On the explicit catalogue, `catalogue-load-calibration-1796661302324` and `catalogue-load-calibration-1796661411278` saved 1.17–1.38 s of task time across eight matched stock/candidate pairs while retaining the computed paint and geometry digest on 1,509 elements. An intermediate reverse series stopped because its guard counted legitimate startup exposures before the authored scheme was identified. The corrected guard tests exposures after the known-light state. The independent inheritance probe `catalogue-load-calibration-1796661367267` added `body, #batch { color-scheme: inherit !important; }`. That CSS prevented the local marker from restoring the author's scheme for the native button. The candidate changed its background to RGB(107,107,107) and stays in research.

A second candidate keeps exposing the authored scheme on the whole document. It disables a separate root declaration using an attribute selector of the same specificity as the original root rule, avoiding CSSOM declaration writes during sampling. The two measured series retain the inheritance probe and reverse the opening order. All eight pairs preserved the catalogue paint and geometry digest, including first sampled and settled paint on the visible controls and the settled far tile. They reached queue drain with roughly 94–96 global exposures in both modes.

| Root selector session | CPU saved through drain, per pair | Median saving |
| --- | --- | ---: |
| `catalogue-load-calibration-1796661500259` | 316, 243, 24, 94 ms | 168 ms |
| `catalogue-load-calibration-1796661530264` | 35, 56, 31, 285 ms | 46 ms |

Elapsed time to drain improved in all eight pairs by 16–269 ms. Time to first sampled visible paint varied in both directions, from 122 ms earlier to 80 ms later. This catalogue sends no scrolling input and provides no compositor presentation measurement. The selector copy passed the apps launcher transition and paint retention checks. The modified source-scheme control starts with a plain authored light root and checks for the new temporary marker at frame boundaries. It passed inherited and explicit native colors, focus and restoration, frames and shadow roots, and sampled first-frame ink in isolated Brave on Windows.

The explicit-root identical-renderer calibration `catalogue-load-calibration-1796661619528` measured absolute task differences of 5–80 ms, with a median of 9 ms. Both selector medians exceed the 35 ms target, and the weaker session remains within the largest calibration difference. The eight gains justify keeping the root selector as the candidate for a first-scroll and original-page comparison. Keep it out of the shipped renderer while those checks remain pending.

```text
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=normal --pilot
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --pilot
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --local-scheme
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --local-scheme --reverse
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --local-scheme --scheme-inheritance --pilot
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --scheme-selector --scheme-inheritance
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --scheme-selector --scheme-inheritance --reverse
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --scheme-cost=explicit --scheme-stock-repeat --scheme-inheritance
```

### Public-page interaction check

The public check uses fresh anonymous Brave profiles, with Simulated Native Off separators and the same light browser preference as the clean profile. It waits for first contentful paint and a normal, scrollable page, then sends one 560px wheel gesture. Four adjacent pairs per page alternate clean and themed order. Source labels and screenshots are excluded from the capture. The trace measures dispatch-to-first-presentation latency and intervals between presented updates. Selected elements in the entering viewport strip record computed paint at first sampled visibility and after the gesture. This does not establish presented pixel correctness.

Use the paired measurements only when the armed node count is within 18%, height within 20%, landmark count within 25% and the time from first contentful paint to arming within 150 ms. Those checks bound workload differences on live pages. Dynamic resources can still differ. The Amazon attempt is retained independently from the alternate reference. The MDN article represents a public documentation workload.

The pilot `public-scroll-1796655313459` reached the normal BOOTH and MDN pages in both conditions. Amazon returned an HTTP 200 page without the storefront landmarks or a scrollable document in one clean visit. Its themed visit reached the storefront. Keep the Amazon attempt as an incomplete pair and use MDN as the second reference.

The early route `public-scroll-1796655391014` produced only one matched BOOTH pair and zero matched MDN pairs. Two BOOTH gestures did not settle within the required movement tolerance. MDN reached the fixed wheel finish but the page was at substantially different ages relative to first contentful paint between modes. The follow-up uses at least 800 ms after first contentful paint before arming, rejects pairs whose actual movement differs by more than 24px, and samples the visible strip inside main content when an individual element does not enter. This measures the first gesture at a controlled page age. It leaves the immediate post-FCP gesture unresolved. The follow-up also measures first scroll-event delivery relative to the same wheel dispatch used for the compositor metric.

The synchronized run `public-scroll-1796655538335` completed three matched pairs on each page, with all 12 profiles cleaned. Every visit scrolled 560px. Within-pair arming differences were at most 48.3 ms on BOOTH and 71.7 ms on MDN. The table shows medians per condition for presentation gaps and medians of paired themed-minus-clean differences for the other measurements.

| Page | First presented motion | First JavaScript scroll event | Presented update p95 gap, clean / themed | Main-thread tasks through the gesture checkpoint |
| --- | ---: | ---: | ---: | ---: |
| [BOOTH](https://booth.pm/ja) | +5.4 ms | −7.4 ms | 13.4 / 13.4 ms | +387.8 ms |
| [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/background-color) | −0.1 ms | +26.1 ms | 13.5 / 13.5 ms | +555.9 ms |

No synchronized visit had a presented interval of 24 ms or more. On MDN the first JavaScript scroll event was later in all three themed pairs by 18.3–27.3 ms. One of those pairs also had a 19.7 ms increase in first presentation, while the other two were within 0.2 ms. The themed MDN traces recorded 390–430 ms of style/layout during the gesture checkpoint window and the clean traces stayed below 1 ms. The style/layout intervals are part of main-thread task time and do not identify their individual callers. On BOOTH, the traces contain 202–247 ms in idle callbacks in the themed window.

The first sampled computed paint and the post-gesture sample matched for all 30 BOOTH samples and all six MDN strip samples. The MDN strip sampled the outer code-example element; it did not inspect the embedded document. This short run did not reproduce a consistent visible scroll slowdown at the tested page age.

#### MDN style and layout attribution

The follow-up on Windows used headless Brave (Chromium 158.0.8127.108) and measured main-renderer-thread `UpdateLayoutTree` and `Layout` from physical wheel dispatch through the gesture checkpoint. This window starts later than the previous arm-to-checkpoint metric. Three matched pairs in `public-scroll-1796657299185` recorded medians of 361.5 ms combined with Simulated Native and 0.1 ms in the clean browser. The themed medians were 333.4 ms for `UpdateLayoutTree` and 31.4 ms for `Layout`, calculated separately. The first and settled sampled computed paint matched on all six visits.

Two matched pairs in `public-scroll-1796657324876` captured native trace stacks and invalidations. In the themed runs, a median of 114.5 ms out of 368.6 ms combined was triggered at the `transitionDuration` read in `originalTransitionColors`. Geometry reads in viewport collection, signature sampling and artwork inspection also triggered updates. Paint-marker writes while applying and sampling rules repeatedly scheduled style invalidation. The stacks identify reads that forced pending work. They cannot establish that one writer caused every recalculation, and deleting the transition guard could move the flush to the next read.

Two further matched pairs in `public-scroll-1796657389886` disabled paint sampling and reveal geometry probes. They recorded 355.6–362.7 ms combined in the themed window and 0–0.3 ms clean. The combined viewport and idle `inspectLocal` scopes accounted for 164–166 ms per themed visit, with 150–167 ms outside the marked scopes. The first JavaScript scroll event arrived 13.5–17.9 ms later with the theme. The first compositor presentation did not arrive later in either pair. This validates the large browser-work gap without establishing a visible delay or a saving from any change.

The next candidate should reduce repeated style invalidation by grouping sampling-related paint-marker writes and authored-style reads where the current inspection order permits. Compare stock and candidate on the same wheel route, with clean Brave as a reference. Check style/layout, first presentation and scroll event delivery alongside first and settled paint, running transitions and a preservation control. Look for an actual reduction across the entire measured window so a flush moved to a different getter does not count as a saving.

```text
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn --pairs=3 --synchronized --layout-attribution
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn --pairs=2 --synchronized --layout-invalidations
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn --pairs=2 --synchronized --layout-attribution --timing-only
```

#### Larger idle sampling batches

The candidate doubled the Simulated Native idle inspection group from 16 to 32 elements. `inspectLocal` already groups marker writes ahead of authored reads within each batch. Increasing the group tests whether amortizing that invalidation over more elements reduces browser work. The candidate kept the 6 ms check between groups, the viewport path, the source-scheme rules and the transition guard. Accept only with repeatable route-level savings and preserved presentation cadence and paint. The gesture style/layout target was about 36 ms, roughly 10% of the measured clean-to-themed gap.

The timing-only run `public-scroll-1796659695058` matched three of four stock/candidate pairs. The candidate saved 19–84 ms of style/layout during the gesture in those pairs, with a median of 74 ms. Two matched candidate visits had a gap of nearly 40 ms between presented frames, while their stock visits stayed below 14 ms. This run's queue probe failed and supplied no drain measurement.

The paint-enabled run `public-scroll-1796659826023` matched all four pairs. The candidate saved 39–115 ms of gesture style/layout, with a median of 53 ms. Every visit captured one first-visible paint sample. The sampled first and settled paint matched exactly between stock and candidate on all four pairs. The candidate had no interval above 24 ms in this series; stock had one. First compositor presentation changes had both signs. The first JavaScript scroll event arrived later with the candidate in three of the four pairs by 8.3–24.5 ms.

Long tracing exceeded the existing 48 MiB limit while waiting for live MDN to settle in `public-scroll-1796659767014`. The final run kept the gesture trace bounded and sampled CDP renderer counters three seconds after the gesture checkpoint. Both modes still had queued work at that point. Over the common bounded window, the candidate used 136–260 ms less summed style and layout counter time, while total task savings ranged from −43 to +93 ms. The two clean reference visits from the completed series ran without the extension and provide the clean reference separately from the paired candidate deltas. The live page did not reach a verified end of drain.

An uninstrumented copy with the 32-element limit passed `check-source-scheme.mjs` and `check-apps-launcher.mjs` in isolated Brave on Windows. The source-scheme check covered first-frame shadow ink, a readable preservation control, focus and restoration. The launcher check retained transition guards and first-frame paint after owned marker removal, including the unowned control and decorative sprite, in all three custom themes.

Keep the 32-element batch in research. It reduces measured style/layout, and the total task time and cadence evidence are insufficient for integration. The next comparison should target repeated sampling or paint-marker changes while keeping the current batch budget. Use a fixed workload that reaches queue drain to verify a reduction in full-route task time, then repeat against the controlled public route.

```text
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn --pairs=4 --synchronized --layout-attribution --timing-only --idle-batch-candidate
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn --pairs=4 --synchronized --layout-attribution --idle-batch-candidate
```

#### Root selector on public first scroll

The public comparison uses fresh anonymous Brave profiles on Windows, the same desktop viewport and light preference, Simulated Native with Off separators, and the same 560 px physical wheel route. MDN's authored `light dark` root activates the global source scheme path. BOOTH's authored `normal` root serves as the local-sampling control after startup. Classify both pages by the renderer's recorded authored scheme and exposure counters. Use the paired shape, arming-age and final-scroll guards from the public route, and verify that the authored scheme agrees at both checkpoints.

Collect native input and presentation events through the two-frame gesture checkpoint. Read cumulative main-thread task counters from wheel arming through a common checkpoint three seconds after the gesture. Record whether the renderer queue still has work there, since live-page drain may be unbounded. Compare first-visible and settled computed paint for matching tags and document-space boxes. The sampled colors do not establish presentation-time pixels or cover unsampled elements and frames.

Run stock against itself in alternating order, then run the selector candidate with the same instrumentation in both opening orders. Use the stock-repeat spread alongside the 35 ms task target. Require preserved cadence and observed paint before integrating the candidate.

Discovery `public-scroll-1796662047464` recorded the authored routes in clean and themed Brave. It finished the selected page probes, and the original discovery command attempted to summarize them as gesture runs. The command now emits discovery records without gesture pairs. In the unchanged-renderer series `public-scroll-1796662117195`, MDN matched two of three pairs. Their absolute task-time differences through the tail were 32 ms and 266 ms. BOOTH matched one of three pairs and differed by 413 ms despite identical code. Arms that differed by more than 150 ms in time since first contentful paint were excluded. Both MDN profiles still had work at the tail.

The first selector series `public-scroll-1796662218943` matched all three MDN pairs. First-visible and settled probe colors agreed in all three pairs. The selector saved 68 ms of median task time through the tail, and one pair used 17 ms more. First presentation was later by 1.1–12.8 ms. Gaps near 40 ms occurred on two stock and two candidate visits. BOOTH produced no matched pair in this series, due to unequal time since first contentful paint or missing authored scheme at arming.

The reverse series `public-scroll-1796662313200` again matched all three MDN pairs. Median task time through the tail increased by 49 ms, with one pair saving 52 ms and two using 49 ms and 146 ms more. The three matched paint samples agreed with stock. First presentation changed by −7.0 to +0.4 ms, and two stock visits had gaps above 140 ms. Both MDN versions still had queued work at the common checkpoint in all six candidate pairs. The candidate performed more global exposures within that window, so the totals measure work within a fixed interval rather than the cost of completing the same queue.

BOOTH matched two reverse pairs. Both modes had zero global exposures during those routes. Their nine matched paint samples agreed and two samples were unmatched. Frame gaps stayed below 14 ms in both modes. The renderer task deltas through the tail were +922 ms and −220 ms with both queues idle by the checkpoint. This control shows that similar shape and page age do not ensure equal live workload.

Keep the shipped renderer as-is. The selector reduced CPU through queue drain on the local explicit-scheme catalogue. The public result changed direction between orders within the observed stock-repeat variation and produced no repeatable responsiveness gain. The sampled public paint checks matched, while the tests cover selected elements and do not establish original-page pixel equality. Close this optimization round with the local and public protocols retained.

```text
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn,booth --scheme-discovery --synchronized
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn,booth --pairs=3 --synchronized --scheme-selector --stock-repeat
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn,booth --pairs=3 --synchronized --scheme-selector
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=mdn,booth --pairs=3 --synchronized --scheme-selector --reverse
```

## Measurement queue

| Priority and scenario | Action and control | Primary measurement |
| --- | --- | --- |
| 1. First wheel during loading | Trigger the same physical wheel gesture at the same document milestone on the streamed catalogue. Cross theme on/off with an authored stylesheet edit/no edit. Keep a tile whose paint must change and an unaffected neighbour. | Time from arming the gesture to the first presented scroll update. Split it at browser input dispatch to locate time spent waiting. Record navigation-to-arm separately. |
| 2. Recent rendering repairs | Use the [mail icons](../fixtures/diagnostics/mail-navigation-icons.html) and [toolbar controls](../fixtures/diagnostics/document-toolbar-controls.html). Exercise their authored states and an ordinary control without the icon mechanism. Exercise the [repeating banner](../fixtures/diagnostics/booth-repeating-banner.html) and its compact and non-repeating controls. Compare current and 0.13.2 at the same geometry. | Cost of first inspection and repeated state changes, including how often each repair runs on ineligible elements. Record each version's expected appearance separately because these releases intentionally render some controls differently. |
| 3. Scrolling and carousel interaction | Repeat the window and panel routes above while cards load. Run a separate settled route. On the fixed carousel, click next and previous from matching positions and check newly exposed content. | Browser task time per completed route and through queue drain, frame gaps and first correct reveal. For the carousel, record click-to-first-motion and identify how motion was observed. |

Start with Simulated Native, separator emphasis Off and media dimming off. Compare 0.13.2 with current stock to assess release drift. Compare current stock with a site exclusion to estimate the cost of enabling the theme. A stock-versus-candidate comparison answers how much a proposed change saves. For shared code, repeat the affected cases in Soft dark and High contrast. Measure media dimming on/off separately if a media-heavy case implicates it. Native uses Chromium's own renderer and needs a separate baseline if a report concerns that mode.

## Run sequence

1. **Check the instruments.** Save the commit, worktree differences affecting the run, renderer and fixture hashes, browser build, OS, viewport, zoom, device scale, display interval, theme settings and profile/cache policy. Start with the local pilot below. Verify renderer identity, completed gesture, expected source and themed paint, trace timestamps and profile cleanup. The first-wheel driver and several imports currently exist only in the working tree. Preserve their exact revisions with the evidence. If an instrumentation anchor has drifted, repair the research copy and rerun the pilot.
2. **Measure ordinary variation.** Use identical fixed content and physical inputs. Keep fresh navigation, settled interaction and instrumented attribution in separate series. Before scoring a candidate, run stock against itself in both orders. Record every paired difference and its median and range. Use the largest absolute paired stock-repeat difference in the same metric and session as a conservative noise estimate. Alternate A/B and B/A, then repeat in a separate session starting in the opposite order. As a starting budget, use four pairs per session. Mark a noisy or order-dependent outcome inconclusive. Retain every attempted run with its status and reason.
3. **Attribute the delay.** Within the slow input window, identify which refreshes overlap the wait and what scheduled them. Count visited targets, unchanged signatures, reclassifications and changed paint rules. Break down time in style reads, classification, output writes and browser style/layout. Account for nested timings once. Estimate the maximum removable work on the critical path before choosing one intervention. Historical traces give a reason to start with full visible refreshes and signature checks. [Earlier attribution](PERFORMANCE-WEB-RESEARCH.md#which-operations-dominate-classification-before-the-first-scroll)
4. **Test one hypothesis.** Record the target metric, remaining gap, expected mechanism and smallest worthwhile gain before measuring. Compare one isolated candidate with current stock and the matched reference using equivalent lightweight instrumentation. For responsiveness, start with one measured display interval. For a CPU-only experiment, start with 10% of task time over the completed route. If a smaller, repeatable gap remains, set a target in milliseconds against that gap before the next experiment. Require the paired gain to exceed the chosen threshold and control variation in each session. Check through queue drain for work displaced beyond the gesture. A frame callback or a computed style alone cannot establish when pixels reached the display.
5. **Verify appearance and decide.** Check authored, first-motion, settled and restored paint, geometry, generated layers and a preservation control. Use presentation traces or filmstrips when the claim concerns visible frames. A faster first movement with stale colors fails. For a shared renderer change, exercise affected themes, interactions and separator levels. Run focused browser checks during iteration and the complete release verification before promotion. Use matched anonymous live visits only to confirm a claim about a real page. Record a changing storefront, missing presentation event or failed control as a limit on the conclusion.

### First local commands

From the repository root, run the six-visit pilot first. The next two calls each run four blocks of the three profile conditions crossed with edit/no edit. Each block also repeats one clean and one themed condition, alternating the edit state. The final commands attribute work in an instrumented extension copy and reproduce the dynamic scroll workload. Gesture-window task time is available in the baseline run. A through-drain comparison requires its own queue-drain check.

```powershell
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --pilot
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --reverse
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --full-refresh-study
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-study
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-study --drain-detail --reverse
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing --cold-text --cold-text-audit
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing --cold-text
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing --cold-text --reverse
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing --calibrate
node --experimental-websocket tools/research/first-wheel-refresh.mjs --gesture --baseline --drain-timing --calibrate --reverse
node --experimental-websocket tools/research/catalogue-load-calibration.mjs
node --experimental-websocket tools/research/catalogue-load-calibration.mjs --reverse
node --experimental-websocket tools/research/public-scroll-profile.mjs --pilot --sites=booth,amazon,mdn
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=booth,mdn
node --experimental-websocket tools/research/public-scroll-profile.mjs --sites=booth,mdn --pairs=3 --synchronized
node --experimental-websocket tools/research/scroll-during-load.mjs
node --experimental-websocket tools/research/repair-rejection-profile.mjs
node --experimental-websocket tools/research/repair-rejection-profile.mjs --reference
node --experimental-websocket tools/research/repair-rejection-profile.mjs --reference --pilot --resource-trace
node --experimental-websocket tools/research/repair-rejection-profile.mjs --resource-phases
node --experimental-websocket tools/research/repair-rejection-profile.mjs --resource-phases --literal-black
node --experimental-websocket tools/research/repair-rejection-profile.mjs --resource-phases --shared-sprite --verify-crops --pilot
node --experimental-websocket tools/research/repair-rejection-profile.mjs --resource-phases --shared-sprite
node --experimental-websocket tools/research/repair-rejection-profile.mjs --resource-phases --shared-sprite --reverse-sprite
node --experimental-websocket tools/research/settled-interaction-profile.mjs --pilot --film
node --experimental-websocket tools/research/settled-interaction-profile.mjs
node --experimental-websocket tools/research/settled-interaction-profile.mjs --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --attribute
node --experimental-websocket tools/research/settled-interaction-profile.mjs --audit-skip
node --experimental-websocket tools/research/settled-interaction-profile.mjs --audit-skip --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --style-reads --verify-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --style-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --style-reads --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --paint-phases
node --experimental-websocket tools/research/settled-interaction-profile.mjs --paint-phases --sample-paint-phases --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --background-reads --verify-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --background-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --background-reads --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --paint-groups --verify-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --paint-groups
node --experimental-websocket tools/research/settled-interaction-profile.mjs --paint-groups --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --drain-profile
node --experimental-websocket tools/research/settled-interaction-profile.mjs --drain-profile --drain-targets
node --experimental-websocket tools/research/settled-interaction-profile.mjs --drain-profile --drain-targets --reverse
node --experimental-websocket tools/research/settled-interaction-profile.mjs --idle-handoff --verify-reads
node --experimental-websocket tools/research/settled-interaction-profile.mjs --idle-handoff
node --experimental-websocket tools/research/settled-interaction-profile.mjs --idle-handoff --reverse
```

These are research runs. The [verification workflow](REPORTING-AND-FAST-TESTING.md) covers focused checks and `npm.cmd run verify -- --browser`. A newly observed rendering defect also enters the [regression collection](WEBSITE-THEME-RENDERING.md) with its trigger and preservation control.

The baseline runs use fresh browser profiles, Chromium presentation tracing and stock renderer code. The settled runner opens both fixtures within the profile for a condition and block. The `clean` condition starts with extensions disabled and verifies the absence of extension targets. The `source` condition loads the extension and creates a site exclusion. The `chromium` condition uses Simulated Native. The runner checks renderer identity for installed conditions, authored paint equality across clean and excluded profiles, and paint at the first sampled reveal. It stores timing and profile cleanup in `results.json` in the printed run directory. The paint checks sample computed values at frame callbacks. They do not verify presented pixels.

## Progress and handoff

Update the relevant row after each series. Record the date, command and run ID, attempts/completions, paired effect and variation, visual evidence, decision and next action. Keep raw records in the run directory and summarize the result here so another checkout can recover the decision. For an incident, track local reproduction, candidate verification, extension integration and original-page confirmation independently.

| Work item | Status on 7 December 2026 | Evidence or next action |
| --- | --- | --- |
| Version comparison during loading scroll | Measured locally | 11 completed visits in `version-scroll-1796480174232`. Version drift remains inconclusive. |
| Authored-page reference | Measured locally | Two complete 32-visit series with matched blocks and repeat controls. The 269–328 ms range of additional task time across blocks identifies a repeatable cost on the first-wheel workload. |
| First wheel and stylesheet refresh | Attributed locally | Latency remains inconclusive. The traced full pass during the gesture occurs only with an edit. |
| First idle inspection and queue drain | Attributed locally | Initial inspection dominates both workloads. The edit nearly doubles idle signature cost. Two lightweight series confirm a large gap to the clean profile and show variable expensive tails. |
| Cost of recent repairs | Measured locally | Empty-return costs across 15 timed helpers fall below the initial route-level target. Matched clean, excluded and themed profiles examine other startup work. |
| SVG resource preparation | Measured locally | Sharing the Google Docs sprite serialization saves 11–12 ms in the preparation stage and falls short of the route-level threshold. The Kotlin literal-ink candidate moved most first-canvas work to the mask. Both remain in research. |
| Settled scroll and carousel | Measured locally | Two guarded sessions reproduced the carousel cost in both directions. Settled vertical scroll remained close to the clean reference. |
| Candidate selection | Audited locally | Most paint outputs stay unchanged. The disabled-ancestor guard catches the observed misses and adds to an already costly signature. Profile the remaining local inspection cost and look for work that can be shared within the current pass. |
| Computed-style handle reuse | Measured locally | Two balanced runs found no repeatable interaction improvement. Profile computed property access and paint classification separately. |
| Paint decision and property access | Attributed locally | Full and one-in-four probes agree on repeated reads. Base paint has the most repeats. Measure single-inspection property reuse as a separate candidate, with checks for values that can change within a sample. |
| Background image value reuse | Measured locally | Exact paint audit passes the synthetic controls. Timing results change with run order and the candidate stays in research. |
| Grouped paint checks | Measured locally | Exact output matches including the positive Maximum control. The basic carousel first-motion benefit is within stock variation. Attribute the remaining work through queue drain. |
| Settled carousel queue drain | Attributed locally | Idle inspection after first motion costs 32–37 ms in the basic fixture. It repeats 256–257 inspections with the same rule and reaches another 104–105 elements. The ancestor fixture has one same-generation rule change, with stable computed paint in the observed case. |
| Viewport-to-idle sample handoff | Candidate rejected locally | The far-reveal and inherited-ink controls pass. Full-signature validation increases first-motion delay and does not reduce task time through drain consistently. |
| First idle classification of plain text | Candidate rejected locally | The shortcut replaces 530 full classifications in the audit. Two timing series show no repeatable drain saving. The first sampled heading and fallback controls pass. |
| Streamed first-wheel reference calibration | Measured locally | Two A/A series show a typical 23 ms difference through drain and a 158 ms extreme. Pause small candidates on this protocol. |
| Catalogue load without input | Measured locally | Twelve stock pairs show 18.7 ms typical task variation and a 135.1 ms extreme. The largest clean gap remains after visible paint. Close incremental tuning on the current protocols. |
| Public first scroll after first paint | Measured on BOOTH and MDN | Six matched pairs preserve sampled paint. MDN delivers JavaScript scroll events later with Simulated Native and keeps the measured compositor cadence. Amazon remains incomplete. |
| Public MDN style and layout | Attributed in part | Seven matched pairs across three trace configurations. The transition guard repeatedly forces pending style updates, and paint-marker writes repeatedly invalidate styles. Evaluate reducing invalidation before changing the guard. |
| Larger idle sampling batches | Candidate kept in research | Seven matched pairs reduced gesture style/layout. Task savings varied in the bounded tail, with both modes still busy. Measure a reduction in repeated sampling under the current scheduling budget. |
| Idle inspection repeats and marker writes | Candidate kept in research | The catalogue audit removed 67 restores at equal inspection counts. Two matched series reached drain without clearing the route threshold. Of the 194 stock repeats, 67 changed their installed rule. |
| Authored color-scheme exposure | Attributed and measured locally | The explicit-light root makes repeated global style work costly. Local exposure fails authored inheritance. Root selector exposure preserves the measured paint and reduces CPU in eight catalogue pairs. |
| Public source-scheme selector validation | Candidate not integrated | Six matched MDN pairs preserved sampled paint. Through-tail CPU changed direction between orders within stock-repeat variation. BOOTH supplied two normal-scheme candidate controls. |
| Candidate verification and live confirmation | Conditional | Record local timing and visual outcomes, extension verification and live applicability. Reject, retain for further study or promote according to the evidence. |
