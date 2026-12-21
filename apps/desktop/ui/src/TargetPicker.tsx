import type { Connection } from './api'
import { Notice } from './common'
import { t } from './i18n'
import { isTerminal, targetOf, type Target } from './targets'
import './TargetPicker.css'

type Props = {
  tabs: Connection[]
  visible: string[]
  selected: Target[]
  onChange: (next: Target[]) => void
  limit?: number
}

export function TargetPicker({ tabs, visible, selected, onChange, limit = Infinity }: Props) {
  const live = tabs.filter(isTerminal).map(targetOf)
  const shown = live.filter((target) => visible.includes(target.tab))
  const stale = selected.filter(
    (item) => !live.some((target) => item.tab === target.tab && item.backend === target.backend),
  )
  const count = selected.length - stale.length
  return (
    <section className="target-picker" aria-label={t('Destinations', 'Ziele')}>
      <div className="target-actions">
        <strong aria-live="polite">{t(count + ' selected', count + ' ausgewählt')}</strong>
        <button
          type="button"
          className="textbutton"
          disabled={!shown.length || shown.length > limit}
          onClick={() => onChange(shown)}
        >
          {t('Visible', 'Sichtbare')}
        </button>
        <button
          type="button"
          className="textbutton"
          disabled={!live.length || live.length > limit}
          onClick={() => onChange(live)}
        >
          {t('All', 'Alle')}
        </button>
        <button type="button" className="textbutton" disabled={!selected.length} onClick={() => onChange([])}>
          {t('None', 'Keine')}
        </button>
      </div>
      {live.length > limit && (
        <small>{t('Choose up to ' + limit + ' terminals.', 'Wähle bis zu ' + limit + ' Terminals.')}</small>
      )}
      {!!stale.length && (
        <Notice>
          {t('Connection changed. Select again.', 'Verbindung geändert. Bitte neu auswählen.')}
          {stale.map((item) => (
            <div key={item.tab}>
              <bdi>{item.label}</bdi>
            </div>
          ))}
          <button
            type="button"
            className="textbutton"
            onClick={() => onChange(selected.filter((item) => !stale.includes(item)))}
          >
            {t('Remove changed destinations', 'Geänderte Ziele entfernen')}
          </button>
        </Notice>
      )}
      {!live.length && <p>{t('No connected terminals.', 'Keine verbundenen Terminals.')}</p>}
      <div className="picklist">
        {live.map((target) => {
          const checked = selected.some((item) => item.tab === target.tab && item.backend === target.backend)
          return (
            <label className="check" key={target.tab}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && count >= limit}
                onChange={(e) => {
                  const others = selected.filter((item) => item.tab !== target.tab)
                  onChange(e.target.checked ? [...others, target] : others)
                }}
              />
              <bdi>{target.label}</bdi>
              {!visible.includes(target.tab) && <small>{t('Background', 'Hintergrund')}</small>}
            </label>
          )
        })}
      </div>
    </section>
  )
}
