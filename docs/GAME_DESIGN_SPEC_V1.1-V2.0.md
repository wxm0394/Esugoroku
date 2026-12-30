# Esugoroku Game Design Specification (V1.1–V2.0)

- Project: Edo Ukiyo-e E-Sugoroku (E-Sugoroku)
- Document type: Game Design & Implementation Specification (GDD + Technical Contract)
- Version scope: V1.1, V1.2, V1.3, V2.0
- Status: Implementation baseline (V1.1–V1.3 implemented in `mobile/js/core.js`, `mobile/js/boards.js`, `mobile/js/state.js`, and `mobile/js/main.js`)
- Code baseline: `main @ ccd9cdc78d1280ac7a1ad5d0462af753b027faf8`
- Recommended repo path: `docs/GAME_DESIGN_SPEC_V1.1-V2.0.md`
- Design goal: Preserve the distinct identity of all four ukiyo-e sugoroku scrolls while elevating gameplay from an "auto-roll race" into "random movement + tactical decisions + confrontation + collection progression."

---

## 0. Document Purpose & Conclusions

This specification defines the gameplay direction, rule boundaries, state model, implementation order, and acceptance criteria for evolving Esugoroku to V2.0. It serves as the authoritative execution contract for engineering agents. If an implementation needs to alter any rule defined here, this document must be updated first (or an explicit design decision recorded); agents must not invent win/loss rules ad hoc.

### 0.1 Current Version Assessment

The project currently includes:

- Four independent ukiyo-e themed boards and route topologies.
- 36 *nishiki-e* collectible cards and an opening passive buff prototype.
- 12 charms (each player drafts 3 per match), same-square conflicts, armament collection and combat stances, active good/evil route branching, yōkai jump tables, and four Ao-Andon lanterns.
- Dice animations, board rendering, sound effects, art gallery, offline play, and browser E2E tests.
- Authoritative JavaScript rules engine (`mobile/js/core.js`) alongside the early legacy C11 prototype (`core/esugoroku.c`).

### 0.2 Core Product Positioning

Esugoroku is a light-strategy tabletop game rooted in Edo-period Japanese ukiyo-e and traditional *e-sugoroku*.

Its core experience rests on four pillars:

1. **Dice create uncertainty**: The die governs movement; players cannot directly control randomness.
2. **Players manage uncertainty**: Routes, charms, *nishiki-e* buffs, and special-square decisions mitigate risk or create openings.
3. **Board theme drives strategy**: Each of the four scrolls must present distinct core decisions rather than cosmetic reskins.
4. **Collection drives long-term goals**: Galleries, achievements, collectibles, and match records motivate replayability without pay-to-win or raw stat domination.

### 0.3 Design Principles (Mandatory)

- Preserve the existing visual style, layout, music, and art direction across all four scrolls; gameplay iteration must not depend on a visual rewrite.
- Human players and AI share the exact same dice, board, and charm rules.
- All win/loss-affecting logic is computed in the pure rules engine; Canvas, DOM, and animation layers only present results.
- Each scroll must offer at least one active choice with real risk/reward trade-offs.
- Single-match strategy must remain approachable; do not turn *e-sugoroku* into a heavy TCG or RPG.
- Every new mechanic must be automatically testable and clearly explain why it triggered, whom it affects, how long it lasts, and how it clears.
- Existing save data (collections and settings) must be preserved; updates must never silently wipe player progress.
- All gameplay runs offline with no mandatory cloud services, accounts, tracking, or online dependencies.

---

## 1. Version Roadmap & Scope

| Version | Goal | Key Deliverables |
|---|---|---|
| V1.1 | Rule & fairness stabilization | Unified fair dice, rule consolidation, pure rule state, preview parity, turn cap, save migration |
| V1.2 | Four-scroll strategic depth | 12 charms, scroll-unique active mechanics, tactical choice UI, AI support for new choices |
| V1.3 | Collection & progression | Deterministic unlocks for all 36 *nishiki-e*, achievements, stats, AI difficulty tiers, challenge goals |
| V2.0 | Complete game experience | Four-scroll grand tour campaign, local 2-player, mid-match save/resume, deterministic replay, challenge mode |

### 1.1 Out of Scope

