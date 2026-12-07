---
name: mosim-build
description: Load when setting up a build target, fixing a failed build, making a build smaller, writing store text, a publish pipeline or a CI workflow.
---

# Build

## Files

- `.mosim/build/targets/<id>.target.json`: one target: `platform`, `builder`, `store`, `identity` (name, appId,
  version, icon, orientation), `settings` (the platform's), `profiles` (dev, release, profile overrides),
  `budget` (downloadMB, installMB), `signing` and `agentFilled`. The schema is `build-target`.
- `.mosim/build/store/<target>/<locale>.json`: store text in one language (`title`, `short`, `full`, `subtitle`,
  `keywords`, `promo`, `whatsNew`, `screenshots`).
- `.mosim/build/icons/`: the one 1024 px source icon and the splash image. Paths in the target are relative to
  `.mosim/build/`.
- `.mosim/local/build/wrapper/<target>/`: the generated native project (Capacitor for Android and iOS). Mosim
  writes id, version, build number, SDK levels, permissions, orientation and name into it before every build;
  anything else changed there stays.

## Commands

- `mosim build targets`: every target with its ready mark and last build.
- `mosim build doctor <target>`: what the target still needs, one line each.
- `mosim build log <target> --errors`: the first error of the last build, then the warnings.
- `mosim build report <target>`: size by group, the biggest files, failed checks.
- `mosim build run <target> --profile dev`: builds it (Mosim also rebuilds after a fix).

## Capabilities

The index knows which device features the code uses (`navigator.vibrate`, `Haptics`, `getUserMedia`,
geolocation, notifications, tracking). Declare those: Android `settings.permissions` (`VIBRATE`, `CAMERA`,
`RECORD_AUDIO`, `ACCESS_FINE_LOCATION`, `POST_NOTIFICATIONS`, `WAKE_LOCK`; `INTERNET` is always there); iOS
`settings.usage.<camera|microphone|location|tracking>`, one sentence the player reads. A permission nothing uses
is flagged by stores.

## Store rules

- Google Play: target API 35 or newer, `aab`, 64-bit (`arm64-v8a`) when there are ABIs, Data safety answered in
  `settings.dataSafety`, a privacy policy URL when the game uses sensitive features or sells products.
- App Store: export compliance answered (`settings.usesEncryption`), a privacy manifest in the Xcode project,
  usage strings for every feature used, an `.ipa` exported for App Store Connect.
- Every store that sells: each catalog product has the store's id (`store.google-play`, `store.app-store`).

URLs, team ids and legal answers come from the user.

## What stays the user's

Signing keys, keystores (`.jks`, `.p12`, `.p8`), keychain secrets, store accounts, `signing`, `identity.build` and
publishing are the user's. `agentFilled` can list the fields you fill, so the user can check them.

## Publish

`.mosim/build/publish/<target>.publish.json` (schema `build-publish`) is what Publish does: `ask` (what the user
picks each time: track, rollout with `when`, notes), `steps` (`use` plus the step's arguments, optional `when`,
`label`, `confirm`) and `show` (the confirm screen). Strings take `{templates}`: ask ids, `version`, `build`,
`target`, `release.name`, `release.notes`, and what earlier steps set (`notes`, `artifact`).

- Anything game-specific is `game.fn` (`"fn": "publish.<name>"`): export it from `.mosim/adapters/publish.ts`. It
  gets one object: `dryRun`, `release` (version, build, track, every run value) and the step's `args`. When
  `dryRun` is true it changes nothing and returns `{ message }` saying what it would do.
- Preview dry-runs every step before the user confirms and runs `mosim publish apply`.
- `mosim publish steps` lists the step library, `mosim publish check` the problems, `mosim publish plan` the plan,
  `mosim publish preview` every step's dry run.

## CI

`.github/workflows/mosim.yml` builds every target with `mosim build run <target>` and publishes on demand with
`mosim publish apply <target> --yes --by ci`. Accounts come from repository secrets named
`MOSIM_SECRET_ACCOUNT_<KIND>` (the account's fields as JSON), so the file holds only their names.
`mosim build ci` prints Mosim's starting workflow.
