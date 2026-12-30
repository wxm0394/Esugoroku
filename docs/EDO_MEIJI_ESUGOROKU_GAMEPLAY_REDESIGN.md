# Esugoroku: Edo–Meiji E-Sugoroku Gameplay Redesign

- Document type: Formal Gameplay Redesign Specification (historical research baseline + implemented rules spec)
- Version: V2.0 (Historical E-Sugoroku Redesign)
- Target project: `wxm0394/Esugoroku`
- Design goal: Restore the gameplay structure of late-Edo to Meiji paper *e-sugoroku* (picture sugoroku), rather than turning it into a tactics wargame, card RPG, or resource-management game.
- Important boundary: Both this document and the codebase (`sourceNote: 'museum-verified' | 'historical-adaptation'`) strictly distinguish between gameplay confirmed by museum archive sources and modern digital-game adaptations. Elements without historical evidence are never presented as historical rules.

---

## 0. Design Conclusion & Implementation Status

The core loop of Esugoroku's default primary mode (`ruleMode: 'historical'`) has been restored to:

**Inspect the illustrated square → Roll a single six-sided die (1–6) → Compute the destination according to the board's `movementMode` → Execute the square's `landingInstruction` once → Next player's turn → First player to reach "Agari" (「上り」) wins.**

The primary mode uses historical *e-sugoroku* rules. Player interaction arises mainly from turn order, route progression, and square events along the shared journey—not from attacking opponents, stealing resources, building charm loadouts, or activating combat skills. Two additional modes are preserved:
- **Special Historical Variant Mode (`ruleMode: 'kitsune'`)**: Reconstructs Utagawa Kunisato's Ansei 4 (1857) *Shinkufū Ken Sugoroku* (《しん工夫けん双六》, Fox-Ken Famous Places Sugoroku), supporting clockwise/counter-clockwise bidirectional routes and *kitsune-ken* (fox / village headman / hunter) confectionery-token (*kashi*) duels when players meet on the same square.
- **Legacy Extended Rules Mode (`ruleMode: 'legacy'`)**: Retains backward compatibility for V1.1–V1.3 charms, hand cards, travel coins, Ao-Andon lanterns, and the three-armaments system. In the primary historical mode, all 36 *nishiki-e* prints and 12 *mamorifuda* charms remain available as an ukiyo-e art album and cultural appreciation collection.

### Non-Negotiable Principles

1. **The board text is the ruleset.** Never override each scroll's printed instructions with a generic combat system.
2. **The die only determines movement.** AI and human players follow the exact same rules; the AI never chooses its die face or receives hidden advantages.
3. **Pieces represent players.** Multiple pieces may share the same square by default (`allowSharedSquare: true`); landing together does not automatically knock back, rob, or block opponents.
4. **Squares must carry narrative value.** Every square depicts a famous site, historical figure, story episode, or period custom—not a bare numbered track.
5. **Preserve distinct *e-sugoroku* board structures.** *Mawari* (`mawari`), *tobi* (`tobi`), and *tobi-mawari* (`tobi-mawari`) each use their own movement data model and engine logic.
6. **Collectibles do not affect match outcomes.** Ukiyo-e prints, portraits, encyclopedias, and titles serve appreciation, unlocking, and collection only; they no longer grant movement or combat buffs in the primary historical mode.

---

## 1. Historical Basis: Verified Gameplay Mechanics

### 1.1 Mawari-Sugoroku (廻り双六 / `movementMode: 'mawari'`)

Players start at "Furidashi" (「振り出し」) and advance along a continuous track according to the die roll, aiming to reach "Agari" (「上り」) first. Tokyo Gakugei University classifies Edo-period Tōkaidō travel sugoroku as the foundational form of *mawari-sugoroku*: departing from Nihonbashi, advancing through the Tōkaidō post stations by die rolls, and finishing in Kyoto.

### 1.2 Tobi-Sugoroku (飛び双六 / `movementMode: 'tobi'`)

This is **not** "move along a linear track and randomly add/subtract squares." Each illustrated square lists destination squares mapped to specific die faces (`dieDestinations: { 1..6: targetNodeId | null }`); upon rolling a number, the player jumps directly to the designated square. Some die faces may have no listed destination (`null`); per Tokyo Gakugei University documentation, when an unlisted face is rolled, the piece stays in place (`tobi_stay`).

