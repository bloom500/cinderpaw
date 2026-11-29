// @vitest-environment node
/**
 * The engine checks and teaches OpenUI programs from a copy of the library the
 * app draws with. After an upgrade of @openuidev/react-ui the two can drift:
 * the engine would refuse pieces the app draws, or teach ones it no longer has.
 * Fix by running `bun scripts/openui-library.ts` from frontend-react.
 */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { librarySnapshot } from '@/lib/openuiLibrary';

it("the engine's copy of OpenUI's library matches the installed library", () => {
  // Tests run from frontend-react, like the script.
  const engine = JSON.parse(readFileSync('../CinderpawAgent/src/tools/builtin/openui-library.json', 'utf8'));
  expect(engine).toEqual(JSON.parse(JSON.stringify(librarySnapshot())));
});
