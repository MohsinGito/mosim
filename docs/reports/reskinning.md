# How do studios reskin games and update their stories, and how can AI in Mosim do it well?

> **Date:** 2026-11-19 · **Depth:** standard · **Sources used:** 40 · **Overall confidence:** Medium-Low (rules and policies High; savings numbers mostly vendor claims)

## Short answer
Reskinning means keeping a proven game's code, rules and numbers and changing its look, sound, names and story. Big studios do it all the time, but quietly. They test themes with ads before building, swap art through data each season, and add story in small chapters on a fixed schedule. Small studios buy templates and swap art in days, but stores and web portals now reject games that only change the art. AI makes the art and text swap much faster. Its weak spots are keeping one style and one character consistent across many images, and keeping the story consistent. For Mosim, the strong move is a guided "new theme" or "new chapter" job. The agent first locks a style anchor, then redraws every image at the same size and in the same place, rewrites only the words while the game's structure stays fixed, and checks the result in the running game.

## Key findings

### How big studios do it
1. **They test the theme before building it.** Hypercasual publishers first run ads with a mock gameplay video and read the click rate. Then they build a 2-3 minute prototype and measure cost per install (CPI) and retention. Ducky's CEO says developers "test 40 projects (and shut down 39)" [6]. Supersonic gives retention targets of D1 40-50% and D7 10-15% [7]. In one art test, the simplest of three looks beat the worst one by +50% installs per thousand ad views and −84.4% CPI. In a survey, people chose a different "favourite" than the one that actually won [8]. Art-testing guides advise testing one thing at a time [9]. *(Medium: one vendor test, sample size not given)*
2. **Seasonal reskins are data swaps, not code changes.** Unity's official Seasonal Events sample loads each event's images and objects as downloadable bundles, and a remote setting picks which event is live [14]. Remote delivery only works if it was set up before launch: a remote path, a remote catalog and an update build [15]. *(High, official docs)*
3. **Whole games get reskinned, and studios also sue over copies.** Zynga's *Merge Magic* is widely called a reskin of *Merge Dragons*, with nearly everything but the art and text the same [11]. A Paris court ordered Rollic (Zynga) and Hero Games to pay €125K and pull *Wood Shop* for copying Voodoo's *Woodturning*. Voodoo's legal consultant says it sends takedown notices "almost every day" [10]. Copying the rules is common practice; copying the look and the name is where courts step in. *(Medium)*
4. **Slot games are the most reskinned genre, and that model is fading.** The provider builds the math and backend, and operators change "branding, themes, promotional content" [13]. Yggdrasil's CEO: "Players don't need another 100 versions of effectively the same game." He says reskins exist because "games take months and significant money to develop", and his studio now uses a faster pipeline aiming for two new titles a month [12]. *(Medium, one CEO's view)*
5. **Story at scale is small chapters on a fixed rhythm.** Fortnite groups seasons into chapters and saves live events for big turning points. Since 2023 it has added month-long mini-seasons, and in 2026 it used a short "story moment" between seasons [18][19]. In Homescapes, players unlock chapters by beating levels. The launch had 3 main characters and over 30 supporting ones, built over 18 months [39]. Playrix's creative director said "We don't have a secret sauce… Our priority here is the quality of the story" [39]. Playrix live-ops teams are reported at 100-300 people, depending on the year [17]. King reports Candy Crush grew from 65 levels to over 21,000 [16] (search summary only, not confirmed on the page). *(Medium)*

### How small studios do it
6. **"Buy a template, swap the art, publish" is cheap and often low-earning.** Template prices range from $20 to about $2,000 [21][22]. Buying usually gives a license to use the code, not to own it, sometimes with a cap on how many reskins you can make. The usual swap list is icon, name, package ID, art, sounds, ad IDs, then export [21]. Forum sellers say the art and the title decide whether it sells, and that reskins struggle to rate above 3 stars [21]. *(Low-Medium, anecdotes)*
7. **One documented money case is real but grim.** One developer released 8 template games on Steam in a year. They spent about $5,000 and took in $42,886, mostly from Steam plus bundle sales. Revenue per game ranged from $590 to $9,564, and sales dropped quickly. They also used misleading tactics such as bought reviews and look-alike thumbnails [20]. *(Low: self-reported, one person)*
8. **Web game licensing is built on reskins.** MarketJS sells HTML5 games at $999-$3,999 per title for one domain, without source code, and does reskins as a paid service. It claims a reskin "can be available within 1 to 2 weeks" and that building from scratch costs "at least twice as much" [22][23]. *(Low, vendor claims)*
9. **Stores and portals now block art-only reskins.** Apple says: "Don't create multiple Bundle IDs of the same app" (offer the variations as in-app purchases instead). It also says: "Don't submit apps that are indistinguishable from what's already widely available". Repeat offenders risk removal from the developer program. Apps made from a commercial template are rejected unless the content owner submits them [1]. Developers quote rejection notices about a "similar binary, metadata, and/or concept" [2]. Google Play bans many apps with "highly similar functionality, content, and user experience" [3][4]. Poki says: "Templates and asset flips with little modification don't qualify as original work", and "AI art doesn't make a clone original" [5]. *(High, official text)*
10. **Common technical traps.** Swapped textures that are far too big (for example 4096×4096 for a 128×128 icon) slow the game, so compare memory and frame time against the original [24]. Code and art are often licensed separately, so check each one [22]. Two more problems are common practice but have no measured source: hard-coded text left in the old theme, and new art whose size, pivot or hitbox doesn't match the old.

