/**
 * OpenUI mounts its "Inspect" widget (a round logo, bottom right) by itself in development builds
 * (@openuidev/react-lang, devtoolsBootstrap). Release builds drop it already; this keeps the dev build the same,
 * so the app Darius tests looks like the one people get (28 Nov). It must run before OpenUI loads: OpenUiView
 * imports it first.
 */
(globalThis as Record<symbol, unknown>)[Symbol.for('openui.devtools.autoMount')] = true;

export {};
