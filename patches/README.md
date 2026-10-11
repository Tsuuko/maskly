# bidi-js 1.1.0 patch

- Index embedding levels, reordering and mirroring by Unicode code points (`Array.from`), not UTF-16 code units. Otherwise supplementary characters such as emoji can change the ordering of adjacent ASCII words and bypass subject filters.
- Refresh character classes using Unicode 17.0.0 [DerivedBidiClass.txt](https://www.unicode.org/Public/17.0.0/ucd/extracted/DerivedBidiClass.txt), including its `@missing` defaults. Keep upstream's delta/base-36 data format and its default `L` class. The Unicode license is included in the generated data and distributed builds.
- Both distributed module formats and source are patched. `pnpm install --frozen-lockfile` applies the checked-in patch automatically.

Verified against all 1,114,112 code points in the class data and all 91,707 cases in Unicode 17.0.0 [BidiCharacterTest.txt](https://www.unicode.org/Public/17.0.0/ucd/BidiCharacterTest.txt). When upgrading the dependency, retain the supplementary-character regression tests in `packages/shared/src/subject.test.ts` until upstream fixes this indexing.
