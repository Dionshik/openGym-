import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { todayISO, fmtDate } from '../lib/format.ts'
import { MEALS, nutritionOf, dayTotals, byMeal, dayBefore } from '../lib/nutrition.js'
import { targetsFor } from '../lib/nutrition-targets.js'
import { deleteEntry, logMany } from '../nutrition-actions.js'
import { Recipes, copyMealSheet, addFoodSheet, quickAddSheet, entrySheet, targetsSheet, myFoodsSheet, mealName, mealNow, fmt1 } from '../nutrition-sheets.jsx'
import { foodAiChips, suggestSheet, foodAiAvailable } from '../nutrition-ai.jsx'
import { tappable } from '../lib/use-sheet-keyboard.js'
import { DEMO } from '../lib/demo.js'
import { photosAvailable } from '../lib/photos.js'
import { MealPhotoStrip, mealPhotoSheet } from '../components/MealPhotos.jsx'
import MacroBars from '../components/MacroBars.jsx'
import SwipeRow from '../components/SwipeRow.jsx'
import Icon from '../components/Icon.jsx'
import { WaterBar, DiaryStats } from '../components/DiaryStats.jsx'
import { datePickerSheet } from '../components/DateField.jsx'
import { Button, Segmented } from '../components/ui.jsx'
import '../nutrition.css'

const mealIcons = ['sunrise', 'sun', 'moon', 'apple']
const dayAfter = iso => dayBefore(iso, -1)

