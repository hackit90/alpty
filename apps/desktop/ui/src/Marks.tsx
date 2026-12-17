import { t } from './i18n'
const marks = ['original', 'ascent', 'glacier', 'signal', 'dusk', 'traverse']
export function logoSrc(value?: string) {
  return value && marks.includes(value) && value !== 'original' ? '/marks/' + value + '.svg' : '/mark.svg'
}
export function MarkPicker({ value, change }: { value?: string; change: (value: string) => void }) {
  return (
    <fieldset className="marks">
      <legend>{t('Header logo', 'Logo in der Kopfleiste')}</legend>
      <div>
        {marks.map((id) => (
          <label key={id}>
            <input
              type="radio"
              name="mark"
              value={id}
              checked={logoSrc(id) === logoSrc(value)}
              onChange={() => change(id)}
            />
            <img src={logoSrc(id)} alt="" width="44" height="44" />
            {id === 'original' ? t('Original', 'Original') : id[0].toUpperCase() + id.slice(1)}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
