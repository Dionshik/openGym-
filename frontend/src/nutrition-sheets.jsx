/* The sheets of the nutrition section: finding a food, saying how much, typing bare numbers,
 * keeping your own products, setting the target. The day view itself is views/Nutrition.jsx.
 * Kept out of sheets.jsx on purpose — that file is the workout's, and already the biggest. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { t, getLang } from './lib/i18n.js'
import { nav } from './lib/nav.js'
import { todayISO } from './lib/format.ts'
import { MEALS, GRAMS_MAX, nutritionOf, scale, per100Of, recentFoods, myFoods, atwater } from './lib/nutrition.js'
import { searchFoods, loadFoods, barcodeOf } from './lib/food-search.js'
import { onlineAvailable, lookupBarcode, searchOnline, onlineErrorText } from './lib/food-online.js'
import { settingsOf, baseTargets, RATE, PROTEIN, GOALS, personOf } from './lib/nutrition-targets.js'
import { toggleFavorite, logMany, logFood, logQuick, changeEntry, deleteEntry, saveMyFood, archiveMyFood, setTargets } from './nutrition-actions.js'
import { useSheetKeyboard, tappable } from './lib/use-sheet-keyboard.js'
import { confirmSheet } from './sheets.jsx'
import Icon from './components/Icon.jsx'
import DateField from './components/DateField.jsx'
import { favoriteFoods, ownPick, recipeValues } from './lib/nutrition-tools.js'
import { labelNumbers } from './lib/product-lookup.js'
import { ProductSource, useFoodSearch, Lookup } from './components/ProductLookup.jsx'
import { FoodScanner, Dictate } from './components/FoodCapture.jsx'
import { Button, NumberField, SearchField, Segmented, Slider, Stepper, Switch, TextField, Row } from './components/ui.jsx'
import './nutrition.css'

const ui = () => useUI.getState()
const toast = m => ui().toast(m)

export const MEAL_NAME = { breakfast: () => t('Breakfast'), lunch: () => t('Lunch'), dinner: () => t('Dinner'), snack: () => t('Snacks') }
export const mealName = m => MEAL_NAME[MEALS[m] || 'snack']()
/** The meal a new row most likely belongs to at this hour. */
export const mealNow = (h = new Date().getHours()) => (h < 11 ? 0 : h < 16 ? 1 : h < 22 ? 2 : 3)
const mealOptions = () => MEALS.map((k, i) => ({ value: i, label: MEAL_NAME[k]() }))

// Keep the active field above the software keyboard, including the numeric inputs.
export function FoodSheet({ children }) {
  const ref = useRef(null)
  const onFocus = useSheetKeyboard(ref, true, { reveal: true })
  // A recent save can otherwise cover the next meal selector on a short screen.
  useEffect(() => {
    const { toastMsg, toastAction, dismissToast } = ui()
    if (!toastAction && [t('Added'), t('Saved'), t('Target saved')].includes(toastMsg)) dismissToast()
  }, [])
  return <div ref={ref} className="nt-form kb-lift" onFocus={onFocus}>{children}</div>
}

function EnergyFields({ values, onChange, whole = false }) {
  const calculated = atwater(values)
  const change = (key, value) => onChange(current => ({ ...current, [key]: value }))
  return <div className="nt-energy-fields">
    <label className="nt-calories">
      <Icon name="flame" />
      <span>{t('Calories')}</span>
      <NumberField value={values.k} onChange={v => change('k', v)} nullable decimal={false}
        aria-label={t('Calories')} placeholder={String(calculated)} />
      <span className="nt-unit">{t('kcal')}</span>
    </label>
    <div className="nt-nutrients">
      {[['p', t('Protein')], ['f', t('Fat')], ['c', t('Carbs')]].map(([key, name]) =>
        <label key={key} className={'nt-nutrient ' + key}>
          <span>{name}, {t('g')}</span>
          <NumberField className="input" value={values[key]} nullable decimal={!whole}
            aria-label={name + ', ' + t('g')} placeholder="0" onChange={v => change(key, v)} />
        </label>)}
    </div>
    <div className="nt-calc-note" aria-live="polite">
      {values.k == null && calculated > 0
        ? <>{t('Auto')} · <strong>{fmt1(calculated)} {t('kcal')}</strong></>
        : t('Leave calories blank to calculate them from macros.')}
    </div>
  </div>
}

/** "165 kcal · P 31 · F 3.6 · C 0" — one line under a food's name. The fat letter is the first
 *  letter of the translated "Fat" (Ж in Russian), not t('F'): upstream's 'F' is the failure mark. */
