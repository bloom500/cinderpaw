/**
 * OpenUI's whole chat library (openui.com, MIT), drawn in Cinderpaw's colours:
 * the charts, tables and cards of `show_ui`, and the forms of `show_form`. The
 * engine already parsed the program against a snapshot of this same library
 * (CinderpawAgent/src/tools/builtin/openui.ts), so what arrives here draws.
 *
 * Loaded lazily (AskUserCard, ChatWidget): a chat with no OpenUI piece never
 * downloads the library. Its look follows the app's theme: OpenUI's own light
 * and dark styles, with Cinderpaw's surfaces, text, orange and chart colours.
 */

import './openuiQuiet'; // before OpenUI: no Inspect widget in dev builds either
import { useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-shell';
import { parseStructuredRules, Renderer, useFormValidation, useIsStreaming, useStateField } from '@openuidev/react-lang';
import { CHART_PALETTE_KEYS, createTheme, DatePicker as Calendar, THEME_MODE_ATTRIBUTE, ThemeProvider } from '@openuidev/react-ui';
import { openuiChatLibrary } from '@openuidev/react-ui/genui-lib';
import '@openuidev/react-ui/components.css';
import '@openuidev/react-ui/defaults.css';
import './openui-cinderpaw.css';

/**
 * OpenUI's charts sample evenly spaced colours from a ramp (dark to light), as
 * their default blue one: two series take two far-apart shades. Cinderpaw's
 * ramp runs from ember to peach, a little brighter on the dark theme.
 */
const CHARTS_DARK = ['#B8390C', '#D2410F', '#E8632A', '#EE7A45', '#F29462', '#F5AD82', '#F8C5A3', '#FBDCC6'];
const CHARTS_LIGHT = ['#7A2408', '#922C09', '#A9350A', '#C23B0C', '#D2410F', '#E2602F', '#EC845A', '#F2A882'];
/** Every chart kind's palette: OpenUI's per-kind defaults otherwise win over the general one. */
const charts = (palette: string[]) => Object.fromEntries(CHART_PALETTE_KEYS.map((k) => [k, palette]));

const DARK = createTheme({
  background: 'transparent',
  foreground: 'rgba(45, 34, 27, 0.55)',
  popoverBackground: '#241B15',
  textNeutralPrimary: '#F5EBDD',
  textNeutralSecondary: 'rgba(245, 235, 221, 0.68)',
  textNeutralTertiary: 'rgba(245, 235, 221, 0.34)',
  textNeutralLink: '#FF934C',
  textBrand: '#FF934C',
  textAccentPrimary: '#FFFFFF',
  interactiveAccentDefault: '#D2410F',
  interactiveAccentHover: '#C23B0C',
  interactiveAccentPressed: '#A9350A',
  interactiveAccentDisabled: 'rgba(210, 65, 15, 0.4)',
  borderDefault: 'rgba(245, 235, 221, 0.08)',
  borderInteractive: 'rgba(245, 235, 221, 0.14)',
  borderInteractiveEmphasis: 'rgba(245, 235, 221, 0.3)',
  borderInteractiveSelected: '#D2410F',
  borderAccent: 'rgba(210, 65, 15, 0.14)',
  borderAccentEmphasis: 'rgba(210, 65, 15, 0.45)',
  borderAccentSelected: '#D2410F',
  ...charts(CHARTS_DARK),
});

const LIGHT = createTheme({
  background: 'transparent',
  foreground: 'rgba(255, 252, 247, 0.85)',
  popoverBackground: '#FFFCF7',
  textNeutralPrimary: '#1E1813',
  textNeutralSecondary: 'rgba(30, 24, 19, 0.66)',
  textNeutralTertiary: 'rgba(30, 24, 19, 0.32)',
  textNeutralLink: '#9A4421',
  textBrand: '#9A4421',
  textAccentPrimary: '#FFFFFF',
  interactiveAccentDefault: '#D2410F',
  interactiveAccentHover: '#B8390C',
  interactiveAccentPressed: '#A9350A',
  interactiveAccentDisabled: 'rgba(210, 65, 15, 0.4)',
  borderDefault: 'rgba(30, 24, 19, 0.08)',
  borderInteractive: 'rgba(30, 24, 19, 0.14)',
  borderInteractiveEmphasis: 'rgba(30, 24, 19, 0.3)',
  borderInteractiveSelected: '#D2410F',
  borderAccent: 'rgba(210, 65, 15, 0.12)',
  borderAccentEmphasis: 'rgba(210, 65, 15, 0.4)',
  borderAccentSelected: '#D2410F',
  ...charts(CHARTS_LIGHT),
});

/** The app's theme (data-theme on <html>), mirrored to OpenUI's own attribute. */
function useAppMode(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const [mode, setMode] = useState(read);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const next = read();
      root.setAttribute(THEME_MODE_ATTRIBUTE, next);
      setMode(next);
    };
    sync();
    const watch = new MutationObserver(sync);
    watch.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
  }, []);
  return mode;
}