### 1.3 Tobi-Mawari-Sugoroku (飛び廻り双六 / `movementMode: 'tobi-mawari'`)

A hybrid of *mawari-sugoroku* and *tobi-sugoroku*: players generally advance square by square, but certain squares use printed kana indices or narrative captions to trigger jumps, setbacks, rests, or switches onto another route segment.

### 1.4 Landing Instructions & Goal Rules (`landingInstruction` & `goalRule`)

Common instructions confirmed across Edo-period museum holdings include:

- "Tomari" / "Ikkai yasumi" (「泊」「一回休み」, `type: 'rest'`): skip one or more turns.
- Directed jumps forward (`type: 'moveTo'`), setbacks to an earlier square (`type: 'returnTo'`), or return to the start (`type: 'restart'`).
- Overshoot handling at the goal as printed on each board (`goalRule: { type: 'exact-bounce' | 'reach' }`).
- Famous sites, post stations, local specialties, figures, poems, distances, and river-crossing fees are integral board content.

### 1.5 Reference Museum Holdings

1. **Mie Prefectural Museum — *Tōkaidō Gojūsan-eki Dōchūki Saiken Sugoroku* (《東海道五十三駅道中記細見雙六》)**: Starts at Nihonbashi, spirals through the post stations to Kyoto's Sanjō Ōhashi and Imperial Palace; records distances, local specialties, and river-crossing tolls; includes Ōi River flood stoppages (rest), forgetting a travel permit at Hakone (return to Odawara), and advancing from Yokkaichi to Seki-juku.
2. **Tokyo Gakugei University Educational Contents Archive — *Hyakushu Kaidan Yōbutsu Sugoroku* (《百種怪談妖物双六》, E120200301)**: Starts from children gathered to tell *Hyakumonogatari* ghost stories and ends at the "Monster Cat of the Old Palace" (「古御所の妖猫」), structured as a *tobi-sugoroku*.
3. **National Diet Library — *Eiyū-zoroi Iroha Sugoroku* (《英勇揃伊呂波双六》)**: Pairs samurai heroes with *iroha* kana characters; each square's kana is a key clue for identifying the figure and subsequent movement, themed around heroic deeds and lordly rewards.
4. **National Institute of Japanese Literature — *Genji Monogatari Gojūyon-jō E-Sugoroku* (《源氏物語五十四帖絵双六》) / Court Literature Sugoroku**: Starts at "Kiritsubo" (「桐壺」), journeys through the chapters, waka poems, and characters of *The Tale of Genji*, and concludes at the Rokujō-in Picture Contest (*Eawase*) goal.
5. **Tokyo Metropolitan Library / National Diet Library — *Shinkufū Ken Sugoroku* (《しん工夫けん双六》, Ansei 4 / 1857, illustrated by Utagawa Kunisato)**: Arranges famous Edo landmarks in a ring; players travel in opposite directions and resolve encounters via *kitsune-ken* (fox, village headman, hunter), wagering confectionery tokens (*kashi*).

---

## 2. Global Core Rules & Implementation Architecture

- **Player count**: Supports 2–4 players (`playerCount: 2..4`) with four purely cosmetic wooden pieces (`旅人・壱`, `白狐・弐`, `武者・参`, `姫・肆`).
- **Fair six-sided die**: All players (human and AI) share `EsugorokuCore.rollDie` (32-bit Mulberry32 PRNG + rejection sampling at `UNBIASED_U32_LIMIT = 4294967292`).
- **Single landing instruction execution (`executeLandingInstructionOnce`)**: After each die roll and move, the destination square's `landingInstruction` executes at most once, preventing recursive infinite chains.
- **Shared squares (`allowSharedSquare: true`)**: All four scrolls allow multiple pieces to occupy the same square peacefully with no knockback or stealing.
- **Full 53-station toggle (`setTokaidoRouteScale('compact' | 'full53')`)**: Scroll I (Tōkaidō) supports live switching between the 25-square "Compact Journey" and the 55-square "Complete 53 Stations of the Tōkaidō" (Nihonbashi + 53 post stations + Kyoto Sanjō Ōhashi).
