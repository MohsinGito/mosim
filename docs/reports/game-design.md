# Can AI build successful, high-quality games in 2026, and what workflow, tools and planning actually work?

> **Date:** 2026-11-18 · **Depth:** deep · **Sources used:** 38 · **Overall confidence:** Medium

## Short answer
AI can now write most of a game's code and make a lot of its art, but no AAA game built mainly by AI has been documented. Most AI-made games earn almost nothing. Money comes from things AI can't do on its own: judging fun, game feel, a consistent art style, playtesting with real people, and marketing and keeping players. Your gut is right. Winning setups give a human quick tools to tune and judge the game while AI does the heavy work. For planning, the evidence favors short, per-feature design docs and small runnable steps over one giant GDD with a heavy phase-and-task pipeline.

## Key findings

**Money and results**
1. **A few big wins, mostly near zero.** Pieter Levels' AI-built browser flight sim reached $87,000 a month in recurring revenue within 17 days (March 2025). He already had a huge audience. *(Medium)* [1] On Steam, games that disclose AI were 33% of Q2 2026 releases but made only about 10% of estimated revenue. [2] They reach about 3,000 sales at only around 55% of the rate of other games, a gap that hasn't closed in two years. [4] *(High)*
2. **Quality alone doesn't sell.** AI-made 2D platformers score 86–90% positive, yet only 2–3% reach about 3,000 sales. [3] One developer's AI-made 2026 game was "better than the 2014 one in every way" but got "effectively zero installs." [9] *(Medium)*
3. **No AAA game made by AI alone.** In GDC's 2026 survey, 36% of industry workers use generative AI at work, mostly for brainstorming (81%), coding help (47%) and prototyping (35%). [5] A popular 49-agent Claude Code "game studio" template ranked its standard, document-heavy build last in blind playtests: the extra documents "bought traceability, not a better game." [6] *(Medium)*

**What AI is missing**
4. **AI can't judge fun.** A mobile games veteran who tested AI as simulated players found "it really didn't have a clue how to measure fun." [7] AI playtests show whether a player finished a level, not whether real players were confused or bored. Those feelings are what drive players to quit. [8] *(Medium)*
5. **Getting and keeping players is the real wall.** The median mobile game keeps about 22% of players on day 1 and 0.7–0.8% on day 30. The top 1% keep 64–68% and 13–15%. [10] The old "40/20/10" target now describes "a famous" game, not just a good one. [11] Test launches, live events and data drive results: Monopoly GO credits event-driven live ops for passing $6B. [11] *(High)*
6. **Visible AI art can backfire.** Vapor World, a 2D game with 100,000 wishlists, launched to "mostly negative" reviews; its AI cutscenes were called "slop" next to the hand-made art. [12] *(Medium)*

**Tools for humans to "feel" the game (Phaser and Three.js)**
7. **The building blocks exist; a no-code feel editor doesn't.** lil-gui and Tweakpane add live sliders for any value while the game runs. [13][14] LDtk and Phaser Editor give visual level editors with custom properties per object. [15][16] NixieFX (2026) is a visual particle-effects editor for Three.js and PixiJS that saves plain JSON and ships skills for coding agents. [17] No tool was found that gives no-code controls for screen shake, easing or hit-stop (a brief freeze on impact). *(High for the tools; Medium for the gap)*
8. **AI builders mostly tweak through chat.** Rosebud changes feel when you type "Make the jumps floatier." [18] Bezi, a Unity/Unreal assistant, has its AI write code that exposes adjustable values for humans to tune in the editor. [19] That second approach is closer to your idea. *(Medium)*

**AI workflow and tools**
9. **Engine connectors are mature.** Unity ships an official MCP connector (MCP is the standard way to plug AI agents into other apps) [20], and a free community version offers 50 tools. [21] Unity also released an official Claude Code plugin on 9 Sept 2026. [22] *(Medium)*
10. **"Codex for art, Claude for code" is reasonable, with one risk.** OpenAI showed Codex building a full racing game using a GPT Image art skill plus a web-game skill. It took more than 7 million tokens and further prompting along the way. [23] No head-to-head benchmark for game code was found. The risk is losing your art style: when gpt-image-1 was retired, one developer's newer-model output kept "drift[ing] into a much more generic AI-art look." [24] *(Medium)*
11. **The 2D art pipeline is the strongest; 3D characters are the weakest.** Retro Diffusion makes pixel art on a true grid and animates one character image into a looping sprite sheet. [25] 3D meshes still "fail on topology, UVs, and rigging" (the mesh layout, texture mapping and skeleton). "A static rock … ships fine. A rigged protagonist does not." [26] *(Medium)*

