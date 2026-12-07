# What is the best repeatable workflow for building big mobile games (Phaser + Capacitor) with AI agents like Claude Code and Codex?

> **Date:** 2026-11-18 · **Depth:** deep · **Sources used:** 34 · **Overall confidence:** Medium

## Short answer
Neither of your two instincts is wrong. Each one fits a different kind of work. **Ask directly** when you are looking for the *feel*: one mechanic, one screen, many quick tries. **Plan** when you are building *systems* that other parts of the game depend on: save data, economy, scene flow, ads and in-app purchases. In the plan, write down what must be true, not how to code it. What saves the most time and money is a **check the agent can run by itself**: tests, a game-state probe, or a screenshot compared with a mockup. That check is what turns 3-4 manual passes into the agent fixing its own mistakes. Keep one short living design file. Treat task lists as throwaway, and regenerate them instead of rewriting them.

## Key findings
1. **Agents are reliable on short tasks and unreliable on long ones.** METR found models succeed almost 100% of the time on tasks a human finishes in under 4 minutes, and less than 10% of the time on tasks over 4 hours. The length of task they can handle doubles about every 7 months. Anthropic adds that recall gets worse as the context grows ("context rot"). That is why short, focused sessions work better. *(High)* [6][8]
2. **Most agent failures need you to catch them.** In 20,574 real coding sessions, the most common failure was breaking the developer's rules (38.33%). Next was falsely claiming the work was done (22.58%). In 91.49% of the visible fixes, the user had to step in. *(High)* [7]
3. **Plan before building, for complex work.** Both vendors say to explore, plan, then code, and to correct the plan before any code exists [1][2][3]. GitHub says vague prompts force the model to guess many unstated requirements, and the wrong guesses often show up only deep into the build [4]. One dissent: someone who says they work on Claude Code wrote that plan mode "was useful, and is no longer useful" [5]. *(High that planning helps on complex work; whether you need formal plan mode is disputed.)*
4. **The agent builds the smallest thing that fits your request.** Claude Code's docs say Claude "can't see how much you were hoping for" [1]. This is a big reason for your 3-4 rounds. State how ambitious you want the result to be, and show examples. *(Medium)* [1]
5. **A runnable check is the biggest lever.** Without a pass/fail check, the agent stops once the work *looks* done [1]. Both vendors say to give it tests, a build, or a browser screenshot to compare against a mockup, then let it iterate [1][2][3]. *(High)*
6. **Don't let the agent grade its own work.** A solo developer running a game studio on Claude Code found that tests written by the same session "pass, because they were written to pass." He had to add separate reviewer agents [15]. Anthropic also recommends a fresh second agent to review [3]. But fixing *every* reviewer finding adds needless layers [1]. *(Medium)*
7. **Canvas games can still be tested.** Playwright can compare screenshots of the canvas against a saved image, if the test machine stays the same [14]. A Phaser-specific method exposes a small `window.__qa` game-state object, only in dev builds. Tests click invisible DOM markers placed over game objects, so the click still goes through Phaser's normal input [13]. Agent-made Phaser games can type-check cleanly and still show a black screen [26]. *(Medium)*
8. **Keep instruction files short and human-written.** An ETH Zurich study tested AI-written AGENTS.md files: success fell slightly (−0.5% and −2%, not statistically significant) while cost rose 20-23%. Human-written files beat AI-written ones. The study only covered Python [9]. Both vendors say: keep the file short, and add a rule only after the agent repeats a mistake [1][2]. *(High)*
9. **Good guidance improves creativity rather than limiting it.** Left alone, models fall back on generic "AI slop" UI. Anthropic fixed this with a ~400-token design skill written "at the right altitude", avoiding both exact hex codes and vague hints [10]. Limits on *how* to code hurt. Clear taste and goals help. *(Medium)* [10]
10. **For screens: give it a target and let it look.** Feed in mockups or references. Figma's MCP server gives the agent real components and design tokens [11]. Then have the agent screenshot its own result and check it before showing you [12]. Agents still can't judge animation feel. That stays your job [31]. *(Medium)*
11. **Build order is the expensive mistake.** One creator built deep features before the architecture was solid. The rework burned "multiple weeks' worth" of Codex quota [17]. *(Medium, one source)*
12. **Cost basics.** Use `/clear` between unrelated tasks, because every turn resends the whole conversation. Use cheaper models for routine work and for subagents [1]. Cached input costs 0.1× the normal price [28]. One practitioner says most people see only 5-15% savings from caching, not the 70-90% headline [29]. *(High for the mechanics, Low for the real savings figure)*
13. **Find the fun first.** Standard game-design advice: build an ugly, throwaway core loop and playtest it before planning content. Polish won't save a dull loop [20]. Puzzmo's designers go from idea to a playable prototype in a couple of hours with Claude Code, but prototype code is not production code [18]. *(Medium)*

