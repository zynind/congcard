# Changelog

## Unreleased

The protocol changed. Release the backend and the frontend together.

### Added

- "Add bot" in the lobby and a chat box on the round results.
- Mouse or trackpad detection, with a manual choice in the lobby. With a trackpad, One and Catch appear next to the cursor.
- 0-7 mode, deflect rule, and 2v2 teams in the lobby, board, rules, cards, and round results.
- Quick reactions shown next to a player's seat.
- Lazily loaded 3D table with stacked piles, flying cards, and landing chips, plus a flat fallback.
- A lost connection is taken up again by itself, also after the server was replaced. The table stays visible, and a button reconnects by hand when it takes too long.

### Changed

- One and Catch react to the press instead of the release, and a played card lifts at once.
- The table is wider, and every seat sits whole on its rim. Cards that cannot be played stay solid.
- The server clock includes the travel time of a packet, so timed windows open together for near and far players.
- Draw cards that would pass a penalty to the player who already went out are no longer offered.
- Avatars are static SVG files, and zod is no longer part of the client bundle.
- Waiting for a turn costs a fraction of the CPU it did: glows, the card shine, and the pulsing ring only move layers and fade them, and clocks wake a component when something changes instead of 4 to 20 times a second.
- Creating or joining a room from the landing page is faster: the room's code loads while the page is idle, and the room is not looked up twice.
- The pictures are WebP files built from the originals in `art/`.
- Next.js 16.5.3 and patched transitive packages; `npm audit --omit=dev` reports no known vulnerabilities.
- Card flights use the Web Animations API; gsap is gone. Animated lists slide without framer-motion's layout projection.
- On phones, one menu button holds the header tools and the board tools during play. The table, the opponents, and the cards get that space, and reactions stay one tap away.
- On phones, the challenge, Wild Draw Color, batch, and target panels fit on the screen with every button in reach, and the draw progress no longer covers the table.
- The buttons for the next step stay in view on the result screen.
- The direction ring follows the rim of the table at one distance, in the 3D and the flat view, and replaces the painted diamonds. Its arrows sit between the seats, or in the corners on phones, and turn in place when the direction changes.
- The round-end confetti stops by itself.
- On tablets and desktops, the hand stays in one row while each card keeps 40 pixels, so the table grows and no card is cut off. Without the sidebar, the tools and the draw progress stand beside the table instead of over it.
- The logo and the room name lead home. A player in a running game is asked first, and gets the seat back by opening the room again. An invited guest can choose an own room on the name form.

- The 3D table opens without freezing the page: its shaders compile in the background while the flat table stays in place.
- Chaos effects draw their storm on one canvas and free it when they end. The graphics memory at the peak fell by about 40 % in the test scene; see `bench/RESULTS.md`.
- Panels that are nearly solid no longer blur the table behind them, which cost about a third of the frame rate with ten players under Nuke.

### Fixed

- A round could not continue when the host was gone and only bots were left in the seats. The first waiting player may now start it.
- Peek hid most of the cards it reveals behind its picture. It now shows every hand at once and runs 2 animations instead of 136 or more.
- In Safari, the picture of a mode card covered its rules after the card was turned.
- The rim of the 3D table could show facets instead of a smooth curve, depending on the order in which files loaded.
- The table could freeze for seconds at a time in Safari. The page background is now a small tile, the avatars no longer use masks, and the timer ring is painted apart from its seat.
- One and Catch could sit under the table tools or wait for an animation, which cost Safari players the penalty.
- The 3D table no longer turns flat at a steady 30 frames per second, the cap of Safari in Low Power Mode.
- Indonesian texts that were still English, such as the messages of a paused and a resumed game.
- Garbled trophy symbol in the Last Stand results.
- The turn banner no longer covers an effect that is still resolving, and an unseen announcement no longer plays again on the next turn.
- The jump-in shortcut stays off while a challenge is open.
- On devices whose clock runs ahead of the server's, buttons no longer stay locked after an event for that much longer.
- One Escape no longer closes two panels, and closing a panel returns the keyboard focus.
- The room code no longer breaks into single letters on tablets.

## 1.1.1

### Added

- Flip mode UI with light/dark table themes, opposite-face card tray, Wild +3 challenge support, and interactive Wild Draw Color controls.
- Chaos mode UI with meme card artwork, custom audio cues, Chaos target/card choosers, Nuke countdown, Peek reveal, and bust cinematics.
- Synchronized dealing board, draw reveal progress, and Chaos mode rules/cards modal views.

### Fixed and Optimized

- Opt-in incremental `state.delta` receiver in `RoomClient` and `useRoomStore` with automatic `room.resync` recovery on frame mismatch.
- Fixed client playability rules for `wild4`, `wild3`, and `wildColor` on normal turns, plus blocking `pendingChaos` guards.
- Added snapshot-memoized O(1) card playability, batch grouping, and hand grouping, plus fast keyword-dispatched log translation.
- Aligned all backend error codes and log templates across English and Indonesian catalogs, fixed Chaos `Wild +2` badge and RulesModal display, and removed dead broken `/audio/sfx.ogg` sprite loader.

## 1.0.0 - 2026-06-20

First production LTS release of the CongCard frontend.

### Added

- Responsive private-room lobby and multiplayer game board.
- Standard, Last Stand, Jump In, Stacking, Wild +4 Challenge, One/Catch, and Batch Cards rules.
- Reconnect recovery, waiting-room spectators, away handling, and configurable absent-player behavior.
- Procedural synth BGM for lobby, gameplay, and the future Flip dark side.
- Independent persisted controls for music, gameplay sounds, and turn notifications.
- Vercel Analytics, Speed Insights, security headers, and Node 24 CI verification.

### Release Notes

- Rooms remain in memory and do not survive a backend restart.
- 0-7, Chaos, and Flip are visible as coming-soon modes but cannot be selected.
