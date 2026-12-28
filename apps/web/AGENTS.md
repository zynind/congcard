# AGENTS.md

## Scope

These instructions apply to the entire frontend repository. If a nested `AGENTS.md` is added later, the nearest file takes precedence for files under that directory.

This file follows the common AGENTS.md convention: give coding agents the project context, commands, style rules, tests, security constraints, and PR checklist that are not always obvious from `README.md`.

## Project overview

This repository is the Next.js frontend for CongCard, a private-room real-time multiplayer UNO-like card game.

- Runtime/framework: Bun 1.5+, Next.js App Router, React 19, TypeScript.
- Realtime client: `@colyseus/sdk`.
- State: Zustand store fed by authoritative backend snapshots.
- UI: responsive game board, localized strings, motion/sound feedback.
- Backend source of truth: the client must never decide final game legality.

## Repository map

- `src/app/` — Next.js routes, layout, global CSS, static app icon.
- `src/components/` — UI components for lobby, board, hand, seats, overlays, controls.
- `src/lib/` — API helpers, Colyseus snapshot events, client-side UI rule hints, sound, store, server-synced clock.
- `src/i18n/locale.ts` — the language, kept in a cookie. Pages are built in English; `LocaleProvider` puts the player's language in before the first paint.
- `scripts/serve.ts` — serves the built site in production. `scripts/compress.ts` makes the compressed copies during the build.
- `Dockerfile` — the production image, built from the repository root. It has no `node_modules`, so `scripts/serve.ts` may import only from Bun and Node.
- `messages/en.json` and `messages/id.json` — user-facing translations; keep both in sync.
- `../../packages/shared/src/protocol.ts` — shared protocol types, constants, and pure helpers.
- `../../packages/shared/src/schemas.ts` — zod schemas; keep them out of client components so zod stays out of the bundle. `../../packages/shared/src/index.ts` re-exports both files.
- `src/lib/useNow.ts` — server-synced clock; prefer `useNowAt` and `useSecondsLeft` over a ticking `useNow`.
- `src/lib/listSlide.ts` — slides list items to new places; `m` components have no `layout` prop.
- `src/lib/table3d/` — three.js table behind the DOM board; loaded lazily by `TableScene`, never imported statically.
- `bench/RESULTS.md` — what was tried for frame rate and graphics memory, and why. Read it before changing the table or the effects, and add new experiments.
- `e2e/` — Playwright tests that play real rounds.
- `test/` — Vitest/jsdom tests for UI helpers and components.

## Setup and commands

```bash
bun install
bun run dev
```

Useful checks:

```bash
bun run typecheck
bun run test
bun run build
```

Targeted tests:

```bash
bunx vitest run test/events.test.ts
bunx vitest run test/rules.test.ts
bunx vitest run test/card-view.test.tsx
bunx vitest run -t "catch"
```

