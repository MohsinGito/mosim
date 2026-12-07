---
name: mosim-monetization
description: Load when adding or changing products, ad placements, offer triggers or purchase flows.
---

# Monetization

The catalog file and `this.mosim.catalog` are for a game on `@mosim/runtime`; other games keep products and ads
in their own files.

## Files

`.mosim/content/catalog/monetization.json`: `products`, `placements`, `triggers`, `rules`, and `extra` for game-specific
needs (battle pass, VIP) with a schema in `.mosim/sections/monetization/schema/`.

## Products

```json
{ "id": "gems_100", "name": "Pouch of Gems", "type": "consumable",
  "store": { "apple": "com.studio.game.gems100", "google": "gems_100" },
  "price": { "tier": 1, "usd": 0.99 }, "contents": [{ "item": "gems", "amount": 100 }],
  "screen": "shop" }
```

`limit` caps purchases (`{ "perPlayer": 1 }` for starter packs). Prices are store tiers; `usd` is for display and
previews.

## Placements

Ads: `{ id, type: rewarded | interstitial | banner, reward, cap: { perDay }, cooldown (s), screen }`.

## Triggers

When an offer shows: `{ id, offer, when, screen, priority, cap }`. `when` is an event name (`level.fail`) or an
object of conditions. `rules` holds global caps and first-buy logic.

## Code

The game reads the catalog through `this.mosim.catalog.product('gems_100')`, `catalog.placement(id)` and
`catalog.offerFor(context)`; prices and contents live in the catalog. A `catalog.product('x')` call with no `x`
is a missing ref.

## Extra views

Game-specific fields go under `extra`, with a schema per key in
`.mosim/sections/monetization/schema/<key>.schema.json` (`extra.schema.json` for the whole object); Mosim edits
them as forms. Revenue or A/B views go in `.mosim/sections/monetization/views/` (view specs: see the `mosim-liveops` skill).

## The tab

The Overview shows the catalog at a glance and, when `.mosim/adapters/monetization.ts` exports `overview()`,
the headline numbers it returns: `[{ label, value, format?: "int" | "money" | "percent", hint? }]` (measured
values only). Views (`.mosim/sections/monetization/views/<id>.json`) show as tabs beside it in Mosim's look; for a game not
on `@mosim/runtime` they are how this tab shows its purchases and ads. A page you design (`views/<id>.html`,
see the `mosim-liveops` skill, Pages) is for when the user asks for one.

