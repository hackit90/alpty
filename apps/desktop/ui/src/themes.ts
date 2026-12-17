import { selectionText, storedColors, type Colors } from './terminalColors'
import { t } from './i18n'
import type { CSSProperties } from 'react'
import type { ITheme } from '@xterm/xterm'

// UI and terminal share a palette. Explicit ANSI pairs keep dim and bright
// variants legible even on paper backgrounds and when apps use inverse video.
type Row = [string, string, string, string, string, string, string, string]
function palette(
  name: string,
  light: boolean,
  [bg, side, top, panel, hover, input, edge, line]: Row,
  [text, body, muted, quiet, brand, strong, onBrand, active]: Row,
  [background, foreground, selectionBackground]: [string, string, string],
  [black, red, green, yellow, blue, magenta, cyan, white]: Row,
  [
    brightBlack,
    brightRed,
    brightGreen,
    brightYellow,
    brightBlue,
    brightMagenta,
    brightCyan,
    brightWhite,
  ]: Row,
) {
  const terminal: ITheme = {
    background,
    foreground,
    selectionBackground,
    cursor: brand,
    cursorAccent: background,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack,
    brightRed,
    brightGreen,
    brightYellow,
    brightBlue,
    brightMagenta,
    brightCyan,
    brightWhite,
  }
  const colors = {
    bg,
    side,
    top,
    panel,
    hover,
    input,
    edge,
    line,
    text,
    body,
    muted,
    quiet,
    brand,
    strong,
    active,
    'on-brand': onBrand,
    'term-bg': background,
    'term-fg': foreground,
    danger: red,
    good: green,
    blue,
    purple: magenta,
    rose: brightRed,
    orange: brightYellow,
    yellow,
    cyan,
    selection: selectionBackground,
  }
  const style = Object.fromEntries(Object.entries(colors).map(([k, v]) => ['--' + k, v])) as CSSProperties
  return { name, light, terminal, style }
}

