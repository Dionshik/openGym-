import { useId } from 'react'
import { nameIn, said } from '../lib/a11y-name.js'
import { t } from '../lib/i18n.js'
import { exerciseNameText } from '../lib/format.ts'
import { exOr } from '../lib/exercises.ts'
import { exLine } from '../lib/history.ts'
import { exUnitOf, viewTarget } from '../lib/ex-unit.js'
import { speedUnitOf } from '../lib/speed.js'
import { tmAtFor } from '../lib/progression.ts'
import { isFavRoutine, toggleFavRoutine } from '../lib/routine-favs.js'
import { glyphOf, DEFAULT_GLYPH } from '../lib/glyphs.js'
import { tappable } from '../lib/use-sheet-keyboard.js'
import Icon from './Icon.jsx'
import MiniBodyMap from './MiniBodyMap.jsx'

export default function RoutineCard({ S, routine: r, subtitle, update, open, onToggle, onStart, onEdit }) {
  const details = useId()
  const favourite = isFavRoutine(r)
  const glyph = glyphOf(r.emoji)
  const empty = !r.ex.length
  return <div className="routine-card">
    <div className={empty ? 'routine-summary' : 'routine-summary has-details'}>
      <div className="item plan-routine" {...tappable(onEdit)} aria-label={nameIn(r.name, t('Edit'))}>
        <span className="routine-map" aria-hidden="true">
          <MiniBodyMap routines={[r]} body={S.body} />
          <Icon name={glyph} />
        </span>
        <div className="grow">
          <div className="tt">{glyph !== DEFAULT_GLYPH && <Icon name={glyph} />}{r.name}</div>
          <div className="ss">{subtitle}</div>
        </div>
      </div>
      {empty ? <button type="button" className="routine-launch" aria-label={nameIn(r.name, t('Add exercise'))} onClick={onEdit}><Icon name="plus" /></button> :
        <>
          {!S.active && <button type="button" className="routine-launch" aria-label={t('Start {0}', said(r.name))} onClick={onStart}><Icon name="play" /></button>}
          <button type="button" className="routine-more" aria-label={nameIn(r.name, t('Details'))} aria-expanded={open}
            aria-controls={open ? details : undefined} onClick={onToggle}>
            {t('Details')}<Icon name={open ? 'chevronUp' : 'chevronDown'} />
          </button>
        </>}
    </div>
    {open && !empty && <div id={details} className="routine-details">
      <ol>
        {r.ex.map((cfg, i) => <li key={i}>
          <div>{exerciseNameText(exOr(cfg.id))}</div>
          <span>{exLine(viewTarget(S, cfg.id, cfg), exUnitOf(S, cfg.id), speedUnitOf(S), tmAtFor(S, cfg, r))}</span>
        </li>)}
      </ol>
      <div className="routine-actions">
        <button type="button" onClick={() => update(s => { toggleFavRoutine(s, r.id) })}>
          <Icon name={favourite ? 'starFill' : 'star'} className={favourite ? 'fav-star' : ''} />
          {favourite ? t('Remove from favourites') : t('Add to favourites')}
        </button>
        <button type="button" onClick={onEdit}><Icon name="pencil" />{t('Edit')}</button>
      </div>
    </div>}
  </div>
}