// One day of the food diary: what it adds up to against the target, then the four meals.
// Reached from the Home card; switched off as a whole in Settings (S.nutritionOn).
export default function Nutrition() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const config = useStore(s => s.config)
  const user = useStore(s => s.user)
  const coachLocal = useStore(s => s.coachLocal)
  const today = todayISO()
  const [d, setD] = useState(today)
  const [tab, setTab] = useState('diary')
  const nut = nutritionOf(S)
  const totals = dayTotals(nut, d)
  const target = targetsFor(S, d, today)
  const meals = byMeal(nut, d)
  const folded = !!nut.rolledTo && d < nut.rolledTo
  const ai = foodAiAvailable({ config, user, coachLocal })
  // Pictures kept beside the meals — only where the instance stores photos (api/photos.js).
  const photos = photosAvailable({ config, user, demo: DEMO })
  const pullPhotos = useStore(s => s.pullPhotos)
  useEffect(() => { if (photos) pullPhotos() }, [photos])
  const yesterday = dayBefore(d, 1)
  const canCopy = !totals.n && !folded && byMeal(nut, yesterday).some(rows => rows.length)

  const add = m => addFoodSheet({ d, m, extra: ai ? foodAiChips : null })
  const copyYesterday = () => {
    logMany(byMeal(nut, yesterday).flatMap((rows, meal) => rows.map(copy => ({ copy, meal }))), { d })
    useUI.getState().toast(t('Copied from the day before'))
  }

  return <div className="narrow nt-diary">
    <div className="hdr">
      <button className="iconbtn" data-back="/home" onClick={() => nav('/home')} aria-label={t('Home')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1 }}><h1 style={{ fontSize: 28 }}>{t('Nutrition')}</h1></div>
      <button className="iconbtn" onClick={targetsSheet} aria-label={t('Daily target')}><Icon name="target" /></button>
    </div>

    <Segmented className="nt-tabs" value={tab} onChange={setTab} options={[
      { value: 'diary', label: t('Diary') }, { value: 'recipes', label: t('Recipes') }, { value: 'stats', label: t('Analytics') }
    ]} />

    <div className="nt-date">
      <button className="iconbtn" onClick={() => setD(dayBefore(d, 1))} aria-label={t('Previous day')}><Icon name="chevronLeft" /></button>
      <button className="d" onClick={() => datePickerSheet({ value: d, max: today, label: t('Date'), onPick: setD })}>
        <Icon name="calendar" />{d === today ? t('Today') : d === dayBefore(today, 1) ? t('Yesterday') : fmtDate(d, true, true)}</button>
      <button className="iconbtn" onClick={() => setD(dayAfter(d))} disabled={d >= today} aria-label={t('Next day')}><Icon name="chevronRight" /></button>
    </div>

    {tab === 'recipes' ? <Recipes nut={nut} d={d} folded={folded} />
      : tab === 'stats' ? <DiaryStats S={S} end={d} target={target} onDay={day => { setD(day); setTab('diary') }} />
      : <>
    <div className="card nt-summary">
      <MacroBars totals={totals} target={target.kcal ? target : null} />
      {d === today && !!target.kcal && <Button className="nt-suggest" icon="sparkles" onClick={() => suggestSheet({ d })}>{t('What should I eat?')}</Button>}
      {!target.kcal && <div style={{ marginTop: 12 }}>
        <div className="muted small" style={{ marginBottom: 8 }}>{t('No daily target yet — the diary works without one, but a target tells you what is left.')}</div>
        <Button size="sm" variant="tinted" icon="target" onClick={targetsSheet}>{t('Set a target')}</Button>
      </div>}
    </div>

    <WaterBar nut={nut} d={d} folded={folded} />
    {!folded && <div className="nt-log-actions">
      <Button variant="primary" icon="plus" onClick={() => add(mealNow())}>{t('Add food')}</Button>
      <Button variant="tinted" icon="bolt" onClick={() => quickAddSheet({ d, m: mealNow() })}>{t('Quick add')}</Button>
    </div>}

    {folded ? <div className="card muted small" style={{ lineHeight: 1.45 }}>
      {totals.n
        ? t('Days older than three months are kept as daily totals only: {0} entries were logged that day.', totals.n)
        : t('Nothing was logged that day.')}
      {photos && <div style={{ marginTop: 10 }}><MealPhotoStrip d={d} /></div>}
    </div> : <>
      {MEALS.map((key, m) => {
        const rows = meals[m]
        const kcal = rows.reduce((a, e) => a + e.k, 0)
        return <section className="nt-meal" key={key}>
          <div className="nt-meal-h">
            <Icon name={mealIcons[m]} className={'nt-meal-icon ' + key} />
            <h2>{mealName(m)}</h2>
            {!!rows.length && <span className="nt-subtotal">{fmt1(kcal)} {t('kcal')}</span>}
            {!!rows.length && <button className="iconbtn" onClick={() => copyMealSheet(rows, m)} aria-label={t('Copy meal') + ' · ' + mealName(m)}><Icon name="copy" /></button>}
            {photos && <button className="iconbtn" onClick={() => mealPhotoSheet({ d, m, title: mealName(m) })} aria-label={t('Photo of the meal') + ': ' + mealName(m).toLowerCase()}><Icon name="camera" /></button>}
            <button className="iconbtn nt-plus" onClick={() => add(m)} aria-label={t('Add to {0}', mealName(m).toLowerCase())}><Icon name="plus" /></button>
          </div>
          {photos && <MealPhotoStrip d={d} m={m} title={mealName(m)} />}
          {rows.map(e => <SwipeRow key={e.id} className="nt-row" deleteLabel={t('Delete')} deleteName={t('Delete {0}', e.n || t('Quick add'))} onDelete={() => deleteEntry(e.id)}>
            <button type="button" className="nt-entry" onClick={() => entrySheet(e)}>
              <span className="grow">
                <span className="tt">{e.n || t('Quick add')}</span>
                <span className="ss">
                  {e.g > 0 && <span>{fmt1(e.g)} {t('g')}</span>}
                  <span>{t('P')} {fmt1(e.p)}</span>
                  <span>{t('Fat').charAt(0)} {fmt1(e.f)}</span>
                  <span>{t('C')} {fmt1(e.c)}</span>
                </span>
              </span>
              <span className="kc">{fmt1(e.k)} <span>{t('kcal')}</span></span>
              <Icon name="chevronRight" className="chev" />
            </button>
          </SwipeRow>)}
        </section>
      })}

      <div style={{ height: 18 }} />
      {canCopy && <><Button icon="history" onClick={copyYesterday}>{t('Copy the day before')}</Button><div style={{ height: 8 }} /></>}
      <Button variant="ghost" icon="star" onClick={myFoodsSheet}>{t('My products')}</Button>
    </>}

    <div className="dim small" style={{ marginTop: 18, lineHeight: 1.45, textAlign: 'center' }} {...tappable(() => nav('/body'))}>
      {t('Targets come from your body profile.')} <span style={{ color: 'var(--acc)' }}>{t('Open body profile')}</span>
    </div>
    </>}
  </div>
}