export const themes = {
  neon: palette(
    'Neon',
    false,
    ['#0e1012', '#141619', '#111315', '#191c1f', '#23272b', '#111416', '#33383c', '#282c30'],
    ['#f2f5f3', '#cdd3d4', '#a1aaae', '#949fa4', '#bcfa57', '#d0ff87', '#182407', '#25321c'],
    ['#0b0d0f', '#e5eae6', '#374932'],
    ['#4c535b', '#ff808b', '#aff562', '#ffd46e', '#84b8ff', '#cf9dff', '#5de4db', '#dce0e2'],
    ['#8e999f', '#ff9dac', '#ccff86', '#ffba79', '#a8d1ff', '#e8bcff', '#94f8e8', '#f8fff9'],
  ),
  dark: palette(
    'Graphit',
    false,
    ['#16181c', '#1c1f24', '#191c21', '#21252b', '#2c3138', '#14171b', '#393e47', '#31363f'],
    ['#f2f4fa', '#d0d6df', '#acb4c1', '#9da8b9', '#8edacb', '#b3ebe0', '#102c2a', '#223d3b'],
    ['#121418', '#e3e6ed', '#364b55'],
    ['#505660', '#fc8a92', '#99d7ae', '#ecc983', '#94baff', '#c1aaff', '#85d9df', '#d5dbe5'],
    ['#929bad', '#ffabba', '#b7eac2', '#ffb888', '#b7d4ff', '#dfc4ff', '#a5edf4', '#ffffff'],
  ),
  polar: palette(
    'Polar',
    false,
    ['#091622', '#0e202f', '#0c1c2a', '#112737', '#193649', '#0a1926', '#28475b', '#203b4f'],
    ['#e9f7fd', '#bdd7e5', '#9ebccc', '#90abbe', '#55e1ff', '#90ecff', '#05232c', '#103b4b'],
    ['#06111d', '#d8efff', '#1a4961'],
    ['#3e566a', '#ff879b', '#70e2b8', '#f6d77e', '#78baff', '#d0a3ff', '#5cdeee', '#daeaf1'],
    ['#85a3be', '#ffadbd', '#9ef9cc', '#ffc58f', '#a4d7ff', '#e8bdff', '#a3fbff', '#f2fbff'],
  ),
  violet: palette(
    'Violett',
    false,
    ['#151220', '#1c182c', '#191526', '#231d34', '#322941', '#161123', '#45375d', '#352c47'],
    ['#faf5ff', '#ddd4ed', '#b8abcc', '#aa9bc4', '#c9a1ff', '#dbbeff', '#27123d', '#392753'],
    ['#110d1c', '#ede5fc', '#4a366b'],
    ['#564764', '#ff889f', '#85e3bb', '#f2d778', '#93bcff', '#dc9dff', '#70dfec', '#e7ddf9'],
    ['#a397b6', '#ffa3bc', '#9ef7da', '#ffba89', '#b4d5ff', '#f0c5ff', '#a3f0ff', '#fcf9ff'],
  ),
  amber: palette(
    'Amber',
    false,
    ['#171411', '#201c17', '#1c1814', '#28221c', '#352d24', '#191510', '#494035', '#393126'],
    ['#fff5e8', '#e5d6c3', '#bfaf9c', '#ad9f8e', '#ffbc57', '#ffd083', '#2c1c06', '#40301c'],
    ['#100e0b', '#ffe2ae', '#5c4325'],
    ['#625748', '#ff8c7f', '#c2dd85', '#ffc158', '#91c6ed', '#dfa8dd', '#86d8c7', '#eee2cd'],
    ['#ac9984', '#ffa690', '#d3f89d', '#ffac63', '#b8ddfc', '#ffcbef', '#b5eadb', '#fff7e8'],
  ),
  fjord: palette(
    'Fjord',
    false,
    ['#101c1e', '#122326', '#122023', '#192c30', '#253a3c', '#0e1c1f', '#395355', '#2d4347'],
    ['#f2fff9', '#cbe5e3', '#a9c4c0', '#9ab8b7', '#54ebd3', '#a3fcea', '#043633', '#13433c'],
    ['#091819', '#cff6eb', '#25544e'],
    ['#4a6866', '#ff9693', '#8eeeac', '#f7d892', '#8ecbff', '#c5adff', '#54ebd3', '#d4efe4'],
    ['#84a6a2', '#ffc2ad', '#befcc6', '#ffe4b3', '#b5dfff', '#ebd5ff', '#acfff0', '#ffffff'],
  ),
  rose: palette(
    'Rose',
    false,
    ['#191318', '#241c22', '#20181e', '#2d212a', '#402e39', '#1a1218', '#503646', '#402d39'],
    ['#fff4f7', '#eddce5', '#cfb5c4', '#bea5b4', '#ff95b1', '#ffc8dc', '#411326', '#502337'],
    ['#140e13', '#fae6ed', '#633451'],
    ['#705664', '#ff9091', '#a8df9a', '#ffd485', '#99cbff', '#daa8ff', '#7edee0', '#eedce5'],
    ['#b19ba5', '#ffb9c8', '#d5ffbe', '#ffe4b8', '#ccdaff', '#fcd1ff', '#b3ecf1', '#fff6fa'],
  ),
  contrast: palette(
    'Kontrast',
    false,
    ['#000000', '#090909', '#050505', '#101010', '#1a1a1a', '#000000', '#a0a0a0', '#757575'],
    ['#ffffff', '#fcfcfc', '#ededed', '#dddddd', '#ffeb38', '#fff8ab', '#000000', '#403a00'],
    ['#000000', '#ffffff', '#364a92'],
    ['#797979', '#ff707a', '#6eff76', '#ffeb38', '#8cbcff', '#fb97ff', '#32f6ff', '#efefef'],
    ['#adadad', '#ffac9e', '#baffb5', '#fff9b0', '#d3e6ff', '#fddaff', '#bcffff', '#ffffff'],
  ),
  frost: palette(
    'Eis',
    true,
    ['#f1f8fb', '#e6f1f5', '#edf6fa', '#ffffff', '#d8eaf0', '#fcfeff', '#b6cfd8', '#c9dfe6'],
    ['#092533', '#21434e', '#395663', '#415e69', '#006277', '#004957', '#ffffff', '#cfebf1'],
    ['#f5fcff', '#0f3140', '#bbdfec'],
    ['#18343e', '#b12948', '#00644a', '#775000', '#154fa3', '#743a97', '#006277', '#5a6e79'],
    ['#405761', '#9c224e', '#005334', '#924100', '#123e8b', '#592e8e', '#004d5a', '#2a4e5e'],
  ),
  light: palette(
    'Hell',
    true,
    ['#fafbfd', '#f0f3f8', '#f5f7fb', '#ffffff', '#e6edf5', '#ffffff', '#ced6e1', '#dfe5ed'],
    ['#182237', '#35445a', '#4f5e72', '#58677b', '#215bc9', '#154aa9', '#ffffff', '#e0eaff'],
    ['#ffffff', '#162236', '#ccdfff'],
    ['#20283b', '#b32940', '#146c42', '#895a00', '#215bc9', '#7845b2', '#006e80', '#667186'],
    ['#576275', '#a31953', '#006548', '#a34709', '#004abe', '#6832a1', '#006071', '#3e4a5b'],
  ),
  paper: palette(
    'Papier',
    true,
    ['#f7f3ea', '#efeade', '#f5f0e5', '#fffcf4', '#e9e3d5', '#fffdf6', '#cec6b6', '#ded7c9'],
    ['#25271f', '#46483c', '#5c6051', '#616351', '#366447', '#244e34', '#fffffa', '#dae8d6'],
    ['#fcf8ef', '#313428', '#d5e3c9'],
    ['#292c24', '#aa3036', '#356633', '#805600', '#2b5593', '#77478a', '#00695d', '#676554'],
    ['#626356', '#952044', '#1c5b30', '#9e410d', '#184988', '#6c347d', '#00574f', '#494e3f'],
  ),
}
export type ThemeName = keyof typeof themes
export type ThemeChoice = ThemeName | 'auto'
export const choices: ThemeChoice[] = [...(Object.keys(themes) as ThemeName[]), 'auto']
export function resolveTheme(choice: ThemeChoice, systemLight: boolean): ThemeName {
  if (choice === 'auto') return systemLight ? 'light' : 'dark'
  return Object.prototype.hasOwnProperty.call(themes, choice) ? choice : 'neon'
}
const englishNames: Record<ThemeName, string> = {
  neon: 'Neon',
  dark: 'Graphite',
  polar: 'Polar',
  violet: 'Violet',
  amber: 'Amber',
  fjord: 'Fjord',
  rose: 'Rose',
  contrast: 'High contrast',
  frost: 'Frost',
  light: 'Light',
  paper: 'Paper',
}
export const themeName = (choice: ThemeChoice) =>
  choice === 'auto' ? 'System' : t(englishNames[choice], themes[choice].name)
export function terminalTheme(choice: ThemeChoice, systemLight: boolean, custom?: Colors): ITheme {
  const palette = storedColors(custom)
  if (!palette) return themes[resolveTheme(choice, systemLight)].terminal
  return {
    ...palette,
    cursorAccent: selectionText(palette.cursor),
    selectionForeground: selectionText(palette.selectionBackground),
  }
}