export const macroLine = v => `${Math.round(v.k)} ${t('kcal')} · ${t('P')} ${fmt1(v.p)} · ${t('Fat').charAt(0)} ${fmt1(v.f)} · ${t('C')} ${fmt1(v.c)}`
export const fmt1 = n => (Math.round((n || 0) * 10) / 10).toLocaleString(getLang(), { maximumFractionDigits: 1 })

/* ============================ how much ============================ */

// The weight of a product about to be logged (or already logged — `entry`). The numbers under
// the stepper are the ones the row will carry, so there is nothing to discover after saving.
function AmountSheet({ item, entry, d, m: meal0, onDone, close }) {
  const ref = entry?.r || item?.ref
  const food = useStore(st => typeof ref === 'string' && ref.startsWith('o:') ? st.S.nutrition?.foods?.find(f => f.id === ref.slice(2)) : null)
  const [date, setDate] = useState(entry?.d || d)
  const [g, setG] = useState(entry ? entry.g : (item.g || 100))
  const [meal, setMeal] = useState(entry ? entry.m : meal0)
  const per100 = entry ? per100Of(entry) : item.per100
  const now = scale(per100, g)
  const portions = [...new Set([50, 100, 150, 200, 250, item?.g].filter(x => x > 0))].sort((a, b) => a - b)
  const save = () => {
    if (!(g > 0)) { toast(t('Enter the weight in grams')); return }
    if (entry) changeEntry(entry.id, { g, m: meal, d: date })
    else logFood(item, g, { d, m: meal })
    close()
    if (onDone) onDone(); else toast(entry ? t('Saved') : t('Added'))
  }
  const name = entry ? entry.n : item.n
  return <FoodSheet>
    <h3 style={{ marginBottom: 2 }}>{name}</h3>
    <ProductSource food={food} />
    <div className="muted small" style={{ marginBottom: 12 }}>{t('per 100 g')}: {macroLine(per100)}</div>
    <Stepper value={g} step={10} max={GRAMS_MAX} ariaLabel={t('Weight') + ', ' + t('g')} decimal={false} unit={t('g')} onChange={setG} />
    <div className="nt-portions">
      {portions.map(p => <button key={p} aria-pressed={p === g} className={'chip' + (p === g ? ' on' : '')} onClick={() => setG(p)}>{p} {t('g')}</button>)}
    </div>
    <div className="nt-now">
      <div><b>{now.k}</b><span>{t('kcal')}</span></div>
      <div><b>{fmt1(now.p)}</b><span>{t('Protein')}, {t('g')}</span></div>
      <div><b>{fmt1(now.f)}</b><span>{t('Fat')}, {t('g')}</span></div>
      <div><b>{fmt1(now.c)}</b><span>{t('Carbs')}, {t('g')}</span></div>
    </div>
    {entry && <DiaryDate value={date} onChange={setDate} />}
    <Segmented className="nt-meal-select" options={mealOptions()} value={meal} onChange={setMeal} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{entry ? t('Save') : t('Add')}</Button>
    {entry && <>
      <div style={{ height: 8 }} />
      <Button variant="ghost" icon="star" onClick={() => {
        const row = saveMyFood({ n: entry.n, ...per100, sv: entry.g })
        toast(row ? t('Saved to my products') : t('Could not save'))
      }}>{t('Save as my product')}</Button>
      <div style={{ height: 2 }} />
      <Button variant="danger" icon="trash" onClick={() => { deleteEntry(entry.id); close(); toast(t('Deleted')) }}>{t('Delete')}</Button>
    </>}
  </FoodSheet>
}
export const amountSheet = (item, opts) => ui().openSheet(close => <AmountSheet item={item} {...opts} close={close} />)

