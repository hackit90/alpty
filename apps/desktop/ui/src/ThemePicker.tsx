import { language, setLanguage, t } from './i18n'
import { Languages, Check, ChevronDown, Monitor, Palette } from 'lucide-react'
import { choices, themeName, themes, resolveTheme, type ThemeChoice } from './themes'
import './ThemePicker.css'

type Props = { value: ThemeChoice; change: (theme: ThemeChoice) => void }

export function ThemeSwitch({ value, change }: Props) {
  return (
    <label className="theme-switch" title={t('Change color scheme', 'Farbschema wechseln')}>
      <Palette size={16} />
      <span>{themeName(value)}</span>
      <ChevronDown size={13} />
      <select
        aria-label={t('Change color scheme', 'Farbschema wechseln')}
        value={value}
        onChange={(e) => change(e.target.value as ThemeChoice)}
      >
        {choices.map((id) => (
          <option key={id} value={id}>
            {themeName(id)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function ThemePicker({ value, change, systemLight }: Props & { systemLight: boolean }) {
  return (
    <fieldset className="themes">
      <legend>{t('Color scheme', 'Farbschema')}</legend>
      <div className="scheme-list">
        {choices.map((id) => {
          const palette = themes[resolveTheme(id, systemLight)]
          return (
            <label className="scheme" key={id}>
              <input
                type="radio"
                name="theme"
                value={id}
                checked={value === id}
                onChange={() => change(id)}
              />
              <span className="scheme-sample" aria-hidden="true" style={palette.style}>
                <span>
                  <b>~</b> <i>$</i> ssh <em>lab</em>
                  <u />
                </span>
                <span className="ansi-strip">
                  {['danger', 'yellow', 'good', 'cyan', 'blue', 'purple'].map((c) => (
                    <i key={c} style={{ background: 'var(--' + c + ')' }} />
                  ))}
                </span>
              </span>
              <span className="scheme-name">
                {id === 'auto' && <Monitor size={14} />}
                {themeName(id)}
                {id === value && <Check size={15} />}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

export function LanguagePicker({ compact = false }: { compact?: boolean }) {
  const label = t('Language', 'Sprache')
  return (
    <label className={compact ? 'theme-switch language-switch' : 'language-row'} title={label}>
      {compact ? (
        <>
          <Languages size={16} />
          <span>{language().toUpperCase()}</span>
        </>
      ) : (
        label
      )}
      <select
        data-language=""
        aria-label={label}
        value={language()}
        onChange={(event) => setLanguage(event.target.value === 'de' ? 'de' : 'en')}
      >
        <option value="en">English</option>
        <option value="de">Deutsch</option>
      </select>
    </label>
  )
}