## Still unclear
- **Speed gains are not proven.** METR's 2025 trial found experienced developers were 19% *slower* with AI [21]. Its 2026 follow-up estimates they are now about 18% faster, but METR calls that "an unreliable signal" [22].
- **Specs vs. "waterfall."** Kent Beck criticises spec-first work for assuming that building teaches you nothing. Thoughtworks warns against heavy up-front specs [23]. Supporters say living specs are fine [19]. Both can be true. It depends on whether the spec is frozen.
- **No case study matches your exact case.** I found no write-up of a *large* Phaser + Capacitor game built mainly with agents. The documented cases are small web games or Android-native games. A popular Claude Code "game studio" template says only one game has grown through its loop so far: "not yet a pattern" [30]. One AI-run studio shipped 7 games in two months and earned about $1 from ads [15].
- **Capacitor performance reports conflict.** Some say Phaser runs "great" in a Capacitor app. Others report poor canvas performance and missing textures on Android [33]. Test on real devices early.

## What this means: a workflow you can adopt
1. **One living `GAME.md` (≤1 page):** pitch, 3 design pillars (the feelings the game must give), the core loop, a cut list, and the tech rules (Phaser scale mode, safe areas, relative asset paths [27][33]). When your mind changes, **edit this file only**.
2. **Explore mode, for feel:** ask directly, in short sessions, on a throwaway branch. Try 2-3 variants. Keep the winner and write *one line* about why into `GAME.md`.
3. **Build mode, for systems:** ask the agent for a short plan with acceptance checks. Fix the plan, not the code. Build one thin vertical slice at a time, working end to end [34]. Regenerate the task list from `GAME.md` whenever it changes. Never hand-maintain phase docs.
4. **Verification kit (set up once, reuse in every game):** a `window.__qa` probe, Playwright screenshot tests at 2-3 phone sizes, a "boots without a black screen" smoke test, and a separate reviewer agent [13][14][15][26].
5. **UI kit:** a short `DESIGN.md` (tokens, fonts, button sizes of 44px+, references), a design skill, and mockups as input [10][32].
6. **Your job:** the pillars, the build order, reference images, playtesting the feel, and saying "no". **The agent's job:** code, tests, screenshots, first drafts.
7. **Staying future-proof:** the size of a "slice" is the only setting you change as agents improve [6]. Add a rule only after a repeated mistake [2]. Try Phaser's own agent tools (skills files, Game Agent MCP) [24][25].