// A row logged as bare numbers has no weight to change: its numbers and its meal are the form.
function QuickSheet({ entry, d, m: meal0, close, onDone }) {
  const [date, setDate] = useState(entry?.d || d)
  const [n, setN] = useState(entry ? entry.n : '')
  const [values, setValues] = useState({ k: entry?.k ?? null, p: entry?.p ?? null, f: entry?.f ?? null, c: entry?.c ?? null })
  const { k, p, f, c } = values
  const [meal, setMeal] = useState(entry ? entry.m : meal0)
  const fromMacros = atwater(values)
  const save = () => {
    const kcal = k ?? fromMacros
    if (!(kcal > 0)) { toast(t('Enter the calories, or the protein, fat and carbs')); return }
    const vals = { n: n.trim() || t('Quick add'), k: kcal, p: p || 0, f: f || 0, c: c || 0 }
    if (entry) changeEntry(entry.id, { ...vals, m: meal, d: date })
    else logQuick(vals, { d, m: meal })
    close()
    onDone?.()
    toast(entry ? t('Saved') : t('Added'))
  }
  return <FoodSheet>
    <h3>{entry ? t('Edit entry') : t('Quick add')}</h3>
    <TextField aria-label={t('What was it? (optional)')} placeholder={t('What was it? (optional)')} value={n} maxLength={80} onChange={e => setN(e.target.value)} />
    <EnergyFields values={values} onChange={setValues} />
    {entry && <DiaryDate value={date} onChange={setDate} />}
    <Segmented className="nt-meal-select" options={mealOptions()} value={meal} onChange={setMeal} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{entry ? t('Save') : t('Add')}</Button>
    {entry && <><div style={{ height: 8 }} /><Button variant="danger" icon="trash" onClick={() => { deleteEntry(entry.id); close(); toast(t('Deleted')) }}>{t('Delete')}</Button></>}
  </FoodSheet>
}
export const quickAddSheet = opts => ui().openSheet(close => <QuickSheet {...opts} close={close} />)

/** Tapping a logged row: the weight sheet for a weighed one, the numbers sheet for a quick one. */
export const entrySheet = entry => (entry.g > 0
  ? ui().openSheet(close => <AmountSheet entry={entry} close={close} />)
  : ui().openSheet(close => <QuickSheet entry={entry} close={close} />))

function NumField({ label, value, onChange, placeholder, decimal = true }) {
  return <label className="nt-field">
    <span>{label}</span>
    <NumberField className="input" value={value} onChange={onChange} nullable decimal={decimal} placeholder={placeholder} />
  </label>
}

/* ============================ my products ============================ */

// A product of your own, per 100 g — typed from a label, filled in from a barcode lookup or
// from a photographed label (`prefill`). Saved once, found by name ever after.
export const lookupSheet = (query, single, onResult) =>
  ui().openSheet(close => <Lookup query={query.trim()} single={single} onResult={onResult} close={close} ProductForm={FoodForm} />)

function FoodForm({ existing, prefill, onDone, close, quickLabel = false }) {
  const [line, setLine] = useState('')
  const saved = useRef(false)
  const editor = useRef(null)
  useEffect(() => { if (quickLabel) editor.current?.scrollIntoView?.({ block: 'nearest' }) }, [quickLabel])
  const owner = useRef(useStore.getState().user?.id)
  const parsed = line.trim() ? labelNumbers(line) : null
  const src = existing || prefill || {}
  const [n, setN] = useState(src.n || '')
  const [brand, setBrand] = useState(src.brand || '')
  const [values, setValues] = useState({ k: src.k ?? null, p: src.p ?? null, f: src.f ?? null, c: src.c ?? null })
  const { k, p, f, c } = values
  const [sv, setSv] = useState(src.sv || null)
  const fromMacros = atwater(values)
  // The label's energy and its macros disagreeing by a quarter is nearly always a typo, or a
  // "per serving" column read as "per 100 g". Said, not corrected: the label may be right.
  const odd = k > 0 && fromMacros > 0 && Math.abs(k - fromMacros) > Math.max(15, k * 0.25)
  const save = () => {
    if (!n.trim()) { toast(t('Give it a name')); return }
    if (k == null && !fromMacros) { toast(t('Enter the calories, or the protein, fat and carbs')); return }
    if (saved.current || owner.current !== useStore.getState().user?.id || (line.trim() && !parsed)) return
    const edited = [k, p, f, c].some((value, i) => value !== [src.k, src.p, src.f, src.c][i])
    const row = saveMyFood({ id: existing?.id, n, brand, code: src.code, query: src.query,
      link: src.link, confidence: edited && src.confidence ? 'review' : src.confidence, k: k == null ? '' : k, p: p || 0, f: f || 0, c: c || 0, sv: sv || 0, src: src.src || 'own' })
    if (!row) { toast(t('Could not save')); return }
    saved.current = true
    close?.()
    if (onDone) onDone(row); else toast(t('Saved to my products'))
  }
  return <FoodSheet>
    <h3 ref={editor}>{existing ? t('Edit product') : t('New product')}</h3>
    {src.src && <ProductSource food={src} />}
    <div className="muted small" style={{ marginBottom: 12 }}>
      {src.confidence ? t('Check the values per 100 g before saving.') : t('Values per 100 g, as printed on the label.')}
    </div>
    <TextField aria-label={t('Product name')} placeholder={t('Product name')} value={n} maxLength={80} onChange={e => setN(e.target.value)} />
    <div style={{ height: 8 }} />
    <TextField aria-label={t('Brand (optional)')} placeholder={t('Brand (optional)')} value={brand} maxLength={40} onChange={e => setBrand(e.target.value)} />
    {quickLabel && <label className="nt-label-line">
      <span>{t('Label per 100 g · kcal / protein / fat / carbs')}</span>
      <TextField value={line} aria-label={t('Label per 100 g · kcal / protein / fat / carbs')} placeholder="92 / 4 / 4 / 10"
        maxLength={180} onChange={e => {
          const raw = e.target.value
          setLine(raw)
          const next = labelNumbers(raw)
          if (next) setValues(next)
        }} />
      {!!line.trim() && !parsed && <span className="nt-warn">{t('Enter four values or clear this line to use the fields below.')}</span>}
    </label>}
    <EnergyFields values={values} onChange={change => { if (line) setLine(''); setValues(change) }} />
    {odd && <div className="small row nt-warn"><Icon name="warning" />{t('{0} kcal does not match these macros (about {1}). Check the label — is this column per 100 g?', k, fromMacros)}</div>}
    <div className="nt-fields one" style={{ marginTop: 10 }}>
      <NumField label={t('Usual portion, g (optional)')} value={sv} onChange={setSv} decimal={false} />
    </div>
    <div style={{ height: 14 }} />
    <Button variant="primary" disabled={!!line.trim() && !parsed} onClick={save}>{t('Save')}</Button>
    {existing && !quickLabel && <><div style={{ height: 8 }} /><Button variant="danger" icon="trash" onClick={() => {
      close()
      confirmSheet({
        title: t('Delete “{0}”?', existing.n), message: t('It disappears from search. What you already logged keeps its numbers.'),
        confirmText: t('Delete'), danger: true, onConfirm: () => { archiveMyFood(existing.id); toast(t('Deleted')) }
      })
    }}>{t('Delete')}</Button></>}
  </FoodSheet>
}
export const foodFormSheet = (existing, { prefill, onDone } = {}) => ui().openSheet(close => <FoodForm existing={existing} prefill={prefill} onDone={onDone} close={close} />)

