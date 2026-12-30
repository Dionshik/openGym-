import { useEffect, useRef, useState } from 'react'
import { t, getLang } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { Button } from './ui.jsx'
import { DEMO } from '../lib/demo.js'
import { MOBILE } from '../lib/mobile.js'
import { myFoods, nutritionOf } from '../lib/nutrition.js'
import { barcodeOf, loadFoods } from '../lib/food-search.js'
import { lookupBarcode, searchOnline } from '../lib/food-online.js'
import { agreeFood, runFood, foodErrorText } from '../lib/food-api.js'
import { exactProduct, portionRow, searchProducts } from '../lib/product-lookup.js'

function safeLink(raw) {
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' && !url.username && !url.password) return url
  } catch { /* malformed imported link */ }
  return null
}

function SourceLink({ url, title }) {
  const link = safeLink(url)
  if (!link) return null
  return <a target="_blank" rel="noopener noreferrer" href={link.href}>{title || link.hostname}</a>
}

export function ProductSource({ food }) {
  if (!food) return null
  const off = food.src === 'off'
  const link = off && /^\d{8,14}$/.test(food.code) ? 'https://world.openfoodfacts.org/product/' + food.code
    : food.src === 'web' ? food.link : null
  const source = food.src === 'table' ? t('values from the food table') : off ? 'Open Food Facts · ODbL' : food.src === 'web' ? t('Web source')
    : food.src === 'estimate' ? t('AI estimate') : food.src === 'label' ? t('Photo of the label')
      : food.recipe ? t('Recipes') : t('My products')
  return <div className="nt-source">{source}
    {link && <> · <SourceLink url={link} /></>}
    {food.confidence && <span>{food.confidence === 'exact' ? t('Exact match') : food.confidence === 'approx' ? t('Approximate') : t('Check the values')}</span>}
  </div>
}

export function useFoodSearch() {
  const enabled = useStore(s => !!s.user && s.config?.coach?.foodGemini &&
    !(MOBILE && s.coachLocal?.mode === 'byok'))
  return !!enabled && !DEMO
}

// Display the provider's search suggestions separately from application markup.
// An opaque sandbox with scripts, forms, subresources and top navigation disabled.
function Reference({ result }) {
  const policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:\"><meta name=\"referrer\" content=\"no-referrer\">"
  return <section className="nt-reference">
    <div>{result.text}</div>
    {result.sources.map(s => <SourceLink key={s.url} url={s.url} title={s.title} />)}
    {result.suggestions && <iframe title="Google Search" sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer" srcDoc={policy + result.suggestions} />}
  </section>
}

export function Lookup({ query, single, onResult, close, ProductForm }) {
  const config = useStore(s => s.config)
  const uid = useStore(s => s.user?.id)
  const ctl = useRef(null)
  const owner = useRef(uid)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [card, setCard] = useState(null)
  const finish = product => {
    if (useStore.getState().user?.id !== owner.current) return
    close()
    onResult({ rows: [portionRow({ original: query }, product)] })
  }
  // Start with the person's own query or saved card. The search response,
  // URLs and suggestion markup stay inside the reference display.
  const startCard = () => {
    const existing = exactProduct(query, myFoods(nutritionOf(useStore.getState().S)))
    if (existing?.recipe) return finish(existing)
    const code = barcodeOf(query)
    setCard(existing || { n: code ? '' : query, code, query })
  }
  useEffect(() => () => ctl.current?.abort(), [uid])
  if (owner.current !== uid || !uid) return null
  const run = async reference => {
    if (ctl.current || !uid || useStore.getState().user?.id !== uid) return
    const controller = new AbortController()
    const signal = controller.signal
    ctl.current = controller
    setError(''); setBusy(query)
    const stopped = () => signal.aborted || useStore.getState().user?.id !== uid
    const send = async (kind, caption) => {
      if (stopped()) throw Object.assign(new Error(), { code: 'cancelled' })
      await agreeFood()
      if (stopped()) throw Object.assign(new Error(), { code: 'cancelled' })
      return runFood({ kind, caption }, { signal })
    }
    try {
      if (reference) {
        const response = await send('reference', query)
        if (!stopped()) setResult(response)
        return
      }
      const own = myFoods(nutritionOf(useStore.getState().S))
      const lang = getLang()
      const generic = await loadFoods().catch(() => [])
      if (stopped()) return
      const draft = await searchProducts(query, { own, generic, lang, signal, single, progress: setBusy,
        off: config.food?.lookup ? async (q, code) => code ? [await lookupBarcode(code)] : searchOnline(q, lang) : null,
        gemini: q => send('product', q), sources: config.coach?.foodSources })
      if (stopped()) return
      const issue = draft.issue?.code === 'search' ? t('Web search unavailable. Check the estimates.') : draft.issue ? foodErrorText(draft.issue) : ''
      if (!draft.rows.length && (single || !draft.pending.length)) {
        setError(issue || t('No food was found in that.'))
        return
      }
      if (result) {
        const product = draft.rows[0].product
        if (product.recipe) return finish(product)
        setCard(product)
        setError(issue)
        return
      }
      close()
      onResult({ ...draft, note: issue })
    } catch (e) {
      if (!stopped() && e.code !== 'cancelled') setError(foodErrorText(e))
    } finally { ctl.current = null; setBusy('') }
  }
  return <div className="nt-lookup">
    <h3>{t('Product search')}</h3>
    <p className="nt-lookup-query">{query}</p>
    {result ? <>
      <Reference result={result} />
      <div className="nt-reference-card">
        {error && <p role="alert" className="nt-warn">{error}</p>}
        {card ? <ProductForm existing={card.id ? card : null} prefill={card} onDone={finish} quickLabel />
          : busy ? <p role="status">{t('Looking…')} {busy}</p> : <>
            <Button icon="plus" variant="primary" onClick={startCard}>{t('Save as my product')}</Button>
            <Button icon="sparkles" variant="tinted" onClick={() => run(false)}>{t('Look up values independently')}</Button>
            <p className="small muted">{t('Use your label or look up the product separately. Another Gemini request may be billed.')}</p>
          </>}
      </div>
    </> : <>
      <p className="small muted">{t('Saved foods come first. Missing names may go to Open Food Facts, the configured search service and Gemini. Up to six lookups. Charges may apply.')}</p>
      {!config.coach?.foodSources && <p className="small muted">{t('Website imports need SearXNG. Google Search is available for reference.')}</p>}
      {busy ? <>
        <p role="status">{t('Looking…')} {busy}</p>
        <Button onClick={() => { ctl.current?.abort(); close() }}>{t('Cancel')}</Button>
      </> : <>
        <Button icon="sparkles" variant="primary" onClick={() => run(false)}>{t('Check products')}</Button>
        {single && <>
          <Button icon="globe" variant="tinted" onClick={() => run(true)}>{t('Ask Gemini with Google Search')}</Button>
          <div className="small muted">{t('You can save a personal product card after the search.')}</div>
        </>}
      </>}
      {error && <p role="alert" className="nt-warn">{error}</p>}
    </>}
  </div>
}