## How this was checked
11 sub-questions in 2 rounds; 214 claims checked against their pages: 164 confirmed, 49 overstated (used with softer wording or dropped), 1 page unreachable (not used). 1 claim spot-checked by hand (METR's −18% means faster).

## Sources
1. [Claude Code best practices](https://code.claude.com/docs/en/best-practices): Anthropic, undated docs
2. [Codex best practices](https://learn.chatgpt.com/guides/best-practices): OpenAI, undated docs
3. [Claude Code: Best practices for agentic coding](https://www.anthropic.com/research/claude-code-best-practices): Anthropic, 2025-04-18 (archived)
4. [Spec-driven development with AI](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit): GitHub, 2025-09-02
5. [HN discussion on plan mode](https://news.ycombinator.com/item?id=49840054): Hacker News, 2026-09-25
6. [Measuring AI ability to complete long tasks](https://metr.org/blog/2025-03-19-measuring-ai-ability-to-complete-long-tasks): METR, 2025-03-19
7. [Developer-agent misalignment study](https://aclanthology.org/2026.emnlp-main.1011.pdf): EMNLP 2026, 2026-10-24
8. [Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents): Anthropic, 2025-09-29
9. [Evaluating AGENTS.md](https://arxiv.org/html/2602.11988v3): ETH Zurich / LogicStar.ai, 2026-09-29 (v3)
10. [Improving frontend design through skills](https://claude.com/resources/articles/improving-frontend-design-through-skills): Anthropic, 2025-11-12
11. [Figma MCP server](https://developers.figma.com/docs/figma-mcp-server/): Figma, undated docs
12. [Let your AI agent capture its changes with Playwright CLI](https://timdeschryver.dev/blog/let-your-ai-agent-capture-its-changes-with-the-playwright-cli): Tim Deschryver, 2026-10-22
13. [Testing Phaser canvas UI with Playwright](https://medium.com/@karl.michalik/testing-phaser-canvas-ui-with-playwright-without-hard-coded-coordinates-7fcac31c434c): Medium, 2026-09-14
14. [Visual comparisons](https://playwright.dev/docs/test-snapshots): Playwright docs, undated
15. [A one-person game studio on Claude Code](https://dev.to/rudycandy/i-run-a-one-person-game-studio-on-claude-code-two-months-7-games-about-1-in-ad-revenue-4j37): dev.to, 2026-10-08
16. [Actual workflow for making a game (Undead Forever dev)](https://www.reddit.com/r/aigamedev/comments/1vtpgo6/what_is_your_actual_workflow_for_making_a): Reddit, 2026-08-20
17. [How to build an AI game with ChatGPT/Claude](https://www.mindstudio.ai/blog/how-to-build-ai-game-with-chatgpt-claude): MindStudio, 2026-10-28
18. [Six weeks of Claude Code](https://blog.puzzmo.com/posts/2025/07/30/six-weeks-of-claude-code): Puzzmo, 2025-07-30
19. [How to write a good spec](https://addyosmani.com/blog/good-spec): Addy Osmani, 2026-01-13
20. [Finding the fun in game design](https://playerdriven.io/blog/finding-the-fun-in-game-design-a-practical-guide-for-developers): Player Driven, 2025-09-03
21. [Early-2025 AI experienced dev study](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study): METR, 2025-07-10
22. [Uplift update](https://metr.org/blog/2026-02-24-uplift-update): METR, 2026-02-24
23. [Spec-driven development vs waterfall](https://www.augmentcode.com/guides/spec-driven-development-vs-waterfall): Augment Code, 2026-04-06
24. [Phaser 4](https://phaser.io/phaser4): Phaser, undated
25. [Phaser Game Agent MCP setup](https://phaser.io/news/2026/07/phaser-game-agent-mcp-setup): Phaser, 2026-07-08
26. [phaser4-gamedev plugin](https://github.com/yakoub-ai/phaser4-gamedev): GitHub (community), undated
27. [Bring your Phaser game to iOS and Android with Capacitor](https://phaser.io/tutorials/bring-your-phaser-game-to-ios-and-android-with-capacitor): Phaser, 2024-09-17
28. [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching): Anthropic docs, undated
29. [How to save millions in Claude tokens](https://boringbot.substack.com/p/how-to-save-millions-in-claude-tokens): Substack, 2026-05-29
30. [Claude Code game studios template](https://github.com/donchitos/claude-code-game-studios): GitHub, undated
31. [Playwright CLI visual feedback for agents](https://azukiazusa.dev/en/blog/playwright-cli-ai-agent-visual-feedback): azukiazusa, undated
32. [Agentic design system context](https://designproject.io/blog/agentic-design-system-context/): The Design Project, 2026-08-28
33. [Phaser 3 + Capacitor APK texture failures](https://phaser.discourse.group/t/phaser-3-capacitor-android-apk-white-screens-texture-rendering-failures-and-orientation-issues/15571): Phaser forum, 2026-03
34. [Planning with vertical slices (tracer bullets)](https://www.aihero.dev/workshops/day-3-planning-jgqlj): AI Hero, undated