### How AI helps
11. **Style models give consistency and speed.** Scenario-type tools train on about 15-50 curated images of one style [25]. InnoGames' head of art says it lets them "shorten our production time, stay consistent with our styles and quickly test new ideas" [25]. Rovio fine-tuned image models for Angry Birds assets. A secondary summary credits this with an 80% cut in time on season-pass backgrounds [26]. Layer.ai claims 2-8× faster art [27]. *(Low-Medium: vendor case studies, no audited numbers)*
12. **Consistency across many images is still the weak spot.** Image-edit models drift between frames, for example a jacket losing a pocket or a bag turning into a backpack. One unofficial FAQ says they hold 1-2 characters well and fail with 3 or more [29]. The working fix is one anchor image, a fixed canvas size, and asking for things that must match in the same request [30]. No measured test was found on keeping sizes, pivots or silhouettes across a full sprite set. *(Medium)*
13. **Ad creatives are where publishers use AI most.** Voodoo makes about 25,000 creatives a year, and its job ads ask for AI-made variants and a 2× faster pace [28]. Sett, a $27M startup that counts Playtika as a customer, claims 15× faster and 25× cheaper creatives [40]. *(Low, self-reported)*
14. **Voice and translation costs fall, but people still review the output.** Vendor figures put AI voice at about 95% cheaper per second than human recording. ElevenLabs' own games guide gives no numbers and still advises human review for main content [31]. *(Low)*
15. **Story rewrites hold together only with a fixed structure and a story bible.** Research finds unguided AI writing "fail[s] to adhere to the world and maintain logical coherence". What works is tracking game state plus a story bible the model looks up. Adding more and more rules eventually hurts both coherence and creativity [32]. The pattern people suggest is to keep the story graph fixed (scenes, choices, ids), let AI write only the text, and check it against the structure [32]. *(Medium, research)*
16. **Coding agents are good at "retheme" refactors, but they leave leftovers.** A game-jam team re-themed an existing game in one day, because swapping text and assets is systematic work [33]. In a Claude theming write-up, some colours stayed hard-coded and skipped the theme until a second fix [34]. The lesson: after a reskin, search the game for anything still in the old theme. *(Low, blog posts)*
17. **Visible AI carries risk, and undisclosed AI is worse.** By a third-party count, about 50% of new Steam games in Oct 2026 disclosed AI use [35]. *Crimson Desert* shipped AI prop art without disclosing it, then apologized and promised to replace it, though it still sold 2M copies on day one [36]. 52% of developers say gen AI harms the industry [37]. In the US, purely AI-made art can't be copyrighted, but human selection and editing can be protected [38]. *(Medium-High)*

## Still unclear
- **No hard CPI data on theme tests from a big studio.** The only measured result is one vendor's test [8].
- **No audited time or cost savings for AI reskins.** Every percentage above comes from a vendor or a secondhand summary.
- **No test of AI keeping sizes, pivots and silhouettes across a whole game's art.** This matters most for reskins and is unmeasured.
- **Copying a style is a legal grey area.** Nothing solid was found on liability for imitating another game's style.
- **How Fortnite and Playrix writers actually work.** Only the rhythm (seasons, chapters, events) is public, not the process.
- **The current Google Play wording** was read only through older posts and forums.

## What this means
- **A reskin should be a different game to the player, not just new paint.** Stores and Poki reject art-only flips [1][3][5]. A theme that ships *inside* one game (a seasonal event, a world, a skin pack) is allowed and is how big studios do it [1][14].
- **Test the look before redrawing everything.** Two or three style options shown as ads or screenshots cost far less than a full redraw, and players' choices can differ from what wins [6][8].
- **Lock the style first, then redraw in batches.** One approved anchor image, then grouped requests that keep each original's size and placement [25][30].
- **For story, keep the structure and change only the words.** Ids, scenes, choices and unlocks stay the same; the AI writes new text against a story bible and is checked against it [32].
- **Always end with a sweep for leftovers** in the running game: old text, old colours, mismatched sizes, oversized files [24][34].