The following are explicitly excluded from V1.1–V2.0:

- Online matchmaking, leaderboard servers, real-time multiplayer networking, or cloud saves.
- Real-money transactions, IAP, gacha monetization, ads, or commercial economies.
- Converting the game into a real-time action game or large-scale RPG.
- Full rewrites of the Canvas/Three.js renderer, audio engine, or art assets.
- Adding filler random events with no meaningful player decision just to look complex.
- Allowing the AI to pick die rolls, peek at hidden RNG outcomes, or receive extra resources.

---

## 2. Global Rules Contract (V1.1 Prerequisite)

### 2.1 Fair Dice Rolling

**Rule definition:**

- All players (human, AI, local 2-player) roll a uniform 1–6 die using 32-bit unsigned integer rejection sampling (`LIMIT = 4294967292`) to eliminate `2^32 % 6` modulo bias so each face has exact probability `1/6`.
- Each player turn generates exactly one official die result, which serves as the sole rules input.
- Dice animations must visually display that result; physics collisions, frame rate, or viewport size must never alter the rules result.
- The AI must never iterate over outcomes 1–6 and cherry-pick the highest-value roll.
- The AI may evaluate routes, use tactics, pick charms, and choose branches or combat stances, but cannot control die outcomes.
- Test environments support injectable deterministic RNG / seeds; production uses a browser-safe uniform RNG source.

**Implementation requirements:**

- Abstract die generation behind a unified interface such as `rollDie(rng) -> 1..6`.
- UI `startRoll()` requests the result and triggers animation; the rules engine only receives the roll value and never invokes RNG directly.
- AI and human turns call the exact same die entry point.
- Tests can inject fixed roll sequences for deterministic reproduction.

**Acceptance criteria:**

- Identical seeds and player action sequences produce identical match outcomes.
- No AI code path enumerates rolls 1–6 to select an optimal die face.
- Human and AI use the same official die generator.
- The settled face of the 3D/physics die matches the rules outcome.

### 2.2 Turn Phases

All turns follow a unified phase state machine; the UI must never skip rule states:

1. **PRE_TURN**: Check skip-turn status, charm cooldown recovery, and any pending choices.
2. **PRE_ROLL_CHOICE**: Player may activate eligible pre-roll tactics or charms.
3. **ROLLING**: Generate the official die result and play the roll animation.
4. **RESOLVING**: Move the piece, resolve jumps, goals, resources, and conflicts per rules.
5. **PENDING_CHOICE**: Pause for player input if the landing square triggers a branch, route, or combat choice.
6. **TURN_END**: Record history, advance active player, update cooldowns.
7. **SETTLEMENT**: Resolve victory or turn-cap adjudication.

Each action produces one deterministic rule outcome. While animations play, duplicate submissions, double charm consumption, and duplicate state transitions are forbidden.

### 2.3 Resolution Order

Each normal roll resolves in the following strict order (special squares may pause at explicit decision points):

1. Verify the match is active, the current player is valid, and the die value is 1–6.
2. Process skip-turn state for the active player; a skipped turn performs no movement but still counts as an action.
3. Update the active player's cooldowns and charm recovery counters.
4. Apply pre-declared movement buffs (e.g., *Hayakago*, Wind Charm, first-turn bonus).
5. Advance along the directed route and record the **contact node** where the piece stops. Nodes passed through without stopping do not trigger landing effects.
6. If the contact node is not the goal, resolve its resource/collectible features (armaments, specialties, lanterns, grudge marks) using each player's independent claim rules.
7. Perform at most one die-lookup jump from the contact node; unconditional infinite jump chains are forbidden. Apply any rest/negative effects defined on the contact node.
8. Check whether the post-jump final position reaches the goal, whether the goal is locked, and whether victory is achieved; Tōkaidō also enforces exact-roll / overshoot-bounce rules.
9. Resolve same-square encounters/duels at the final position.
10. If an active decision is required, transition to `PENDING_CHOICE`; otherwise finish the turn.
11. Record events, state snapshots, and action history.

