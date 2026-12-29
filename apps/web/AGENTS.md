# AGENTS.md (`apps/web`)

Irreducible invariants not fully caught by `test/repo-invariants.test.ts` or `tsc`:

- `RoomClient` leaves the room on unmount; never remount it via `key` or navigation (including language switches).
- Declare gameplay-only components with `gamePart()` in `RoomClient.tsx` so the lobby preloads them and stale releases reload once via `reloadForMissingPart`.
- Use server-synced `useNowAt` / `useSecondsLeft` (`src/lib/useNow.ts`) for timers and One/Catch windows.
- Keep audio unlock user-gesture driven, and animate only `transform` and `opacity` (Safari/WebKit parity).
- Never infer or expose hidden opponent cards, deck order, or private backend state.
