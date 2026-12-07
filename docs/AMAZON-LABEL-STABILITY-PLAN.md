# Amazon label flicker investigation

**Question.** When Simulated Native processes an image card, does the user see a temporary background behind the label? If so, which stage determines how long it remains visible, and can a warm thumbnail cache shorten that interval?

The Amazon.es experiments found faster thumbnail preparation on identical artwork. Starting a storage read earlier shortened the measured fallback-rule interval for four of fourteen matched labels. The runner timestamps rule application and checks settled pixels. A rule can be replaced before the browser presents it. The reported live flicker still needs attribution. [Prior measurements](PERFORMANCE-WEB-RESEARCH.md)

## 1. Establish a visible reproduction

Use the existing Amazon image-label fixture and thumbnail runner. Preserve the image delivery, crop, label ancestors, viewport, zoom, theme and separator setting. Record a navigation and a first scroll separately in isolated Brave on Windows. Capture the plain page, stock Simulated Native, and a nearby label without an image dependency. Check the element and its generated layers to identify which paints the background.

Capture a timestamped filmstrip cropped around the label. Use a local positive control that deliberately holds the fallback across several display intervals to verify that capture detects it. Record capture gaps and bound the transition between the last fallback observation and the first settled observation. Count presented frames only when presentation evidence covers each frame. Report ambiguous or missed transitions as inconclusive. If only the positive control reproduces, seek a closer source-matched example before changing the renderer.

## 2. Isolate the effect of persistence

Compare cache bypass with verified warm hits using the same experimental build and instrumentation. Keep browser HTTP cache state equivalent, match image bytes, media type, dimensions and label geometry, and keep the warm-up outside scoring. Use the existing same-URL replacement control to check that changed artwork produces a miss and correct final paint. Include an empty persistent cache to measure the cost on a first visit.

Run six paired repetitions in each order on the fixed fixture. For each pair record visible fallback occurrence and duration bounds, first visible label, final stable paint, and first-scroll frame intervals. Align these observations with image response, byte verification, thumbnail readiness and rule application on one timeline. Report individual paired differences, median, range, and missing observations. Repeat stock against itself to estimate timing variation.

## 3. Choose one intervention

| Observation | Next experiment |
| --- | --- |
| The thumbnail is ready while the fallback remains visible | Trace the notification, queued renderer work and next presentation. Test one change to the measured delay. |
| A visible fallback starts before verified image bytes are available | Examine the source of the initial background and test whether the current fallback is necessary for readable text while waiting. |
| The plain page or the unrelated label shows the same transition | Trace authored styles, image reveal and theme handoff before attributing it to thumbnail processing. |
| Only internal timers improve, or capture cannot resolve the difference | Keep persistence experimental and record the measurement limit. |

## 4. Confirm on Amazon and decide

Take a candidate to the anonymous storefront only after the local comparison shows a median improvement of at least one measured display interval in both orders, exceeding stock-repeat variation and capture uncertainty. Verify settled text, background, geometry, unchanged artwork and changed artwork, and check first-scroll timing for regressions. Register any newly reproduced mechanism and preservation control in the rendering gallery.

On Amazon, alternate visit order in two independent sessions. Score uniquely matched images and label contexts, report total visits, hits, matches and inconclusive captures, and retain the existing live-label privacy settings. Treat too few matches as inconclusive. A production change requires repeatable improvement in visible paint in both sessions and passing preservation checks. Evaluate any page-load claim separately. Record the tested source fingerprint, browser, settings, results and decision in the performance research log.

## Local outcome

The compositor filmstrip reproduced a temporary contrast backing on the modeled subtitle. The plain page lacked that transition. Holding image sampling also reproduced the backing after the first wheel reveal. Normal wheel capture left the duration inconclusive. Both cache runs saved thumbnail work, and the visible timing comparison fell short of the live confirmation gate. The current hypothesis for the reported storefront flash remains open. [Measurements and decision](PERFORMANCE-WEB-RESEARCH.md#presented-label-fallback-on-the-fixed-amazon-derived-fixture)