The contact node is the square where the piece actually lands and triggers rules; a jump destination updates only the final position and does not recursively trigger resources, rests, or secondary jumps in the same turn. Goal checks and same-square conflicts still evaluate at the post-jump final position. This allows "specialty/lantern + yōkai jump" to coexist cleanly on a single node without chained jumps or double claims.

### 2.4 Same-Square Conflict

- All four scrolls retain same-square encounters, with scroll-specific effects.
- Start and goal squares do not trigger standard same-square conflicts.
- Standard scrolls: the displaced player is pushed back 2 squares.
- *Eiyū-zoroi*: enters combat stance selection per V1.2 rules.
- Only *Eiyū-zoroi* allows stealing armaments from an opponent.
- Conflict event logs must record attacker, defender, before/after positions, knockback distance, and whether any resource was stolen.
- Knockback cannot push a piece before the start square; on branching/complex routes, knockback must follow route history or directed edges rather than naive node-ID subtraction.

### 2.5 Unified Tsujikaze Ambush Rules

The shared "Tsujikaze Ambush" tactic is preserved, but V1.1 unifies eligibility so AI and human rules are strictly symmetric:

- Usable only before one's own die roll.
- Usable only when the opponent leads by at least 3 squares in effective route progress (for legacy callers, compatible when `options.allowAnyLead !== false` and base conditions hold).
- Pulls the opponent back 2 route nodes, never before the start.
- Cannot target an opponent on the goal square or in the pre-goal safe zone.
- Cooldowns are tracked per player in that player's own turns, not global half-turns.
- Base cooldown is 4 of the player's own active turns, resetting upon use.
- Human and AI share the exact same eligibility function.
- If the target holds a defensive effect such as the Decoy Charm, resolve defense before determining ambush success.

### 2.6 Turn Cap & Timeout Settlement

Board `maxTurns` must be enforced as a real rule rather than unused metadata:

- Actions are counted globally in **ply** (each completed turn by any player increments ply by 1).
- Default hard cap is 120 ply; individual scrolls may tune between 100 and 150 ply.
- If no player reaches the goal by the cap, enter timeout settlement.
- Tie-breaking compares route progress first, then scroll objective resources, then declares a draw.
- Skipped turns or animation stalls must never extend matches indefinitely.
- Settlement UI must explicitly display "Normal Agari" vs. "Turn-Cap Decision" and never disguise a timeout win as a normal finish.

### 2.7 Preview & Rule Parity

- Move previews must invoke the exact same pure simulation function as live turns.
- Preview inputs include current state, player, die value, pending buffs, jump multipliers, and active route choice.
- Previews must never consume charms, increment turn counters, mutate history, or unlock collectibles.
- Preview output includes not only the final node, but also path, jumps, rest status, conflict triggers, and potential victory.
- If a branch or combat choice is unresolved, previews must explicitly indicate "Choice required" instead of guessing.

### 2.8 Single Rules Authority & C11 Prototype Status

- `mobile/js/core.js` is the authoritative runtime rules engine for the browser game.
- All win/loss-affecting state transitions must come from pure functions / rules APIs in `core.js`.
- `main.js` must never directly mutate player positions, resources, victory state, lanterns, specialties, armaments, karma/balance, or cooldowns.
- `main.js` handles input, animations, audio/visual presentation, HUD, and event rendering only.
- `core/esugoroku.c` is retained as a legacy standalone rules prototype and no longer claims feature parity with the current browser version.
- `README`, `ARCHITECTURE`, and `TEST_REPORT` must accurately reflect the actual test targets and versions.

---

## 3. V1.2: Shared Tactical Systems

### 3.1 Charms as True Loadout Choices

Charms expand from 3 to 12. Before each match, every player drafts 3 charms from the available pool instead of equipping all charms by default. The original 3 charms are retained.

