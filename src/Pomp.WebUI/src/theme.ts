import { THEME_KINDS, type ThemePayload } from './protocol';

const overrides = new Set<string>();

/** Both host/theme and the VS Code body class select the light/dark palette used by the diagram and composer. */
export function applyTheme(theme: ThemePayload): void {
  if (!THEME_KINDS.includes(theme.kind)) return;
  const root = document.documentElement;
  const light = theme.kind === 'light' || theme.kind === 'high-contrast-light';
  root.dataset.theme = light ? 'light' : 'dark';
  root.toggleAttribute('data-high-contrast', theme.kind === 'high-contrast' || theme.kind === 'high-contrast-light');

  // Clear only our previous overrides, never the --vscode-* variables installed by the editor.
  for (const name of overrides) root.style.removeProperty(name);
  overrides.clear();
  function override(name: string, value: string): void {
    root.style.setProperty(name, value);
    overrides.add(name);
  }
  if (theme.colors) {
    for (const [name, value] of Object.entries(theme.colors)) {
      if (name.startsWith('--pomp-') && typeof value === 'string') override(name, value);
    }
  }
  const family = typeof theme.fontFamily === 'string' && theme.fontFamily.trim();
  if (family) {
    const first = /[",]/.test(family) || !/\s/.test(family) ? family : `"${family}"`;
    override('--pomp-font-family', `${first}, "Segoe UI", system-ui, sans-serif`);
  }
  if (theme.fontSizePx && theme.fontSizePx > 0) {
    override('--pomp-font-size', `${Math.min(Math.max(theme.fontSizePx, 10), 24)}px`);
  }
}

type Rgb = [number, number, number];

/** Reads CSS colors in any syntax as opaque RGB, blended over `base`. */
function colorReader() {
  const probe = document.body.appendChild(document.createElement('span'));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  return {
    read(value: string, base = '#000000'): Rgb {
      probe.style.color = value;
      context.fillStyle = base;
      context.fillRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(probe).color;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      return [red, green, blue];
    },
    dispose: () => probe.remove(),
  };
}

const hex = (color: Rgb) => `#${color.map(part => part.toString(16).padStart(2, '0')).join('')}`;
const mix = (from: Rgb, to: Rgb, amount: number) => from.map((part, i) => Math.round(part + (to[i] - part) * amount)) as Rgb;
const chroma = (color: Rgb) => Math.max(...color) - Math.min(...color);
function luminance(color: Rgb): number {
  const [red, green, blue] = color.map(part => part / 255 <= 0.03928 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
/** WCAG 2.x contrast ratio (1..21). */
function contrast(a: Rgb, b: Rgb): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const WHITE: Rgb = [255, 255, 255], BLACK: Rgb = [0, 0, 0];

/**
 * The colors ThemeBridge.cs chooses by contrast. One hue for buttons, tab lines, badges and toggles: the primary button takes the first
 * chromatic theme color that stands out from the background under white text, the accent is that color lightened or darkened until it reads.
 */
export function pickColors(bg: Rgb, dark: boolean, focus: Rgb, highlights: Rgb[], link: Rgb) {
  const button = [focus, ...highlights].find(color => chroma(color) >= 40 && contrast(color, bg) >= 2.2 && contrast(color, WHITE) >= 4.2)
    ?? (dark ? [0x6d, 0x5b, 0xd0] : [0x5b, 0x48, 0xc8]) as Rgb;
  let accent = button;
  for (let step = 0; step < 10 && contrast(accent, bg) < 4.2; step++) accent = mix(accent, dark ? WHITE : BLACK, 0.12);
  const selection = [...highlights, focus, link].find(color => Math.hypot(...color.map((part, i) => part - bg[i])) >= 60);
  return { button: hex(button), accent: hex(accent), selection: selection ? `rgb(${selection.join(' ')} / ${dark ? 0.5 : 0.35})` : undefined };
}

function deriveColors(): void {
  const root = document.documentElement;
  const names = ['--pomp-button-bg', '--pomp-accent', '--pomp-selection-bg'];
  for (const name of names) root.style.removeProperty(name);
  if (root.hasAttribute('data-high-contrast')) return; // These themes choose their own contrast.
  const reader = colorReader();
  const bg = reader.read('var(--pomp-bg)');
  const { button, accent, selection } = pickColors(bg, root.dataset.theme !== 'light', reader.read('var(--pomp-focus-border)', hex(bg)),
    ['var(--vscode-button-background, transparent)', 'var(--vscode-list-activeSelectionBackground, transparent)'].map(value => reader.read(value, hex(bg))),
    reader.read('var(--pomp-link)', hex(bg)));
  reader.dispose();
  [button, accent, selection].forEach((value, i) => { if (value) root.style.setProperty(names[i], value); });
}

const WINDOW_COLORS = {
  background: 'var(--vscode-editorWidget-background, var(--pomp-panel-bg))',
  foreground: 'var(--vscode-editorWidget-foreground, var(--pomp-fg))',
  border: 'var(--vscode-widget-border, var(--vscode-editorWidget-border, var(--pomp-border)))',
  inputBackground: 'var(--pomp-input-bg)', inputForeground: 'var(--pomp-input-fg)', inputBorder: 'var(--pomp-input-border)',
  focus: 'var(--pomp-focus-border)',
  button: 'var(--pomp-button-secondary-bg)', buttonForeground: 'var(--pomp-button-secondary-fg)',
  buttonHover: 'var(--vscode-button-secondaryHoverBackground, var(--pomp-button-secondary-bg))',
  buttonBorder: 'var(--pomp-input-border)',
  listHover: 'var(--vscode-list-hoverBackground, var(--pomp-input-bg))',
  listHoverForeground: 'var(--vscode-list-hoverForeground, var(--pomp-input-fg))',
  editorBackground: 'var(--vscode-editor-background, var(--pomp-bg))', editorForeground: 'var(--vscode-editor-foreground, var(--pomp-fg))',
};

/** The theme for the extension's native question window: opaque `#rrggbb` by role, since that window cannot read CSS or blend. */
export function windowColors(): Record<string, string> {
  const reader = colorReader();
  const colors: Record<string, string> = {};
  // The background comes first: what is translucent shows it.
  for (const [role, value] of Object.entries(WINDOW_COLORS)) colors[role] = hex(reader.read(value, colors.background));
  reader.dispose();
  return colors;
}

/** Installed once at boot, before the first render. VS Code updates its classes independently of host messages. */
export function installWebviewTheme(): void {
  let theme: string | undefined;
  const sync = (): void => {
    const kind = THEME_KINDS.find(value => document.body.classList.contains(`vscode-${value}`));
    if (kind) applyTheme({ kind });
    // VS Code writes its tokens into the same style attribute as the derived colors: recompute only when a token changed.
    const next = [kind, ...[...document.documentElement.style].filter(name => name.startsWith('--vscode-'))
      .map(name => document.documentElement.style.getPropertyValue(name))].join();
    if (next === theme) return;
    theme = next;
    deriveColors();
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
}