**2D and Spine-style animation (your follow-up)**
12. **Spine-style AI exists but is early.** God Mode AI cuts one character image into layers, rigs bones and animates it [27], but testers called real output "way worse than the cherry-picked examples" and "unusable." [28] Scenario makes body-part sheets ready for a human to rig. [29] Every Spine export runs in Phaser through the official spine-phaser runtime, as long as the runtime version matches the Spine editor version. [30] *(Medium)*
13. **Frame-to-frame consistency is the main 2D weakness.** AI is "weak at keeping one character consistent across a run, jump, and attack cycle." [31] Well-reviewed AI-assisted 2D games used AI as a base and then heavily hand-edited it. [32] One Chinese publisher, 37 Interactive, says over 80% of its 2D art is now AI-assisted. [33] *(Medium)*

**Planning big games**
14. **Short docs plus small runnable steps beat heavy pipelines.** Anthropic advises writing a SPEC.md and then building from it in a fresh session, and warns that every line of CLAUDE.md costs the model attention on every task. [34] Kiro recommends one spec per feature, not one for the whole codebase. [35] A Thoughtworks reviewer found spec-kit (GitHub's spec-first planning toolkit) slower than "plain" AI coding, with agents "not follow[ing] all the instructions." [36] OpenAI's long-running Codex jobs relied on markdown spec, plan and status files that the agent kept rereading. [37] *(Medium)*
15. **A real AI-built game confirms this.** A solo developer shipped a 76,000-line Three.js game in 53 days using 87 short plans of 2–3 pages each, split into phases so the game stays runnable after each one, plus a 164-line CLAUDE.md of hard rules. Level design "failed completely" with AI. [38] *(Medium, one case)*

## Still unclear
- **AI vs human head-to-head:** no controlled study compares AI-built and human-built games, or spec-heavy and light planning, on big projects. The evidence is surveys, Steam data estimates and single case studies.
- **Revenue data:** Steam figures are estimates from review counts, not real sales. No good data exists for AI-made **mobile** games specifically.
- **Claude vs Codex benchmarks:** the comparisons found are general coding benchmarks from Dec 2025 and already out of date.
- **AI 2D animation quality:** no independent tests exist; quality claims come mostly from vendors.
- **Dated sources:** a few are over 12 months old, including the Thoughtworks review (Oct 2025).

## What this means for your Phaser/Three.js AI editor
- **Build a "feel layer" into the editor.** Have the AI expose its key numbers (jump height, gravity, shake strength, hit-stop length, easing curves, spawn rates) as live sliders, Tweakpane-style, that save back to data files. Add a visual level editor (LDtk-style) and a particle editor (NixieFX-style). Chat alone isn't enough; Bezi's adjustable-values approach is the better model.
- **Lock the art style yourself.** Keep a reference sheet, a fixed palette and custom-trained or reference-anchored models, and store every final asset in your project, because models get retired. Pixel or flat 2D plus Spine-style rigs is the most AI-friendly path today; plan for a human cleanup pass on animation.
- **Planning:** write a strong GDD (vision, core loop, feel targets, art bible). Then don't pre-plan the whole game in phases and tickets. Have Claude write a short plan per feature, keep the game runnable after every step, and keep a lean, growing CLAUDE.md of rules. Use separate agents per module, each with its own small context file.
- **Big games:** AI shrinks the coding work, not the hard parts. Budget human time for playtesting, tuning, art direction, test launches and marketing to get players.

## How this was checked
10 sub-questions (2 added for 2D animation), 189 claims checked against their pages: 117 confirmed, 69 marked as overstating their quote (used with softened wording or not at all), 2 failed and were dropped, and 1 page couldn't be opened. Two task rounds failed because the LLM server crashed and were rerun.

## Sources
1. [levelsio on X: fly.pieter.com $1M ARR in 17 days](https://x.com/levelsio/status/1899596115210891751): Pieter Levels, 2025-03
2. [Steam study of 53,000 games](https://otakukart.com/steam-study-of-53000-games-finds-ai-titles-drive-up-to-90-of-new-releases-but-few-become-commercial-hits): OtakuKart, 2026
3. [AI on Steam, part 2](https://fragwyz.substack.com/p/ai-on-steam-part-2): fragwyz Substack, 2026-07-13
4. [Three years of AI on Steam](https://fragwyz.substack.com/p/three-years-of-ai-on-steam): fragwyz Substack (same author as [3]), 2026-07-13
5. [GDC 2026 State of the Game Industry](https://gdconf.com/article/gdc-2026-state-of-the-game-industry-reveals-impact-of-layoffs-generative-ai-and-more): GDC, 2026
6. [Claude Code Game Studios: 49 agents rigor analysis](https://www.developersdigest.tech/blog/claude-code-game-studios-49-agents-rigor-analysis-2026): Developers Digest, 2026-10-31
7. [AI can build the game, but is it fun?](https://elitegamedevelopers.substack.com/p/ai-can-build-the-game-but-is-it-fun): Joakim Achren, 2026-10-09
8. [What AI playtesting can and can't do](https://vgm.co/blog/what-ai-playtesting-can-and-can-t-do-and-where-real-players-still-win): VGM, 2026-07-25
9. [AI made my 2026 game better than my 2014 one…](https://www.reddit.com/r/aigamedev/comments/1vl01su/ai_made_my_2026_game_better_than_my_2014_one_in): r/aigamedev, 2026-08-10
10. [2026 Mobile & PC Gaming Benchmarks](https://www.gameanalytics.com/reports/2026-mobile-pc-gaming-benchmarks): GameAnalytics, 2026-08
11. [Mobile game retention benchmarks](https://www.innovecsgames.com/blog/mobile-game-retention-benchmarks) and [LiveOps strategy](https://www.innovecsgames.com/blog/liveops-strategy-for-games): Innovecs Games, 2026
12. [Steam week in review: a touch of AI triggers backlash](https://www.pcgamer.com/gaming-industry/steam-week-in-review-a-touch-of-ai-is-all-it-takes-to-trigger-backlash-as-a-promising-new-indie-falls-afoul-of-slop-skeptics/): PC Gamer, 2026-08-24
13. [lil-gui](https://lil-gui.georgealways.com): official docs
14. [Tweakpane](https://tweakpane.github.io/docs): official docs
15. [LDtk](https://ldtk.io): official site
16. [Phaser Editor 2D](https://phasereditor2d.com): official site
17. [NixieFX: a local-first VFX editor](https://discourse.threejs.org/t/we-built-a-local-first-vfx-editor-because-web-game-effects-had-too-many-handoffs/93651): three.js forum, 2026-08-20
18. [Rosebud AI game creator](https://rosebud.ai/ai-game-creator): Rosebud
19. [Bezi](https://www.bezi.com): Bezi (user testimonial), 2026
20. [Unity MCP overview](https://docs.unity3d.com/Packages/com.unity.ai.assistant@2.0/manual/unity-mcp-overview.html): Unity docs
21. [CoplayDev/unity-mcp](https://github.com/CoplayDev/unity-mcp): GitHub
22. [Claude game development guide](https://gamedevaihub.com/claude-game-development-guide/): GameDev AI Hub
23. [Introducing the Codex app](https://openai.com/index/introducing-the-codex-app): OpenAI, 2026-02-02
24. [gpt-image-1 deprecation may break my game's visual identity](https://community.openai.com/t/gpt-image-1-deprecation-may-break-the-visual-identity-of-my-game-project/1383707): OpenAI forum, 2026-06-15
25. [Retro Diffusion](https://retrodiffusion.ai): official site
26. [Will AI 3D tools replace traditional 3D modeling?](https://www.fontmirror.com/en/will-ai-3d-tools-replace-traditional-3d-modeling-in-game-development): FontMirror, 2026-07-24
27. [God Mode AI: AI Spine animation](https://www.godmodeai.co/ai-spine-animation): God Mode AI
28. [Hacker News discussion of God Mode AI](https://news.ycombinator.com/item?id=45438288): HN, 2025-10
29. [Scenario 2D animation rigging sheet](https://www.scenario.com/apps/2d-animation-rigging-sheet): Scenario
30. [spine-phaser runtime](https://en.esotericsoftware.com/spine-phaser): Esoteric Software
31. [AI 2D game asset generator](https://www.summerengine.com/blog/ai-2d-game-asset-generator): Summer Engine
32. [The surprising number of Steam games that use GenAI](https://www.totallyhuman.io/blog/the-surprising-number-of-steam-games-that-use-genai): Totally Human, 2024-04 (older)
33. [37 Interactive AI asset share](https://eu.36kr.com/en/p/3959108438719624): 36Kr, 2026-08-28
34. [Claude Code best practices](https://code.claude.com/docs/en/best-practices): Anthropic
35. [Kiro specs best practices](https://kiro.dev/docs/specs/best-practices/): Kiro
36. [Exploring spec-driven development tools](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html): Birgitta Böckeler (Thoughtworks), martinfowler.com, 2025-10-15
37. [Run long-horizon tasks with Codex](https://developers.openai.com/blog/run-long-horizon-tasks-with-codex): OpenAI
38. [76k-line Three.js game built with Claude in 53 days](https://news.ycombinator.com/item?id=47600002): Hacker News, 2026-04-01