/** "2027-11-16": the day the person picked, on their own calendar. */
const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** A day back to a Date for the calendar: "2027-11-16" (ours, or a date the model filled in). */
function dateOf(v: unknown): Date | undefined {
  if (v instanceof Date) return v;
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null;
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

type DayPickerProps = { name: string; mode?: 'single' | 'range'; rules?: unknown; value?: unknown };

/**
 * OpenUI's DatePicker, keeping the picked day as "2027-11-16" instead of a Date. Theirs keeps a
 * Date, which their "required" check counts as empty (a Date has no keys of its own), so a form
 * with a required date could never be sent (Darius, 28 Nov); and a Date reaches the agent as a
 * UTC instant, which is the day before anywhere east of London.
 */
function DayPicker({ props }: { props: DayPickerProps }) {
  const streaming = useIsStreaming();
  const validation = useFormValidation();
  const field = useStateField(props.name, props.value);
  const rules = useMemo(() => parseStructuredRules(props.rules as Parameters<typeof parseStructuredRules>[0]), [props.rules]);
  const checked = rules.length > 0;
  useEffect(() => {
    if (streaming || !checked || !validation) return undefined;
    validation.registerField(field.name, rules, () => field.value);
    return () => validation.unregisterField(field.name);
  }, [field.name, field.value, validation, checked, streaming, rules]);
  const set = (v: unknown) => {
    field.setValue(v);
    if (checked) validation?.validateField(field.name, v, rules);
  };
  if (props.mode === 'range') {
    const r = (field.value ?? {}) as { from?: unknown; to?: unknown };
    return (
      <Calendar
        mode="range"
        selectedRangeDates={r.from || r.to ? { from: dateOf(r.from), to: dateOf(r.to) } : undefined}
        setSelectedRangeDates={(x) => set(x ? { from: x.from && dayOf(x.from), to: x.to && dayOf(x.to) } : undefined)}
      />
    );
  }
  return <Calendar mode="single" selectedSingleDate={dateOf(field.value)} setSelectedSingleDate={(d) => set(d ? dayOf(d) : undefined)} />;
}

/** Their whole chat library, with that one piece swapped: same name and props, so the engine's snapshot still matches. */
const library = openuiChatLibrary.extend({
  components: { override: [{ ...openuiChatLibrary.components.DatePicker, component: DayPicker }] },
});

/** A button pressed: its message, and every value in the form state at that moment. */
export type OpenUiAction = { message: string; state: Record<string, unknown> };

export default function OpenUiView({ ui, onAction }: { ui: string; onAction?: (a: OpenUiAction) => void }) {
  const mode = useAppMode();
  // OpenUI's click event carries only the form's fields; the running state
  // also holds the $variables a prefilled field is bound to. Keep both.
  const state = useRef<Record<string, unknown>>({});
  return (
    <ThemeProvider mode={mode} lightTheme={LIGHT} darkTheme={DARK}>
      <Renderer
        library={library}
        response={ui}
        onStateUpdate={(s) => { state.current = { ...state.current, ...s }; }}
        onAction={(event) => {
          if (event.type === 'open_url') {
            const url = String((event.params as { url?: unknown }).url ?? '');
            // The system browser, as every link in the chat (ChatWidget): the app window never navigates away.
            if (/^https?:\/\//i.test(url)) void open(url).catch(() => window.open(url, '_blank', 'noopener,noreferrer'));
            return;
          }
          onAction?.({ message: event.humanFriendlyMessage, state: { ...state.current, ...(event.formState ?? {}) } });
        }}
      />
    </ThemeProvider>
  );
}
