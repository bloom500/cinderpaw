/**
 * What the engine needs from OpenUI's chat library: its JSON Schema (what the
 * parser checks a program against) and its prompt (the pieces and rules the
 * model reads). scripts/openui-library.ts writes this into the engine
 * (CinderpawAgent/src/tools/builtin/openui-library.json); the test
 * __tests__/openuiLibrary.test.ts fails while that copy is stale.
 *
 * Imported by the script and the test only, never by the app: the app draws
 * with the library itself (OpenUiView), lazily.
 */

import { openuiChatLibrary, openuiChatPromptOptions } from '@openuidev/react-ui/genui-lib';

export function librarySnapshot() {
  return {
    root: 'Card',
    schema: openuiChatLibrary.toJSONSchema(),
    // Their rules and only their two short examples: all five made the guide
    // 53,000 characters (~13k tokens) on every chat's first use; this is ~36,000.
    prompt: openuiChatLibrary.prompt({
      ...openuiChatPromptOptions,
      examples: (openuiChatPromptOptions.examples ?? []).filter((e) => e.length < 3000),
    }),
  };
}
