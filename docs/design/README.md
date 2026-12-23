# Design docs

One document per system, written by `architect` (or the owning domain agent with architect review) before implementation starts. Each covers: purpose, state owned, commands handled, events emitted, tick-phase participation, interfaces exposed to other systems, determinism notes, invariants qa will check, and tests the owner must ship. Tunable parameters live in `data/`, never in code.

| Doc                             | Owner of the code                     | Milestone                            |
| ------------------------------- | ------------------------------------- | ------------------------------------ |
| `engine.md`                     | engine                                | 0                                    |
| `accounting.md`                 | accounting                            | 0 (M1 additions in sections 1, 2, 7) |
| `economy.md`                    | economy                               | 1                                    |
| `manufacturing.md`              | manufacturing                         | 1                                    |
| `retail.md`                     | retail                                | 1                                    |
| `finance.md`                    | finance                               | 1                                    |
| `player-flow.md`                | ui + sim root                         | 1                                    |
| `schema-m1.md`                  | schema (request)                      | 1                                    |
| `m2-economy.md`                 | economy                               | 2                                    |
| `logistics.md`                  | logistics                             | 2                                    |
| `m2-manufacturing-retail.md`    | manufacturing, retail                 | 2                                    |
| `m2-accounting-subsidiaries.md` | accounting (+ engine, finance delta)  | 2                                    |
| `schema-m2.md`                  | schema (request REQ-005), content     | 2                                    |
| `m3-finance.md`                 | finance                               | 3                                    |
| `ai-competitors.md`             | ai-competitors                        | 3                                    |
| `schema-m3.md`                  | schema (request REQ-006), game-design | 3                                    |
| `hr.md`                         | hr                                    | 4                                    |
| `performance.md`                | all systems; qa enforces              | 2 to 4                               |

Related ADRs for M1: 010 (content in scenario), 011 (price discovery), 012 (inventory valuation and holder accounts), 013 (M1 direct transfer), 014 (overdraft and spend classes; corrected in the M1 review).

Related ADRs for M2: 015 (anchored, segmented demand), 016 (bounded stochastic processes), 017 (logistics is the only mover; retail before logistics), 018 (events are transitions; structured rejections), 019 (journal window, coalescing, bounded history), 020 (quality points; one lot implementation), 021 (legal entities, groups, consolidation), 022 (listings, contracts, NPC seller of last resort), 026 (authored money in epoch prices). For M3: 023 (equity register, bounded stock price, bonds deferred), 024 (bankruptcy terminates), 025 (AI acts only through commands).

Each M1 doc carries "As built" blocks with the M1 review rulings; where an M2 doc differs from an M1 doc, the M2 doc wins from schema v3.

Dispatch order (what can run in parallel):

- **M1 follow-ups first** (parallel): finance (accrual, overdraft debt, payment preview), economy (preview), manufacturing (one-line fix), engine + schema (save integrity), ui (IndexedDB), qa (replay check).
- **M2:** (1) schema v3, then engine (`MIGRATIONS[2]`, `COMPANY_SERVICE`, guards) and accounting (lots, coalescing, retention, tax, groups) in parallel, with content authoring starting as soon as the content validators land; (2) economy, manufacturing and retail in parallel (manufacturing and retail need accounting's lot helpers; retail needs economy's new clearing signature, which is fixed in `m2-economy.md` section 8, so it can code against the interface); (3) logistics, which needs the `receiveInput`/`withdraw`/`receive` signatures of step 2 (fixed in the docs) and can therefore start in parallel with step 2 and integrate after it; finance's delta any time after accounting; (4) ui and qa throughout, gate at the end.
- **M3:** (1) schema v4 and the engine guards; (2) finance (equity, ratings, offers, bankruptcy) in parallel with `liquidateOwner` in manufacturing, retail and logistics and with accounting's `setParent`/`closeEntity`/builders; ai-competitors in parallel against the M2 command set, adding the finance and M&A rules once finance's commands land; (3) game-design scenarios and balance; qa's 20 x 20 sweep; ui.