function MyFoods({ close }) {
  const S = useStore(s => s.S)
  const foods = myFoods(nutritionOf(S)).filter(x => !x.recipe).sort((a, b) => a.n.localeCompare(b.n, getLang()))
  return <>
    <h3>{t('My products')}</h3>
    {!foods.length && <div className="empty" style={{ padding: '24px 12px' }}>{t('Nothing here yet. A product you add once is found by name ever after.')}</div>}
    <div className="list">
      {foods.map(f => <div key={f.id} className="item" {...tappable(() => foodFormSheet(f))}>
        <div className="grow"><div className="tt">{f.n}</div><div className="ss">{f.brand ? f.brand + ' · ' : ''}{macroLine(f)}</div></div>
        <Icon name="chevronRight" className="chev" />
      </div>)}
    </div>
    <div style={{ height: 12 }} />
    <Button variant="tinted" icon="plus" onClick={() => foodFormSheet(null)}>{t('New product')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Done')}</Button>
  </>
}
export const myFoodsSheet = () => ui().openSheet(close => <MyFoods close={close} />)

/* ============================ find a food ============================ */

// The add sheet. Before a letter is typed: what you logged recently, then your own products.
// While typing: those, then the built-in list. A barcode's digits, or a name the list does not
// know, can be looked up online when the instance offers it — on a button, never as you type.
function AddFood({ d, m, extra, close, onIngredient, query = '' }) {
  const S = useStore(s => s.S)
  const config = useStore(s => s.config)
  const user = useStore(s => s.user)
  const [q, setQ] = useState(query)
  const [starred, setStarred] = useState(false)
  const [generic, setGeneric] = useState([])
  const [online, setOnline] = useState(null)      // null | { busy } | { items } | { error }
  useEffect(() => { let on = true; loadFoods().then(f => { if (on) setGeneric(f) }).catch(() => {}); return () => { on = false } }, [])
  const nut = nutritionOf(S)
  const favorites = favoriteFoods(nut)
  const keys = new Set(favorites.map(x => x.key))
  const results = useMemo(() => {
    const found = searchFoods(q, { own: myFoods(nut), recent: recentFoods(nut, 30), generic, lang: getLang(), limit: 40 })
    const rows = starred ? favorites.filter(x => x.n.toLowerCase().includes(q.trim().toLowerCase()))
      : q.trim() ? found : [...favorites, ...found.filter(x => !keys.has(x.key))]
    return onIngredient ? rows.filter(x => x.per100) : rows
  }, [q, generic, S.nutrition, starred, onIngredient])
  const code = barcodeOf(q)
  const canOnline = onlineAvailable(config, user)
  const canSearch = useFoodSearch()
  const typed = q.trim().length >= 3

  const pick = item => {
    if (onIngredient) { onIngredient(item); close(); return }
    if (item.fixed) { logQuick({ n: item.n, ...item.fixed }, { d, m }); close(); toast(t('Added')); return }
    amountSheet(item, { d, m, onDone: () => { close(); toast(t('Added')) } })
  }
  const findProduct = () => lookupSheet(q, true, ({ rows, note }) => {
    const row = rows[0]
    if (note) toast(note)
    if (row.product?.id) { pick(ownPick(row.product)); return }
    const prefill = row.product || { n: row.n, ...row.per100, sv: row.g, src: 'table', confidence: 'approx', query: q.trim() }
    foodFormSheet(null, { prefill, onDone: saved => pick(ownPick(saved)) })
  })
  const goOnline = async () => {
    setOnline({ busy: true })
    try {
      if (code) {
        const food = await lookupBarcode(code)
        setOnline(null)
        // A found product goes through the form: the database is written by volunteers and the
        // user is holding the pack — one look before it becomes "my product" is cheap.
        foodFormSheet(null, { prefill: { ...food, src: 'off', confidence: food.partial ? 'review' : 'exact' }, onDone: row => pick(ownPick(row)) })
      } else setOnline({ items: await searchOnline(q.trim(), getLang()) })
    } catch (e) { setOnline({ error: onlineErrorText(e) }) }
  }
  const pickOnline = food => foodFormSheet(null, { prefill: { ...food, src: 'off', confidence: 'review' }, onDone: row => pick(ownPick(row)) })

  return <FoodSheet>
    <h3>{onIngredient ? t('Add ingredient') : t('Add to {0}', mealName(m).toLowerCase())}</h3>
    <div className="nt-search">
      <SearchField value={q} aria-label={t('Food name or barcode digits')} placeholder={canOnline ? t('Food name or barcode digits') : t('Food name')}
        onChange={e => { setQ(e.target.value); setOnline(null) }} onClear={() => { setQ(''); setOnline(null) }} />
      <FoodScanner found={value => { setStarred(false); setQ(value); setOnline(null) }} />
      <Dictate onText={value => { setQ(value); setOnline(null) }} />
    </div>
    {canSearch && q.trim().length >= 2 && q.trim().length <= 120 &&
      <Button size="sm" className="nt-submit" variant="tinted" icon="globe" onClick={findProduct}>{t('Search with Gemini')}</Button>}
    <div className="nt-food-tools">
      {!onIngredient && <button className="chip" onClick={() => quickAddSheet({ d, m, onDone: close })}><Icon name="bolt" /> {t('Quick add')}</button>}
      <button className="chip" onClick={() => foodFormSheet(null, { prefill: { n: code ? '' : q.trim(), code: code || undefined }, onDone: row => pick(ownPick(row)) })}><Icon name="plus" /> {t('New product')}</button>
      <button className="chip" onClick={myFoodsSheet}><Icon name="list" /> {t('My products')}</button>
      {extra && extra({ d, m, close })}
    </div>
    <div className="nt-filter">
      <button className={'chip' + (!starred ? ' on' : '')} aria-pressed={!starred} onClick={() => setStarred(false)}>{t('All')}</button>
      <button className={'chip' + (starred ? ' on' : '')} aria-pressed={starred} onClick={() => setStarred(true)}><Icon name="star" />{t('Favourites')} · {favorites.length}</button>
    </div>
    {starred && !results.length && <p className="small muted">{t('Star a product to keep it here.')}</p>}
    <div className="list">
      {results.map(r => <div key={r.key} className="item nt-pick">
        <button className="grow" onClick={() => pick(r)}>
          <span className="tt">{r.n}{r.kind === 'own' && <span className="tag" style={{ marginInlineStart: 8 }}>{t('mine')}</span>}</span>
          <span className="ss">{r.fixed ? macroLine(r.fixed) : [r.sub, t('per 100 g'), macroLine(r.per100)].filter(Boolean).join(' · ')}</span>
        </button>
        <Favorite item={r} active={keys.has(r.key)} />
      </div>)}
    </div>
    {!starred && !results.length && q.trim() && !code && <div className="empty" style={{ padding: '20px 12px' }}>
      {t('Nothing by that name. Add it as a new product, or log the numbers with Quick add.')}
    </div>}

    {!starred && canOnline && (code || typed) && <div style={{ marginTop: 12 }}>
      {!online && <Button variant="tinted" icon="globe" onClick={goOnline}>{code ? t('Look up barcode {0}', code) : t('Search online for “{0}”', q.trim())}</Button>}
      {online?.busy && <div className="muted small" style={{ textAlign: 'center', padding: 12 }}>{t('Asking Open Food Facts…')}</div>}
      {online?.error && <div className="small row nt-warn"><Icon name="warning" />{online.error}</div>}
      {online?.items && <>
        <h4 className="sec">{t('Open Food Facts')}</h4>
        {!online.items.length && <div className="muted small" style={{ padding: '4px 2px 10px' }}>{t('Nothing found online either.')}</div>}
        <div className="list">
          {online.items.map(f => <div key={f.code || f.n} className="item" {...tappable(() => pickOnline(f))}>
            <div className="grow"><div className="tt">{f.n}</div><div className="ss">{f.brand ? f.brand + ' · ' : ''}{t('per 100 g')}: {macroLine(f)}</div></div>
            <Icon name="plus" className="chev" />
          </div>)}
        </div>
        <div className="dim small" style={{ marginTop: 8 }}>{t('Data from Open Food Facts (ODbL), entered by volunteers — check it against the pack.')}</div>
      </>}
    </div>}
    {!starred && !canOnline && code && !results.length && <div className="muted small" style={{ marginTop: 10 }}>{t('This looks like a barcode. Online lookup is not available here — add the product by hand from its label.')}</div>}
  </FoodSheet>
}
/** `extra({ d, m, close })` renders more chips in the action row — the AI entry points. */
export const addFoodSheet = ({ d = todayISO(), m = mealNow(), extra, onIngredient, query } = {}) => ui().openSheet(close => <AddFood d={d} m={m} extra={extra} query={query} onIngredient={onIngredient} close={close} />)

/* ============================ the target ============================ */

const GOAL_NAME = { lose: () => t('Lose'), maintain: () => t('Maintain'), gain: () => t('Gain') }
const MISSING = { weight: () => t('a weigh-in'), height: () => t('your height'), born: () => t('your year of birth') }

function Targets({ close }) {
  const S = useStore(s => s.S)
  const [set, setDraft] = useState(() => settingsOf(S))
  const adjust = patch => setDraft(prev => ({ ...prev, ...patch }))
  const today = todayISO()
  const base = baseTargets({ ...S, nutrition: { ...S.nutrition, targets: set } }, today)
  const person = personOf(S, today)
  const [manual, setManual] = useState({ k: set.kcal || null, p: set.p || null, f: set.f || null, c: set.c || null })
  const isManual = set.mode === 'manual'
  const rateLim = RATE[set.goal]
  const rate = rateLim ? (set.rate > 0 ? Math.min(rateLim.max, Math.max(rateLim.min, set.rate)) : rateLim.def) : null
  const perWeek = rate && person.kg ? Math.round(rate * person.kg * 10) / 1000 : null
  const saveManual = () => {
    const kcal = manual.k ?? atwater(manual)
    if (!(kcal > 0)) { toast(t('Enter the calories, or the protein, fat and carbs')); return }
    setTargets({ mode: 'manual', kcal, p: manual.p || 0, f: manual.f || 0, c: manual.c || 0 })
    close(); toast(t('Target saved'))
  }
  return <FoodSheet>
    <h3>{t('Daily target')}</h3>
    <Segmented options={[{ value: 'auto', label: t('Calculated') }, { value: 'manual', label: t('My own numbers') }]}
      value={set.mode} onChange={mode => adjust({ mode })} />
    {isManual ? <>
      <EnergyFields values={manual} onChange={setManual} whole />
      <Button variant="primary" onClick={saveManual}>{t('Save')}</Button>
    </> : <>
      <div style={{ height: 14 }} />
      <div className="sect-t">{t('Goal')}</div>
      <Segmented options={GOALS.map(g => ({ value: g, label: GOAL_NAME[g]() }))} value={set.goal} onChange={goal => adjust({ goal, rate: null })} />
      {rateLim && <>
        <div className="row between" style={{ margin: '14px 2px 2px' }}>
          <span className="small muted">{t('Pace')}</span>
          <span className="small"><b>{rate.toLocaleString(getLang())} %</b> {t('of body weight a week')}{perWeek ? ` · ≈ ${perWeek.toLocaleString(getLang())} ${t('kg')}` : ''}</span>
        </div>
        <Slider value={rate} min={rateLim.min} max={rateLim.max} step={0.05} onChange={v => adjust({ rate: v })} />
      </>}
      <div className="row between" style={{ margin: '14px 2px 6px' }}>
        <span className="small muted">{t('Protein')}</span>
        <span className="small">{t('Grams per kilogram of body weight')}</span>
      </div>
      <Stepper value={set.proteinPerKg} step={0.1} onChange={v => adjust({ proteinPerKg: Math.min(PROTEIN.max, Math.max(PROTEIN.min, v || PROTEIN.def)) })} />
      <div style={{ height: 6 }} />
      <Row title={t('Follow my training')} subtitle={t('A little more on training days, a little less on rest days — the week adds up the same.')}>
        <Switch checked={set.cycle !== false} onChange={v => adjust({ cycle: v })} />
      </Row>

      {base.kcal ? <div className="nt-result">
        <div className="nt-now">
          <div><b>{base.kcal}</b><span>{t('kcal')}</span></div>
          <div><b>{base.p}</b><span>{t('Protein')}, {t('g')}</span></div>
          <div><b>{base.f}</b><span>{t('Fat')}, {t('g')}</span></div>
          <div><b>{base.c}</b><span>{t('Carbs')}, {t('g')}</span></div>
        </div>
        <div className="small muted" style={{ lineHeight: 1.45 }}>
          {base.basis === 'adaptive'
            ? t('You burn about {0} kcal a day — measured from what you logged against what the scale did over the last four weeks.', base.tdee)
            : t('You burn about {0} kcal a day — an estimate from your body and activity level. Log food and weigh in for a few weeks and it is measured instead.', base.tdee)}
          {base.floored && ' ' + t('The target was raised to the minimum this app will set on its own.')}
        </div>
      </div> : <div className="nt-result">
        <div className="small" style={{ lineHeight: 1.45 }}>{t('To calculate a target the app still needs: {0}.', base.missing.map(k => MISSING[k]()).join(', '))}</div>
        <div style={{ height: 10 }} />
        <Button variant="tinted" icon="person" onClick={() => { close(); nav('/body') }}>{t('Open body profile')}</Button>
      </div>}
      <div style={{ height: 12 }} />
      <Button variant="primary" onClick={() => {
        setTargets({ mode: 'auto', goal: set.goal, rate: set.rate, proteinPerKg: set.proteinPerKg, cycle: set.cycle })
        close()
      }}>{t('Done')}</Button>
    </>}
    <div className="dim small" style={{ marginTop: 12, lineHeight: 1.45 }}>{t('These are estimates for healthy adults, not medical advice. If you are pregnant, under 18, or have a medical condition, set your numbers with a professional.')}</div>
  </FoodSheet>
}
export const targetsSheet = () => ui().openSheet(close => <Targets close={close} />)

export function Favorite({ item, active }) {
  const title = active ? t('Remove from favourites') : t('Add to favourites')
  return <button className="iconbtn nt-star" aria-label={title + ' · ' + item.n} aria-pressed={active} onClick={() => toggleFavorite(item)}>
    <Icon name={active ? 'starFill' : 'star'} />
  </button>
}

function DiaryDate({ value, onChange }) {
  const cutoff = useStore(s => s.S.nutrition?.rolledTo)
  return <div className="nt-date-field">
    <span>{t('Date')}</span>
    <DateField compact value={value} min={cutoff || undefined} max={todayISO()} onChange={onChange} label={t('Change the day')} />
  </div>
}

function CopyMeal({ rows, meal, close }) {
  const [date, setDate] = useState(todayISO())
  const [slot, setSlot] = useState(meal)
  const saved = useRef(false)
  const copy = () => {
    if (saved.current) return
    saved.current = true
    logMany(rows.map(copy => ({ copy })), { d: date, m: slot })
    close()
    toast(t('Added to {0}', mealName(slot).toLowerCase()))
  }
  return <FoodSheet>
    <h3>{t('Copy meal')}</h3>
    <div className="nt-copy-list">{rows.map(e => <div key={e.id}><span>{e.n}</span><b>{e.k} {t('kcal')}</b></div>)}</div>
    <DiaryDate value={date} onChange={setDate} />
    <Segmented className="nt-meal-select" options={mealOptions()} value={slot} onChange={setSlot} />
    <Button className="nt-submit" variant="primary" icon="copy" onClick={copy}>{t('Copy meal')}</Button>
  </FoodSheet>
}

export const copyMealSheet = (rows, meal) => ui().openSheet(close => <CopyMeal rows={rows} meal={meal} close={close} />)

function RecipeForm({ existing, close }) {
  const [name, setName] = useState(existing?.n || '')
  const [ingredients, setIngredients] = useState(existing?.recipe?.ingredients || [])
  const [yieldG, setYield] = useState(existing?.recipe?.yieldG || null)
  const [portion, setPortion] = useState(existing?.sv || null)
  const raw = ingredients.reduce((sum, row) => sum + (row.g || 0), 0)
  const cooked = yieldG ?? raw
  const values = ingredients.some(row => row.g > GRAMS_MAX) || portion > GRAMS_MAX || portion > cooked
    ? null : recipeValues(ingredients, cooked)
  const add = () => ui().openSheet(done => <AddFood close={done} onIngredient={item =>
    setIngredients(rows => [...rows, { n: item.n, g: item.g || 100, per100: item.per100 }])} />)
  const save = () => {
    if (!name.trim()) return toast(t('Give it a name'))
    if (!values) return toast(t('Check the ingredients and cooked weight.'))
    const row = saveMyFood({ id: existing?.id, src: 'recipe', n: name, ...values.per100,
      sv: portion || Math.min(cooked, 100), recipe: { yieldG: cooked, ingredients } })
    if (!row) return toast(t('Could not save'))
    close()
    toast(t('Saved'))
  }
  return <FoodSheet>
    <h3>{existing ? t('Edit recipe') : t('New recipe')}</h3>
    <TextField placeholder={t('Recipe name')} aria-label={t('Recipe name')} value={name} onChange={e => setName(e.target.value)} maxLength={80} />
    {ingredients.map((row, i) => <div className="nt-ingredient" key={i}>
      <span>{row.n}</span>
      <NumberField className="input" decimal={false} aria-label={row.n + ', ' + t('g')} value={row.g}
        onChange={g => setIngredients(rows => rows.map((r,j) => i === j ? { ...r, g } : r))} />
      <span>{t('g')}</span>
      <button className="iconbtn" aria-label={t('Delete {0}', row.n)} onClick={() => setIngredients(rows => rows.filter((_, j) => i !== j))}><Icon name="xmark" /></button>
    </div>)}
    <Button variant="tinted" icon="plus" className="nt-submit" onClick={add}>{t('Add ingredient')}</Button>
    <div className="nt-fields two nt-recipe-fields">
      <NumField label={t('Cooked weight, g')} value={yieldG} placeholder={String(raw)} onChange={setYield} decimal={false} />
      <NumField label={t('Portion, g')} value={portion} placeholder={String(Math.min(cooked, 100))} onChange={setPortion} decimal={false} />
    </div>
    {values ? <div className="nt-result">
      <b>{t('Whole recipe')}</b><p>{macroLine(values.total)}</p>
      <b>{t('per 100 g')}</b><p>{macroLine(values.per100)}</p>
      {portion > 0 && portion !== 100 && <><b>{portion} {t('g')}</b><p>{macroLine(scale(values.per100, portion))}</p></>}
    </div> : ingredients.length > 0 && <p className="nt-warn">{t('Check the ingredients and cooked weight.')}</p>}
    <Button variant="primary" className="nt-submit" onClick={save} disabled={!values || !name.trim()}>{t('Save')}</Button>
    {existing && <Button variant="ghost" onClick={() => confirmSheet({
      title: t('Delete “{0}”?', existing.n), confirmText: t('Delete'), danger: true,
      onConfirm: () => { archiveMyFood(existing.id); close() }
    })}>{t('Delete')}</Button>}
  </FoodSheet>
}

export function Recipes({ nut, d, folded }) {
  const edit = existing => ui().openSheet(close => <RecipeForm existing={existing} close={close} />)
  const favorites = new Set(favoriteFoods(nut).map(r => r.key))
  const recipes = myFoods(nut).filter(f => f.recipe)
  return <>
    <Button variant="primary" icon="plus" onClick={() => edit(null)}>{t('New recipe')}</Button>
    {!recipes.length && <p className="nt-empty">{t('Add ingredients and weigh the finished dish to get nutrition per 100 g.')}</p>}
    {recipes.map(row => {
      const item = ownPick(row)
      return <div className="card nt-recipe" key={row.id}>
        <div className="row between"><h2>{row.n}</h2><Favorite item={item} active={favorites.has(item.key)} /></div>
        <div className="small muted">{row.recipe.yieldG} {t('g')} · {t('Ingredients')} · {row.recipe.ingredients.length}</div>
        <p>{t('per 100 g')} · {macroLine(row)}</p>
        <div className="nt-log-actions">
          <Button icon="pencil" onClick={() => edit(row)}>{t('Edit')}</Button>
          {!folded && <Button variant="tinted" icon="plus" onClick={() => amountSheet(item, { d, m: mealNow() })}>{t('Add food')}</Button>}
        </div>
      </div>
    })}
  </>
}
