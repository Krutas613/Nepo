# Architecture Decision Records

Short ADRs, numbered `NNN-title.md`. Format: Context, Decision, Consequences, Status. Owned by `architect`.

| ADR | Decision                                                                              | Milestone |
| --- | ------------------------------------------------------------------------------------- | --------- |
| 001 | Deterministic seeded RNG with named sub-streams                                       | 0         |
| 002 | Integer money, moved only through the ledger                                          | 0         |
| 003 | Commands in, events out                                                               | 0         |
| 004 | One serializable world state                                                          | 0         |
| 005 | 360-day calendar                                                                      | 0         |
| 006 | Schema ownership and change process                                                   | 0         |
| 007 | Cross-system effects through services, not events                                     | 0         |
| 008 | Canonical JSON and state hash                                                         | 0         |
| 009 | The `close` phase is accounting-only                                                  | 0         |
| 010 | The content pack travels in the scenario                                              | 1         |
| 011 | Bounded-relaxation price discovery (amended by 015)                                   | 1         |
| 012 | Inventory valuation and holder accounts (amended by 017, 020)                         | 1         |
| 013 | M1 direct transfer in retail's market phase (superseded in M2 by 017)                 | 1         |
| 014 | Overdraft backstop and spend classes (corrected in the M1 review; bound in 024)       | 1         |
| 015 | Demand anchored to consumer valuation; segmented, share-weighted clearing             | 2         |
| 016 | Bounded mean-reverting macro and commodity processes from exact arithmetic            | 2         |
| 017 | Logistics is the only mover of goods; retail precedes logistics in `SYSTEM_ORDER`     | 2         |
| 018 | Events are transitions, not flows; structured rejections                              | 2         |
| 019 | Journal window with carried-forward openings, coalescing, bounded reports and history | 2         |
| 020 | Quality points on lots; one lot implementation in accounting                          | 2         |
| 021 | Legal entities, groups, computed consolidation; the issuer is the acting entity       | 2         |
| 022 | B2B by listings and contracts; the NPC source sells everything and buys nothing       | 2         |
| 023 | Equity register, bounded stock price, tender offers, ratings; bonds deferred          | 3         |
| 024 | Bankruptcy is an atomic liquidation with no contagion channel                         | 3         |
| 025 | AI acts only through commands in `decide`; services are read-only there               | 3         |
| 026 | Authored money is in epoch-year prices, indexed with `EconomyApi.inflate`             | 2         |
