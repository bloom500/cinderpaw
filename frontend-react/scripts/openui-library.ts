/**
 * Copies OpenUI's chat library (schema + prompt, see src/lib/openuiLibrary.ts)
 * into the engine, which cannot load React components. Run from frontend-react
 * after upgrading @openuidev/react-ui:
 *
 *   bun scripts/openui-library.ts
 *
 * src/components/chat/__tests__/openuiLibrary.test.ts fails while the copy is stale.
 */

import { writeFileSync } from 'node:fs';
import { librarySnapshot } from '../src/lib/openuiLibrary';

const ENGINE_COPY = '../CinderpawAgent/src/tools/builtin/openui-library.json';
writeFileSync(ENGINE_COPY, `${JSON.stringify(librarySnapshot(), null, 1)}\n`);
console.log(`wrote ${ENGINE_COPY}`);
