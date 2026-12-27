import * as vscode from 'vscode';
import { t } from '../language';

const green = '#28b450', red = '#be3737';
const themes = { light: { border: '#00000060', text: '#1f1f1f' }, dark: { border: '#ffffff60', text: '#cccccc' } };

function svg(size: number, content: string) {
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${content}</svg>`;
  return vscode.Uri.parse('data:image/svg+xml;base64,' + Buffer.from(image).toString('base64'));
}

/** A sign drawn as strokes in the middle of a square: a text glyph sits above the middle. */
function strokes(box: number, sign: number, plus: boolean) {
  const middle = box / 2, from = middle - sign / 2, to = middle + sign / 2;
  return `<path d="M${from} ${middle}H${to}${plus ? `M${middle} ${from}V${to}` : ''}" stroke="${plus ? green : red}" stroke-width="${Math.max(1.5, Math.round(sign / 5))}"/>`;
}

/** The height of an editor line in CSS pixels, as VS Code derives it. */
function lineHeight() {
  const editor = vscode.workspace.getConfiguration('editor');
  const size = editor.get<number>('fontSize', 14), height = editor.get<number>('lineHeight', 0);
  return Math.max(8, Math.round(height === 0 ? size * 1.35 : height < 8 ? height * size : height));
}

/** How Live draws: the band and scroll bar mark of each kind of change, the button on its first line and the "+" of its next lines. */
export function createLook(left: boolean) {
  const height = lineHeight(), sign = Math.max(5, Math.round(height * 0.5));
  const create = (options: vscode.DecorationRenderOptions) =>
    vscode.window.createTextEditorDecorationType({ rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed, ...options });
  const color = (id: string) => new vscode.ThemeColor('pomp.live' + id);
  const band = (id: string) => create({ isWholeLine: true, backgroundColor: color(id) });
  const ruler = (id: string) => create({ overviewRulerColor: color(id), overviewRulerLane: vscode.OverviewRulerLane.Left });
  // Attachments have no property for these; VS Code writes the value into its style sheet as it is.
  const css = (more: string) => `none; vertical-align: top; box-sizing: border-box; cursor: pointer; ${more}`;
  const framed = { border: '1px solid', borderColor: new vscode.ThemeColor('pomp.captionBorder'),
    backgroundColor: new vscode.ThemeColor('editorWidget.background'), height: `${height}px`, margin: '0 0 0 12px' };
  const gutter = (content: (theme: typeof themes.dark) => string, frame = true) => {
    const icon = (theme: typeof themes.dark) => ({ gutterIconPath: svg(height, (frame
      ? `<rect x=".5" y=".5" width="${height - 1}" height="${height - 1}" rx="2" fill="none" stroke="${theme.border}"/>` : '') + content(theme)) });
    return create({ light: icon(themes.light), dark: icon(themes.dark), gutterIconSize: 'contain' });
  };
  const button = (plus: boolean) => left ? gutter(() => strokes(height, sign, plus)) : create({ after: { ...framed,
    contentIconPath: svg(height - 2, strokes(height - 2, sign, plus)), width: `${height}px`, textDecoration: css('border-radius: 2px; line-height: 0; opacity: .95') } });
  const labelSize = Math.min(12, Math.round(height * 0.7));
  const conflictText = t('POMP conflict', 'POMP 충돌');
  // Hangul, kana and Han letters are about twice as wide as the others.
  const conflictWidth = Math.ceil(labelSize * [...conflictText].reduce((sum, letter) => sum + (letter > '\u2e7f' ? 1.2 : 0.56), 0)) + 10;
  const added = button(true), deleted = button(false);
  const conflict = left
    ? gutter(({ text }) => `<path d="M${height / 2} ${height * 0.22}V${height * 0.6}M${height / 2} ${height * 0.68}V${height * 0.8}" stroke="${text}" stroke-width="2"/>`)
    : create({ after: { ...framed, contentText: conflictText, color: new vscode.ThemeColor('editor.foreground'), width: `${conflictWidth}px`,
      textDecoration: css(`border-radius: 2px; font: ${labelSize}px/${height - 2}px 'Segoe UI', 'Malgun Gothic', sans-serif; text-align: center; white-space: nowrap; overflow: hidden; opacity: .95`) } });
  const next = left ? gutter(() => strokes(height, sign, true), false) : create({ after: {
    contentIconPath: svg(sign, strokes(sign, sign, true)), width: `${sign}px`, height: `${height}px`, margin: '0 0 0 4px',
    textDecoration: `none; vertical-align: top; box-sizing: border-box; padding-top: ${Math.floor((height - sign) / 2)}px; line-height: 0` } });
  const bands = { added: band('AddedBackground'), modified: band('ModifiedBackground') };
  const rulers = { added: ruler('AddedForeground'), modified: ruler('ModifiedForeground'), deleted: ruler('DeletedRuler') };
  const types = [...Object.values(bands), ...Object.values(rulers), added, deleted, conflict, next];
  return {
    left, lineHeight: height, conflictWidth,
    button: { margin: 12, width: height }, symbol: { margin: 4, width: sign },
    band: bands, ruler: rulers, added, deleted, conflict, next, types,
    /** What it draws after the end of a line. */
    afterLine: left ? [] : [added, deleted, conflict, next],
    dispose() { for (const type of types) type.dispose(); },
  };
}
