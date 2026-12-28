# Build Template Test Fixtures (independent cross-check)

Source: MIT-licensed `build-wars/gw-templates` (tests/JS/SkillTemplate.test.js), cross-checked against
the skill template format and our own codec (`src/shared/domain/buildCodec.ts`). Verified with a
standalone script on 2026-12-24:
re-encoding the decoded data with the LSB-first algorithm (tail zero bit, 6-bit padding) reproduces the
codes **exactly**.

| Template code | Primary | Secondary | Attributes (id → rank) | Skills |
|---|---|---|---|---|
| `OwFj0xfzITOMMMHMie4O0kxZ6PA` | 7 (Assassin) | 1 (Warrior) | 29→12, 31→3, 35→12 | 782, 780, 775, 1954, 952, 2356, 1649, 1018 |
| `OQZDAswzQqDuNmOTP2kBBiOwlA` | 5 (Mesmer) | 6 (Elementalist) | 0→12, 2→12, 3→3 | 234, 878, 934, 979, 2358, 65, 930, 2416 |
| `OQARUhAAAAAAAAAAAB` | (vendor edge fixture; 108 bits, needs 111) | — | — | — |

Note: the third vendor fixture is truncated (rejected by our strict decoder) and is intentionally not used.
Fixtures 1 & 2 (and additional real templates in `tests/unit/codec.test.ts`) are the hard references.

Encoding rules confirmed:
- Bits are written **LSB-first** per value, packed 6 bits per character LSB-first, alphabet
  `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=`, no `=` padding.
- Header 4 bits = 14, version 4 bits = 0.
- Profession length code 2 bits = `max(0, floor((bitLength(max(primary, secondary)) - 4) / 2))`;
  id length = code*2 + 4.
- Attribute count 4 bits; attribute length code 4 bits = `max(0, bitLength(maxAttributeId) - 4)`;
  id length = code + 4; rank 4 bits.
- Skill length code 4 bits = `max(0, bitLength(maxSkillId) - 8)`; id length = code + 8; 8 skills.
- **Tail: 1 zero bit** (non-optional per wiki), then pad the final 6-bit group with zeros.
- Attributes are written in the order given (ascending id in the fixtures).
- `bitLength(0) = 1`; `bitLength(n)` = number of bits needed for `n`.
