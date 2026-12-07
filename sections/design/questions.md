# Checklist

What the docs written from the design board cover (doc 24), by area: each topic and the overview doc
or Direction card it belongs in (`mosim board status design` shows the board; `mosim ref checklist` these).
A checklist, not a form: the docs say as much more as the game needs. `must` marks what a game can't
be built without.

| id | area | ask | feeds | must |
|---|---|---|---|---|
| loop.pitch.1 | loop | What is the game, in one sentence, and who is it for? | docs/brief.md, direction/pitch.md | must |
| loop.genre.1 | loop | What genre and platform is it, and what games is it like? | docs/brief.md | must |
| loop.core.1 | loop | What does the player do in a typical minute? | docs/gdd/core-loop.md | must |
| loop.core.2 | loop | What does a session look like, from opening the game to closing it? | docs/gdd/core-loop.md | |
| loop.core.3 | loop | Why does the player come back tomorrow? | docs/gdd/core-loop.md | must |
| loop.goal.1 | loop | What is the long-term goal, and is there an end? | docs/gdd/core-loop.md | |
| loop.modes.1 | loop | Which modes exist (campaign, PvP, events, idle), and how are they unlocked? | docs/gdd/modes.md | |
| loop.combat.1 | loop | How does combat or the main challenge work (inputs, turns, auto, timing)? | docs/gdd/core-loop.md | |
| loop.fail.1 | loop | How does the player fail, and what does failing cost? | docs/gdd/core-loop.md | |
| loop.social.1 | loop | What social features are there (friends, guilds, chat, leaderboards)? | docs/gdd/modes.md | |
| econ.cur.1 | economy | Which currencies exist, and how is each earned? | docs/economy/currencies.md | must |
| econ.cur.2 | economy | What is each currency spent on? | docs/economy/currencies.md | |
| econ.cur.3 | economy | Which currency is premium, and can it be earned without paying? | docs/economy/currencies.md | |
| econ.energy.1 | economy | Is play gated by energy or stamina? Cap, refill rate, cost per run. | docs/economy/sources-sinks.md | |
| econ.gacha.1 | economy | Is there a gacha or loot box? Rates, pity, prices. | docs/economy/sources-sinks.md | |
| econ.flow.1 | economy | What are the main sources and sinks per day for an active player? | docs/economy/sources-sinks.md | |
| econ.items.1 | economy | What kinds of items, units or upgrades exist, and how rare are they? | docs/economy/items.md | |
| econ.craft.1 | economy | How do upgrades or crafting work (materials, costs, duplicates)? | docs/economy/items.md | |
| prog.level.1 | progression | How does the player level up, and what does a level give? | docs/gdd/progression.md | must |
| prog.level.2 | progression | What is the level cap, and how long does it take to reach? | docs/gdd/progression.md | |
| prog.unit.1 | progression | How do characters, units or gear get stronger? | docs/gdd/progression.md | |
| prog.unlock.1 | progression | What unlocks when (features, modes, areas)? | docs/gdd/progression.md | |
| prog.curve.1 | progression | How does difficulty scale with progress? | docs/gdd/progression.md | |
| prog.meta.1 | progression | Is there a meta layer (base, collection, prestige)? | docs/gdd/progression.md | |
| look.style.1 | look | What is the art style, in a few words (2D/3D, palette, mood)? | docs/gdd/presentation.md, direction/look.md | must |
| look.ref.1 | look | Which games or images is the look closest to? | direction/look.md | |
| look.color.1 | look | What are the main colours, and what does each colour mean (rarity, team)? | direction/look.md | |
| look.char.1 | look | What do the characters look like (proportions, outlines, detail)? | direction/look.md | |
| look.world.1 | look | What does the world look like (setting, camera, framing)? | docs/gdd/presentation.md | |
| ui.layout.1 | ui | Portrait or landscape, and what is on the main screen? | docs/gdd/presentation.md, direction/ui.md | must |
| ui.screens.1 | ui | Which screens exist (home, shop, inventory, battle, results)? | docs/content/screens.md | |
| ui.style.1 | ui | What do buttons, panels and popups look like? | direction/ui.md | |
| ui.text.1 | ui | How dense is the UI, and how big is the text? | direction/ui.md, direction/responsive.md | |
| ui.nav.1 | ui | How does the player move between screens (tabs, hub, map)? | docs/content/screens.md | |
| feel.hit.1 | feel | What happens on a hit, in order, with times (flash, shake, numbers)? | docs/gdd/presentation.md, direction/feel.md | |
| feel.reward.1 | feel | How do rewards land (popups, counters, reveals) and how long do they take? | direction/feel.md | |
| feel.juice.1 | feel | How much juice: calm and clean, or loud and bouncy? | direction/feel.md | must |
| feel.vfx.1 | feel | How dense are effects, and where are they strongest? | direction/feel.md | |
| feel.speed.1 | feel | Are there speed-ups or skips (x2, auto battle, skip animation)? | docs/gdd/presentation.md | |
| audio.music.1 | audio | What does the music sound like, and does it change by place or mode? | docs/gdd/presentation.md, direction/audio.md | |
| audio.sfx.1 | audio | What should UI and hit sounds feel like? | direction/audio.md | |
| audio.voice.1 | audio | Is there voice, and in which languages? | docs/gdd/presentation.md | |
| story.world.1 | story | What is the world and its premise? | docs/world.md, direction/writing.md | |
| story.cast.1 | story | Who are the main characters or factions? | docs/world.md | |
| story.tone.1 | story | What is the tone of the writing (funny, epic, cosy), with an example line? | direction/writing.md | must |
| story.deliver.1 | story | How is the story told (dialogue, cutscenes, item text, none)? | docs/world.md | |
| mon.model.1 | monetization | How does the game make money (IAP, ads, pass, premium)? | docs/economy/store.md | must |
| mon.store.1 | monetization | What does the store sell, and at what prices? | docs/economy/store.md | |
| mon.pass.1 | monetization | Is there a battle pass, VIP or subscription? What does it give? | docs/economy/store.md | |
| mon.ads.1 | monetization | Where are ads shown, and are they opt-in (rewarded)? | docs/economy/ads.md | |
| mon.offers.1 | monetization | Which offers pop up, and when (starter pack, level-up deals)? | docs/economy/store.md | |