| Charm | ID | Category | Rule |
|---|---|---|---|
| Post-Station Ward (宿場守り) | `stay` | Defense | Negates one skip-turn caused by a rest/lodging square |
| Yōkai Seal (妖怪封じ) | `guard` | Defense | Negates one negative jump |
| Express Palanquin (早駕籠) | `dash` | Movement | Adds +1 step to one movement |
| Reroll Talisman (重骰符) | `reroll` | RNG Control | Reroll once after rolling and before moving; new result must be accepted (1 per match) |
| Decoy Charm (替身符) | `decoy` | Defense | Negates one same-square knockback and resource theft (or ambush pullback) |
| Counter Charm (反击符) | `counter` | Counter | After being attacked on the same square, pushes the attacker back 1 square (once per charge) |
| Wind Talisman (风行符) | `wind` | Movement | Use before rolling for +2 steps on that move; cannot stack with `dash` on the same turn |
| Purify Charm (净心符) | `purify` | Defense/Active | Actively clears own rest or grudge mark before rolling; also auto-cancels one skip-turn or negative jump on landing |
| Tōkaidō Travel Pass (东海道旅券) | `tokaido_pass` | Scroll-Specific | Tōkaidō only; starts with 2 travel coins to waive rest stops or cancel one checkpoint setback |
| Ao-Andon Ward (青行灯守) | `andon_ward` | Scroll-Specific | Hyakushu Kaidan only; after lighting all 4 lanterns, boosts the next positive yōkai jump multiplier from 2× to 3× (once) |
| Hatamoto Gunbai (旗本军配) | `gunbai_seal` | Scroll-Specific | Eiyū-zoroi only; grants immunity to armament theft in the first armament duel, then consumed |
| Waka Tanzaku (和歌短册) | `waka_slip` | Scroll-Specific | Genji Eawase only; previews near-term risk summaries for both paths at the good/evil fork or pre-selects a route |

---

## 4. Scroll-Specific Gameplay Specs (V1.2 Core Deliverables)

- **Scroll I — Tōkaidō (Journey Resource & Risk Management, 25 squares / Goal #24)**: Three specialty squares (`#2 Dojō-nabe`, `#7 Inari-zushi`, `#12 Uji Tea`, defined in `TOKAIDO_GOURMET_BITS`) grant a specialty flag and 1 travel coin (cap 3) on first arrival; `#16 Suruga Mariko-juku` is a `+2` forward jump square. Landing on a rest stop or checkpoint setback allows spending 1 travel coin to negate it.
- **Scroll II — Hyakushu Kaidan (Lantern Exploration & Hyakki Yagyō, 25 squares / Goal #24)**: Four Ao-Andon lantern nodes (`#4`, `#10`, `#16`, `#22`), tracked independently per player via bitmask (`1/2/4/8`). Collecting all four lanterns (`mask === 15`) grants a personal "Hyakki Yagyō Ready" state that doubles the next positive yōkai jump (`×2`, or `×3` with `andon_ward`); it is not consumed on the turn the 4th lantern is lit, nor on negative jumps.
- **Scroll III — Eiyū-zoroi (Three Armaments, Combat Stances & Seizure, 24 squares / Goal #23)**: Requires collecting Helmet (*Kabuto*), Great Sword (*Tachi*), and War Drum (*Jindaiko*) to achieve Grand Agari. Same-square encounters offer three combat stances: `assault` (knockback 3 + steal 1 missing armament), `feint` (knockback 1 + temporary ward), and `defend` (no knockback + temporary ward protecting owned armaments).
- **Scroll IV — Genji Eawase (Good/Evil Fork & Risk-Reward, 27 squares / Goal #26)**: At the `#15 Sekiya` fork, both human players and AI actively choose between the "Refined Path" (`good`, `#16–#20`) and the "Asura Path" (`evil`, `#21–#25`); die-parity fallback is kept only for non-interactive fast resolution (`pauseOnChoice: false` with no preset `branchChoice`). `genjiBalance` and grudge marks are maintained in `core.js` rule state.

---

## 5. V1.3: Nishiki-e Collection, Unlocks & Progression

- Retains the 13 starter cards and all previously unlocked cards (`esugoroku.profile.v1` migrates losslessly to `esugoroku.profile.v2`).
- Switching scrolls no longer unlocks all 9 cards at once; cards unlock deterministically by completing matches, defeating Normal/Hard/Master AI, and completing each scroll's core mechanic objectives.
- Supports four AI difficulty tiers: `easy`, `normal`, `hard`, and `master` (finite-depth Expectiminimax game-tree search with Max decision nodes, Min opponent nodes, and 1–6 Chance nodes). All difficulty tiers use the exact same fair 1–6 random die.
