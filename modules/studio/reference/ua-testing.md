# Testing ads and learning from them

We make the ads; the user runs them. This file is how we plan a test set, name it, read results and feed the next round.

## Concepts and variants

| Term | Is | Example |
|---|---|---|
| Concept | one idea for one player motivation | "weak hero → boss melts" (power) |
| Variant | a visibly different execution of it | new hook, new person, new format |
| Tweak | colour, caption, trim | Meta treats it as the same ad: don't count it |

- Early (no winner yet): ~80% new concepts, 20% variants. A winner in hand: go deep on it, keep ~20% exploring (Lancaric 2025).
- Max 3 variants on a concept; none better → drop the concept, not the format.
- Iterate in this order: hook (changes who stops) → visual → format → copy/CTA.
- Small-studio pace: 3-5 new concepts a week + 2-3 hook swaps on the current winner. Statics first to test an angle cheaply; video once it shows signal.
- Expect ~1 in 10 new concepts to win, ~1 in 4 variants of a winner (practitioner rates).

## A test set (what one job delivers)

Per concept: one body, 3-5 different hooks, 15 s + 30 s, 9:16 + 4:5 (+ 1:1, 16:9 for Google), and 2-3 statics of the same angle.
Each hook is a different opening move, not a re-word (`ad-brief.md`).

## Names and tags

`<game>_<concept>_<hook>_<format>_<len>_<ratio>_v<n>`, e.g. `lw_weakstrong_bossmelt_vid_15_9x16_v1`.
Keep a tag row per ad in `$G/ads-log.md`: concept, motivation, hook type, format, length, person y/n, gameplay segment, end card.
Read winners by tag, not by single ad.

## Network setup hints (tell the user; we don't run accounts)

| Network | Test how |
|---|---|
| Meta | Creative Testing tool (5-10 ads, even split) or a separate testing campaign with ~20% budget; winners move to the main Advantage+ app campaign. Launch weekly. Don't edit a live ad (resets learning); add new ones |
| TikTok | 3-5 clearly different creatives per ad group; refresh by adding to the same group |
| Google App | 20 images + 20 videos (all ratios) + text lines; add assets, don't swap all; budget ~50x target CPI |
| AppLovin / Unity | video + playable or interactive end card; hook before the 5 s skip |

## When to judge

- Hook rate first (needs few impressions): kill weak hooks early.
- ~50 installs per variant before calling IPM (Unity), ~3-5 days.
- Final call on D7 retention and cost per retained player, in the real target geo. Cheap-geo IPM is a first filter only.
- Under ~$500/day you can't optimise for purchases; optimise for installs or an event and check retention by hand.
- Ads the platform didn't spend on aren't losers: retest the ones you believe in, in a forced split.

## Fatigue

Signal: IPM falls while spend holds; CTR down, CPM and frequency up. Bigger spend tires an ad faster.
Refresh with a new hook or a new concept, never a re-crop. Have the next set ready before the winner dies.

## Learning log (`$G/ads-log.md`)

Every game keeps one. After the user shares results, add:

```
## 2026-11 · <test set>
| ad | hook rate | CTR | IPM | CPI | CVR | D1 | D7 | verdict |
Winners: <concept> — why (which element)
Losers: <concept> — where in the funnel it died
One-metric wins: <ad> — e.g. hook rate high, nothing else (a lead to build on)
Next: <concepts to make next, ranked by evidence>
```

Judge concepts, not ads: three executions failing says the concept is wrong; one says the execution was.
Start every new ad job by reading this log. No log or no numbers yet? Say so and plan a first test set.
