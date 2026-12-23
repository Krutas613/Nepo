# ADR-025: AI corporations decide in `decide`, act only by commands, and services are read-only there

**Status:** Accepted (Milestone 3 design). Implements ADR-003 for the AI.

## Context

AI rivals must use exactly the player's commands, be deterministic, stay cheap at ten corporations,
and not fall into bankruptcy spirals, total monopoly or price wars. A service API reachable from
`decide` includes write methods (`withdraw`, `receive`, `post`), and the slice-ownership check
deliberately ignores slices touched through a service, so nothing stops an AI from cheating by
accident.

## Decision

- **One system, `ai`, phase `decide` only.** It reads `ctx.state`, read-only service methods and
  `ctx.events`, and calls `ctx.submit`. It mutates only `state.ai`. Commands take effect at the next
  tick's `apply`, exactly like the player's.
- **Engine guard:** during `decide`, `ServiceHandle.slice()` throws
  `InvariantError('services.write_in_decide')`, so any service write from the AI fails loudly.
  `ctx.submit` rejects an issuer whose `controller` is not `ai`.
- **Profiles and difficulty are data** (`data/ai/profiles.json`, `data/ai/difficulty.json`):
  weights, hurdle rate, leverage cap, cash buffer, price bias, exit patience; difficulty changes
  decision cadence, estimate noise, pipeline awareness and reaction lag, never resources or prices.
- **Cadence is staggered.** Five decision classes (pricing, operations, expansion, finance,
  strategy) with base periods in content; each corporation's next tick per class is stored in its
  slice and offset by its ordinal, so per-tick AI work is `O(corporations / period)`.
- **Guard rails are part of the decision functions, not tuning:** price floor at unit cost plus a
  minimum margin; a cap on each price step and on undercutting; maximum leverage and a cash buffer
  before any discretionary spend; one build per expansion decision; cool-downs per market after a
  build, an exit or a failed bid; awareness of capacity under construction; a market-share cap
  above which the AI stops expanding in that market.
- **Randomness** comes only from `ai/corp/<companyId>`, one stream per corporation, with a fixed
  number of draws per decision.

## Consequences

- "No cheating" is enforced by the engine, not by review alone.
- Adding or removing a corporation does not perturb another's random sequence.
- The AI can do nothing the UI cannot; every AI capability needs a command first (close, delist,
  supply rules, listings, offers), which is why those commands are in M2.
- Heuristics are simple and inspectable; stronger play comes from better estimates and faster
  cadence, not from hidden information.
