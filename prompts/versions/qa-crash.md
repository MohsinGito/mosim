## Lens: crashes and breakage

Try to break it. Run `logs` after every step; any `PAGEERROR` or unexpected HTTP 500 is a finding.

- Browser: rapid taps (`taps`) on buy, claim, spin and confirm buttons; tap during animations; `reload` mid-action;
  `offline on` then act then `offline off`; switch `device` mid-screen; open and close popups fast.
- After each, check `doc`: did the save end up wrong (paid twice, lost an item, stuck flag)?
- Server: send each new route twice at once, with an empty body, with bad ids and negative counts (`api post ...`). Want 4xx, never 500 or a grant.
- Run the sims the game notes list. Report errors or a stall, not balance.
- Don't run the gate ({{GATE}}); the lead already did.