The default local app URL is `http://localhost:3000`. Use `.env.example` as the reference for public environment variables:

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:2567
NEXT_PUBLIC_GAME_SERVER_URL=ws://localhost:2567
```

## Frontend invariants

- The site is a static export: no code runs on a server when a page is requested. Do not use `cookies()`, `headers()`, route handlers that read the request, server actions, or `next-intl/server`; the build fails or bakes in one answer for everyone.
- One built page, `/room`, serves every `/room/CODE`. `RoomFromUrl` reads the code from the address, and the server maps the address to the page.
- `RoomClient` leaves the game when it unmounts. Nothing above it may mount it again, such as a `key` or a navigation on a language switch.
- Files in `public/` keep their names, and browsers may keep them for hours. Name them only through `asset()` (`src/lib/asset.ts`), which adds a version that changes with their contents. Style sheets use the variables that `layout.tsx` sets, such as `--deck`.
- A release removes the scripts of the one before it, while players still have the old page open. Declare a component that the lobby does not show with `gamePart()` in `RoomClient`, so the lobby loads it early and a missing file reloads the page once. Preloading with a second `import()` does not work: the bundler gives each `import()` its own files.
- `NewReleaseNotice` belongs on the landing page and in the lobby only. Never ask players to reload during a game.
- The backend is authoritative. Client rule helpers may disable buttons or show hints, but final validation belongs to the server.
- Never introduce UI that reveals hidden state: other players' cards, deck order, or private backend data must not be inferred or displayed.
- Consume game data from backend snapshots. Actions should flow through the Colyseus room send path in `RoomClient` and match schemas in `../../packages/shared/src/schemas.ts`.
- Timers and One/Catch windows must use the server-synced clock (`snapshot.serverNow` via `useNow`) instead of raw local `Date.now()` comparisons.
- Keep action buttons synchronized with backend state; do not optimistically finalize gameplay actions that the server can reject.
- When changing protocol types, message payloads, error codes, snapshots, or shared schemas, update `../../packages/shared` and the Rust server in `../server-rs` in the same commit. The monorepo has one copy of `@congcard/shared`.
- Keep English and Indonesian translation files in sync for every new or changed user-facing string.
- Preserve mobile usability. Test narrow widths mentally or in browser when changing board layout, fixed controls, modals, or card sizing.

## Browser engines

Players use Chromium and Safari. Both are first-class: a change is done when it looks right and runs smoothly in both.

- Check every visual or animation change in Chromium and in WebKit. Playwright's WebKit is enough for layout. Judge frame rate, WebGL and audio in Safari on a Mac or an iPhone, because the Windows build of WebKit draws only a few frames per second.
- Optimise for the slower of the two. Measure drawing, playing and penalty cards with ten players in Chaos mode, and write the numbers for each engine to `bench/RESULTS.md`.
- The 3D table must stay on in both. When it fails, `TableScene` shows the flat table without a message, which looks like a downgrade. After a change to `src/lib/table3d/`, confirm `data-table3d="on"` on `.round-table` in both engines after a full round.
- Do not rely on `backface-visibility` alone to hide a side. WebKit can still paint its pictures, so hide the side with `visibility` too.
- Animate `transform` and `opacity`. Avoid animating large blurs, filters, shadows and gradients, which cost Safari the most.

## TypeScript, React, and style

- TypeScript is strict. Avoid `any`; prefer shared types from `@congcard/shared` and local narrow types.
- Use `@/` imports for project source paths when practical.
- Add `"use client"` only to components/modules that need hooks, browser APIs, animation state, sound, or Colyseus client behavior.
- Keep presentational components focused. Put cross-component logic in `src/lib/` when it can be tested independently.
- Prefer existing CSS variables and utility classes from `src/app/globals.css` before inventing new visual tokens.
- Keep animations and sounds respectful of browser restrictions: sound unlock must remain user-gesture driven.
- Do not edit generated or dependency folders such as `.next/`, `node_modules/`, or `tsconfig.tsbuildinfo`.

## Testing expectations

- Add or update tests for client rule helpers, event diffs, log translation, card rendering, and any component logic that can regress.
- Before handing off a frontend change, run at least:

```bash
bun run typecheck
bun run test
```

Run `bun run build` too when the change touches Next.js routing, config, package metadata, or deployment behavior.

## Security and operations

- Do not commit secrets. Only `NEXT_PUBLIC_*` values belong in client-exposed environment variables, and `.env.example` should document them.
- Free-text chat exists only between rounds: `normalizeChatText` cleans it on both ends, React escapes it, the server limits its rate, and nothing is stored. Do not add other user-generated content without an explicit moderation/sanitization plan.
- Do not bypass server validation or persist private game state in local storage.
- Treat reconnect tokens and room IDs carefully; avoid logging or exposing more than the UI needs.

## PR checklist

- Summarize the UX/protocol change and affected files.
- List validation commands and their results.
- Mention any required backend companion change.
- Confirm translation files are updated for both `en` and `id`.
- Check that the branch is up to date with `origin/main` and is mergeable before opening or updating a PR.
