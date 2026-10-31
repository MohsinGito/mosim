# Paid UA: how ads win installs that stay

Read before any paid ad (video, static, playable). Researched 2026-10; sources in `ua-sources.md`.
Genre playbooks: `genres.md`. Testing and learning: `ua-testing.md`. Briefs and copy: `ad-brief.md`.

## Five truths

1. **The ad is the targeting.** Meta, TikTok and Google pick who sees an ad from who reacts to it. Interest targeting
   is mostly gone. A meme hook finds meme fans; a fake puzzle finds puzzle fans. They install cheap, meet a
   different game, and leave. (Meta 2025, Seufert/MDM)
2. **Show the game they will play in minute 1.** The ad's promise must match the first minutes of the real game.
   That keeps D1 up and is what the UK ASA now demands (Evony 2024: real footage of a side mode was still banned).
3. **Judge on cost per retained player, not CPI.** CPI $1 at 2% D30 costs the same per kept player as CPI $4 at 8% D30.
   The highest-IPM ad is often not the one that keeps players (AppsFlyer 2025).
4. **Different concepts, not small edits.** Meta groups ads that look alike and treats them as one; a colour swap or new
   caption reaches nobody new. Diversify by motivation, hook, format, person (Meta 2025, TikTok).
5. **Volume beats polish.** Top 2% of game creatives take ~53% of spend (AppsFlyer 2025). You find winners by testing
   many cheap concepts, then spend on what showed signal.

## Diagnose first

When the user says ads "don't work", ask for numbers per ad before making anything:
network, country, spend, impressions, 3 s views, CTR, installs (IPM), CPI, store CVR, D1, D7. Then read the funnel.

| Symptom | Likely cause | Make |
|---|---|---|
| Low hook rate (3 s views ÷ impressions under ~20-25%) | first frame doesn't stop the thumb: logo, slow start, unclear subject | 3-5 new first 3 s on the same body |
| Good hook, low hold | body is slow or breaks the hook's promise | cut dead time, show escalation, keep the hook's premise going |
| Good hold, low CTR | fun to watch, no "I want to play" | show the player's taps and choices, a challenge or question, a clear end card |
| Good CTR, low store CVR | ad and store page don't match, or a weak page (rating, first screenshot) | store screenshot 1 = the ad's hook (custom page per concept); check rating |
| Cheap CPI, bad D1 | the ad promises a different game | ads of minute-1 gameplay; judge on cost per D1/D7 player |
| OK D1, bad D7 | product depth or FTUE | not a creative fix; say so |
| High CPM | low quality/engagement ranking, narrow targeting, costly geo | native/UGC look, broad targeting, compare to the geo baseline |
| Winner's IPM falls at flat spend | fatigue | new hook or new concept, not a re-crop |
| One ad gets all the spend | normal for automated campaigns | don't call the unspent ones losers; test them in a forced split |

No game-specific hook-rate benchmark exists. Compare a game's concepts against each other.

## Benchmarks (directional; channel, OS and geo differ a lot)

| Metric | Number | Source |
|---|---|---|
| IPM, all games | ~8.6 | Adjust 2025 |
| IPM by genre | racing ~16, casual ~9.7, RPG/sim ~3.9, idle RPG ~2, casino ~5 | Adjust 2025 |
| Store CVR (US) | App Store ~8.6%, Google Play ~16% | AppTweak 2025 |
| D1 | median ~22%, top 25% ~26-28% | GameAnalytics 2025 |
| D7 | median ~4%, top 25% ~7-8% | GameAnalytics 2025 |
| Rating | 3.6 → 4.2 stars ≈ +60% store CVR | AppTweak 2025 |
| Casual CPI | iOS ~$1.41, Android ~$0.14 | Liftoff 2025 |

CPI sources disagree (Adjust $0.56 vs Singular $1.24 global). Never quote a benchmark as a target without its source.

## Hooks: who they bring

| Brings real players (better D7) | Brings curious-but-wrong installs (high IPM, weak D7) |
|---|---|
| hard challenge, "can you…?" question | excitement-only highlight reels |
| the player succeeding; fail → fix with real gameplay | fake or side-mode minigames |
| competition and social (midcore) | AI or meme hooks unrelated to the game |
| completion: finishing a set or collection (casino, collectors) | movie-star celebrities |
| UGC gameplay reviews (under-used: <5% of casual spend) | shock or innuendo cut to calm gameplay |
| the real level, target, character or core loop | bold-statement hooks on social |

(AppsFlyer 2025, Naavik 2025, mobilegamer.biz 2025, Deconstructor of Fun 2026)

A gag or story opener is fine when it lands on the core loop by 3 s and fits the game's world (`memes.md`).

## Video rules

- Hook by 3 s (Meta, TikTok); AppLovin's skip button shows at 5 s.
- Make 15 s and 30 s of each concept; RPG and strategy story cuts run 31-59 s. Portrait first (Google: +60% conversion vs landscape).
- Works sound-off (captions, a visual story) **and** sound-on (VO, real game SFX, music). Meta's study of 1.1M app ads:
  9:16 + audio + a person + text overlays = -16% CPA.
- Paid feed ads may carry short text on gameplay: hook line and key beats. Store videos stay clean.
- Show hands or taps sometimes: it says "you play this".
- End card: separate from the last frame; logo + one clear action. Test the end card as its own variable.
- UGC and creators: TikTok's top Spark Ads are 87% creator-led. A person reacting to real gameplay is cheap and works.
- Ad networks (AppLovin, Unity) show ads inside other games: gameplay footage and playables fit; UGC fits social.

## Fake, fail and side-mode ads

| OK | Not OK |
|---|---|
| a real loss in the core loop | a fail in a mode most players never reach |
| a minigame that is in the first minutes and common later | "not actual gameplay" small print (doesn't save it) |
| cinematic or AI opener clearly not gameplay, then real gameplay | AI or edited footage shown as gameplay |

ASA bans: Playrix 2020, AppQuantum 2022, Evony 2024. Google Play bans ads that don't reflect the app (2022).
Last War's minigame ads scaled installs but its D7/D30 was 11/4% vs Whiteout's 17/8% (Naavik 2025).
If the hookiest thing isn't in the game, tell the user: build it into the FTUE, or don't advertise it.

## Store match

- One custom store page per concept family (iOS CPP, up to 70; Play custom listing, up to 50, linked by ad group ID).
- Screenshot 1 and the preview video show the ad's hook: same moment, character, colours, words.
- Expect a real but modest CVR lift (independent data: +8-23%; Apple's +156% is its own number).
- Good CTR, bad CVR: fix the store page before making more ads.