## For Mosim
Mosim already has most of the pieces: the game's numbers and content live apart from its code, the Look card and its style anchors guide every art request, a world doc holds the lore, audio is mapped by moment, Scenarios jump to any situation, and Studio makes ads and screenshots. What's missing is a job that ties them together, plus one place for the game's words.

1. **"New theme" job (one agent session).** The user says what they want ("winter event", "space version"). The agent:
   - writes a new Look card and one hero image, and waits for the user to approve it as the anchor;
   - redraws art folder by folder (UI, icons, characters, backgrounds), passing each original image as the layout reference so the size and placement stay the same;
   - updates the kit colours, sounds and names;
   - plays every Scenario and puts old and new side by side for the user to accept.
2. **Theme test before the full redraw.** Let Studio make 2-3 short ads or store shots, one per style option, before the full theme job. Then the user can test them in real ads and only redraw the one that wins.
3. **"New chapter" job for story updates.** The agent reads the world doc as the story bible, adds a chapter or event that reuses the game's existing structure, and writes only new text and new ids. A check then confirms every id it uses exists and no old text was changed by accident.
4. **One home for the game's words.** Text is currently written straight into the code, so a reskin or a translation means hunting through code. A text file in Mosim's content folder that the game reads by id would make theme, story and translation swaps a data change, and leftovers easy to find.
5. **Ship themes inside the game, not as copies.** Mosim's build and publish steps should treat a theme as content within one app (an event or skin) and warn when a new app is close to an existing one, because of Apple's rule against separate copies [1]. AI art and text should be recorded so the Steam AI disclosure can be filled in honestly [35][36].

## How this was checked
Three research helpers (big studios, small studios, AI tools) plus three extra searches of my own. About 45 searches in total. Apple's guidelines and Poki's developer guide were read on their official pages. Many other claims were checked only against search summaries, not the full pages, and are marked Low or flagged as vendor claims. The Candy Crush level count could not be confirmed on its page.

