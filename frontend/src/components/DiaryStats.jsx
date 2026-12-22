import { useMemo, useState } from 'react'
import { t } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { dayBefore, nutritionOf } from '../lib/nutrition.js'
import { fmtDate } from '../lib/format.ts'
import { diaryReport, waterOn } from '../lib/nutrition-tools.js'
import { logDrink, removeDrink, setWaterGoal } from '../nutrition-actions.js'
import { FoodSheet, fmt1 } from '../nutrition-sheets.jsx'
import LineChart from './LineChart.jsx'
import { Button, NumberField, Segmented } from './ui.jsx'
import Icon from './Icon.jsx'

function WaterEditor({ d, close }) {
  const nut = nutritionOf(useStore(s => s.S))
  const [goal, setGoal] = useState(nut.waterGoal?.ml || null)
  const [amount, setAmount] = useState(null)
  const entries = nut.drinks.filter(r => !r.x && r.d === d)
  const save = () => {
    if ((goal || 0) !== (nut.waterGoal?.ml || 0)) setWaterGoal(goal || 0)
    if (amount) logDrink(d, amount)
    close()
  }
  return <FoodSheet>
    <h3>{t('Water')} · {fmtDate(d)}</h3>
    <div className="nt-fields two nt-recipe-fields">
      <label className="nt-field"><span>{t('Daily target')}, {t('ml')}</span>
        <NumberField className="input" decimal={false} value={goal} onChange={setGoal} nullable placeholder="0" /></label>
      <label className="nt-field"><span>{t('Add')}, {t('ml')}</span>
        <NumberField className="input" decimal={false} value={amount} onChange={setAmount} nullable placeholder="0" /></label>
    </div>
    <Button className="nt-submit" variant="primary" disabled={amount > 5000 || goal > 20000} onClick={save}>{t('Save')}</Button>
    {entries.map(row => <div className="nt-drink" key={row.id}><Icon name="water" />{fmt1(row.ml)} {t('ml')}
      <button className="iconbtn" aria-label={t('Delete {0}', row.ml + ' ' + t('ml'))} onClick={() => removeDrink(row.id)}><Icon name="minus" /></button>
    </div>)}
  </FoodSheet>
}

export function WaterBar({ nut, d, folded }) {
  const ml = waterOn(nut, d)
  const goal = nut.waterGoal?.ml
  const edit = () => useUI.getState().openSheet(close => <WaterEditor d={d} close={close} />)
  if (folded && !ml) return null
  return <div className="nt-water">
    <button className="nt-water-count" onClick={edit} disabled={folded}>
      <Icon name="water" /><span><b>{t('Water')}</b>
        <span>{fmt1(ml)}{goal > 0 && ' / ' + fmt1(goal)} {t('ml')}</span>
      </span>
      {!folded && <Icon name="pencil" />}
    </button>
    {!folded && [250, 500].map(size =>
      <button key={size} onClick={() => logDrink(d, size)} aria-label={'+' + size + ' ' + t('ml')}>+{size}</button>)}
    {goal > 0 && <div className="nt-bar"><i style={{ width: Math.min(100, 100 * ml / goal) + '%' }} /></div>}
  </div>
}

export function DiaryStats({ S, end, target, onDay }) {
  const [range, setRange] = useState(7)
  const [metric, setMetric] = useState('k')
  const nut = nutritionOf(S)
  const data = useMemo(() => diaryReport(S, nutritionOf(S), end, range, target.kcal), [S, end, range, target.kcal])
  const labels = { k: t('Calories'), p: t('Protein'), f: t('Fat'), c: t('Carbs'), ml: t('Water'), w: t('Body weight') }
  const units = { k: t('kcal'), ml: t('ml'), w: S.unit }
  const unit = units[metric] || t('g')
  const rows = metric === 'w' ? data.weights : metric === 'ml' ? data.water : data.days
  const points = rows.map(r => ({ d: r.d, t: Date.parse(r.d + 'T12:00:00'), y: r[metric] }))
  const avg = points.length ? points.reduce((sum, p) => sum + p.y, 0) / points.length : null
  const goals = { ...target, k: target.kcal, ml: nut.waterGoal?.ml, w: S.targetW }
  const pretty = k => k == null ? '–' : fmt1(k) + ' ' + t('kcal')
  return <>
    <Segmented className="nt-range" options={[7, 30, 365].map(value => ({ value, label: t('{0} days', value) }))} value={range} onChange={setRange} />
    <div className="card nt-analysis">
      <div className="nt-filter">{Object.entries(labels).map(([key, title]) =>
        <button key={key} className={'chip' + (metric === key ? ' on' : '')} aria-pressed={metric === key} onClick={() => setMetric(key)}>{title}</button>)}</div>
      <div className="small muted">{fmtDate(dayBefore(end, range - 1), true)} – {fmtDate(end, true)}</div>
      {avg == null ? <p className="nt-empty">{t('No data yet')}</p> : <>
        <div className="nt-average"><strong>{fmt1(avg)} {unit}</strong> {t('Average')}</div>
        <div className="small muted">{t('Days logged')} · {points.length} / {range}</div>
        <div className="chart"><LineChart points={points} h={145} unit={unit} goal={goals[metric] || undefined} ariaLabel={labels[metric]} /></div>
        {!!goals[metric] && <div className="nt-between"><span>{t('Daily target')}</span><b>{fmt1(goals[metric])} {unit}</b></div>}
      </>}
    </div>
    {data.days.length > 0 && <div className="card nt-analysis">
      <h2>{t('Average')}</h2>
      {['k','p','f','c'].map(key => <div className="nt-between" key={key}>
        <span>{labels[key]}</span><b>{fmt1(data.averages[key])} {units[key] || t('g')}</b>
        <span>{goals[key] ? (key === 'k' ? data.percent : Math.round(100 * data.averages[key] / goals[key])) + '%' : '–'}</span>
      </div>)}
      <p className="small muted">{t('Averages use logged days. Percentages use the selected day’s targets.')}</p>
      <div className="nt-between"><span>{t('Training days')}</span><b>{pretty(data.training)}</b></div>
      <div className="nt-between"><span>{t('Rest days')}</span><b>{pretty(data.rest)}</b></div>
    </div>}
    {points.length > 0 && <div className="card nt-analysis">
      <h2>{t('History')}</h2>
      {points.slice(-14).reverse().map(point => <button key={point.d} className="nt-between" onClick={() => onDay(point.d)}>
        <span>{fmtDate(point.d, true, true)}</span><b>{fmt1(point.y)} {unit}</b><Icon name="chevronRight" />
      </button>)}
    </div>}
  </>
}