## Sources
1. [App Store Review Guidelines (4.1, 4.2.6, 4.3)](https://developer.apple.com/app-store/review/guidelines/): Apple, current (read 2026-11-19)
2. [Guideline 4.3(a) Design - Spam threads](https://developer.apple.com/forums/thread/825522): Apple Developer Forums (anecdotes)
3. [Spam policy](https://play.google.com/intl/de_ALL/about/ip-deception-spam/spam/): Google Play
4. [Developer tips: common policy violations](https://android-developers.googleblog.com/2020/10/developer-tips-and-guides-common-policy.html): Android Developers Blog, 2020-10
5. [Content and player safety](https://developers.poki.com/guide/content-player-safety): Poki for Developers (official)
6. [How to predict a hyper-casual game's success before release](https://hackernoon.com/how-to-predict-a-hyper-casual-games-success-before-public-release-ex2134db): HackerNoon / Ducky
7. [The holy triangle of marketability, retention and monetization](https://supersonic.com/learn/blog/the-holy-triangle-of-marketability-retention-and-monetization): Supersonic
8. [Art styles: analysis and art test](https://geeklab.app/posts/art-styles-an-analysis-of-the-top-200-grossing-iphone-games-part-1/): Geeklab (vendor)
9. [Mobile art testing guide](https://gamedeveloper.com/business/mobile-art-testing-guide): Game Developer (sponsored, Kongregate)
10. [Voodoo wins copycat case against Rollic](https://www.mcvuk.com/business-news/hyper-casual-developer-voodoo-wins-copycat-case-against-zyngas-rollic-games/): MCV; [WN Hub](https://wnhub.io/news/stores-and-publishing/item-17488)
11. [Merge Dragons vs. Merge Magic](https://medium.com/gametalk/merge-dragons-vs-merge-magic-28989fdadf46): Medium GameTalk (opinion)
12. [Yggdrasil's CEO wants to end the slot industry's "reskin" habit](https://www.gambling.com/news/yggdrasil-s-ceo-wants-to-end-the-slot-industry-s-reskin-habit): Gambling.com, 2026-09-15
13. [White-label casino software: what it includes and costs in 2026](https://sourcecodelab.co/?p=110542): Source Code Lab (vendor, weak)
14. [Seasonal Events sample](https://docs.unity.com/en-us/services/solutions/seasonal-events): Unity Docs
15. [Addressables: remote content](https://docs.unity3d.com/Packages/com.unity.addressables@2.8/manual/remote-content-intro.html): Unity Docs
16. [Inside live ops at King](https://www.globalgamesforum.com/news/inside-live-ops-at-king-how-candy-crush-stays-fresh-after-14-years): Global Games Forum, 2026-02 (not confirmed on page)
17. [Playrix producer on Gardenscapes](https://www.pocketgamer.biz/why-playrix-producer-alexander-vedeneev-believes-gardenscapes-is-more-than-just-a-candy-crush-clone): PocketGamer.biz; [Gardenscapes showcase](https://www.articy.com/en/showcase/gardenscapes/): Articy
18. [Fortnite seasonal events](https://en.wikipedia.org/wiki/Fortnite_seasonal_events): Wikipedia
19. [Fortnite Chapter 7 Season 2 live event](https://insider-gaming.com/fortnite-chapter-7-season-2-live-event/): Insider Gaming, 2026
20. [How profitable is launching "trash" games on Steam?](https://gameworldobserver.com/2023/04/24/how-profitable-is-the-business-of-launching-trash-games-on-steam): Game World Observer, 2023-04-24
21. [Selling my Unity games' source code as a business model](https://discussions.unity.com/t/selling-my-unity-games-source-code-as-a-business-model-what-do-you-think/523379): Unity Discussions, 2014-2016; [Basics of reskinning a mobile app](https://nandbox.com/blog/how-to-reskin-a-mobile-app-101/): nandbox (vendor)
22. [Buyer FAQs](https://www.marketjs.com/buyer-faq/): MarketJS (vendor)
23. [Game reskinning benefits and advantages](https://gamedeveloper.com/business/game-reskinning-benefits-and-advantages): Game Developer, 2018-06-04 (promotional)
24. [Reskinned a Unity template? Where the silent performance bugs hide](https://dev.to/unitysourcecode/reskinned-a-unity-template-heres-where-the-silent-performance-bugs-hide-3pif): DEV (seller blog)
25. [InnoGames x Scenario](https://blog.innogames.com/innogames-x-scenario-streamlining-our-game-production/): InnoGames; [6 best AI tools for 2D art consistency](https://blog.makko.ai/6-best-ai-tools-for-2d-game-art-consistency-in-2026/): makko (vendor, weak)
26. [Fine-tuned diffusion models for game assets (Rovio)](https://www.zenml.io/llmops-database/accelerating-game-asset-creation-with-fine-tuned-diffusion-models): ZenML (secondary); [GDC session](https://schedule.gdconf.com/session/angry-birds-meets-genai-transforming-rovios-asset-creation-with-aws-presented-by-amazon-web-services/917278): GDC / AWS
27. [Wixot case study](https://layer.ai/case-study/wixot): Layer.ai (vendor)
28. [Voodoo publishing](https://voodoo.io/publishing): Voodoo (self-reported)
29. [Consistent characters in Nano Banana 2](https://zilliz.com/ai-faq/how-many-consistent-characters-can-nano-banana-2-maintain-across-a-workflow): Zilliz (unofficial); [Nerdbot](https://nerdbot.com/?p=299455)
30. [Sprite sheets with Gemini / Nano Banana](https://rosebud.ai/blog/how-to-create-a-sprite-sheet-with-ai-using-google-gemini-and-nano-banana-easy-guide): Rosebud (vendor tutorial)
31. [A definitive guide to video game dubbing](https://elevenlabs.io/blog/a-definitive-guide-to-video-game-dubbing/): ElevenLabs (vendor)
32. [High-quality generation of dynamic game content via small language models](https://arxiv.org/html/2601.23206): arXiv, 2026-01
33. [Our escape room became our game jam entry in one day](https://dev.to/yurukusa/we-already-had-an-escape-room-it-became-our-game-jam-entry-in-one-day-3chh): DEV (personal blog)
34. [Minesweeper with Claude 3.5: adding colour themes](https://gallery.selfboot.cn/en/blog/minesweeper3): selfboot (personal blog)
35. [Steam AI disclosures near 50% in October 2026](https://respawn.outlookindia.com/gaming/gaming-news/steam-ai-disclosures-near-50-in-october-2026): Outlook Respawn, 2026 (third-party tally)
36. [Crimson Desert developer apologizes for AI art](https://engadget.com/gaming/crimson-desert-developer-apologizes-and-promises-to-replace-ai-generated-art-183716439.html): Engadget, 2026-03
37. [GDC 2026 State of the Game Industry](https://gdconf.com/article/gdc-2026-state-of-the-game-industry-reveals-impact-of-layoffs-generative-ai-and-more/): GDC, 2026-01
38. [Supreme Court denies review in AI copyright case](https://www.jdsupra.com/legalnews/supreme-court-denies-review-in-ai-2865518/): JD Supra, 2026-03
39. [Homescapes](https://en.wikipedia.org/wiki/Homescapes): Wikipedia; [The making of Homescapes](https://www.pocketgamer.biz/interview/67045/the-making-of-homescapes/): PocketGamer.biz
40. [Sett emerges from stealth with $27M](https://www.newswire.com/view/content/sett-emerges-from-stealth-with-27-million-to-bring-ai-at-scale-to-22555361): Newswire (press release)
