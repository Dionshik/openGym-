import { useEffect, useMemo, useRef, useState } from 'react'
import { api, apiBlob } from '../lib/api.js'
import { artPost, generateIllustration, relatedImages, techniquePrompt } from '../lib/technique.js'
import { JOB_ERRORS } from '../lib/coach-api.js'
import { mediaStore } from '../lib/media-store.js'
import { syncMedia } from '../lib/media-sync.js'
import { exerciseNameText } from '../lib/format.ts'
import { EXIDX, builtinById, imgSrc } from '../lib/exercises.ts'
import { setExMedia } from '../lib/ex-media.js'
import { t } from '../lib/i18n.js'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { Button, Switch } from './ui.jsx'
import { useMediaPicker } from './CustomMediaField.jsx'

const artError = e => Object.hasOwn(JOB_ERRORS, e.artCode) ? JOB_ERRORS[e.artCode] : e.message

const dataUrl = p => 'data:' + p.mime + ';base64,' + p.data
const link = (url, prefix) => typeof url === 'string' && url.startsWith(prefix) ? url : undefined

export function Source({ source }) {
  if (!source) return null
  return <div className="small dim">
    {source.kind === 'ai' ? t('Created with AI') + ' · ' + source.model : <>
      <a target="_blank" rel="noreferrer" href={link(source.url, 'https://commons.wikimedia.org/')}>{source.title}</a>
      {' · '}{source.author || source.credit}{' · '}
      <a target="_blank" rel="noreferrer" href={link(source.licenseUrl, 'https://creativecommons.org/')}>{source.license}</a>
    </>}
  </div>
}

export function ArtPicture({ item, thumb, name }) {
  const [photo, setPhoto] = useState(null)
  const user = useStore(s => s.user)
  useEffect(() => {
    let disposed = false, src
    if (!item || !user) return
    apiBlob('/api/illustrations/file?id=' + encodeURIComponent(item.id)).then(blob => {
      if (!disposed) { src = URL.createObjectURL(blob); setPhoto({ src, id: item.id, user }) }
    }).catch(() => {})
    return () => { disposed = true; if (src) URL.revokeObjectURL(src) }
  }, [item?.id, user])
  if (!item || photo?.id !== item.id || photo.user !== user) return null
  if (thumb) return <img className="thumb" src={photo.src} alt="" />
  return <><img className="training-image" src={photo.src} alt={name || ''} /><Source source={item.source} /></>
}

function Generation({ ex, provider, perform, busy, retry }) {
  const [prompt, setPrompt] = useState(() => techniquePrompt(ex))
  return <>
    <label>{t('Review the text before sending it to {0}', provider === 'gemini' ? 'Gemini' : 'LocalAI')}
      <textarea className="input" rows={8} maxLength={3000} value={prompt} onChange={e => setPrompt(e.target.value)} />
    </label>
    <Button disabled={busy || !prompt.trim()} onClick={() => perform(signal => generateIllustration(prompt, signal))}>{retry ? t('Generate again') : t('Generate image')}</Button>
  </>
}

async function storePreview(p, img) {
  if (!img?.naturalWidth || !img.naturalHeight || Math.max(img.naturalWidth, img.naturalHeight) > 1024) throw new Error(t('Choose an image up to 1024 px'))
  const buf = Uint8Array.from(atob(p.data), ch => ch.charCodeAt(0))
  const blob = new Blob([buf], { type: p.mime })
  const hash = p.mediaSource.hash
  await mediaStore.ready()
  if (!mediaStore.persistent) throw new Error(t('This browser cannot store photos or videos here.'))
  await mediaStore.put(hash, blob, { mime: p.mime, pending: true })
  return { kind: 'image', hash, size: blob.size, mime: p.mime, width: img.naturalWidth, height: img.naturalHeight, at: Date.now() }
}

export function Technique(props) {
  const owner = useStore(s => s.user?.id)
  return <PersonalTechnique key={owner || 'guest'} {...props} />
}

function PersonalTechnique({ ex, onSelect }) {
  const { pick, canAdd, showAdd } = useMediaPicker()
  const file = useRef(null)
  const user = useStore(s => s.user)
  const media = useStore(s => s.config?.media)
  const stored = useStore(s => s.S.exMedia?.[ex.id])
  const update = useStore(s => s.update)
  const toast = useUI(s => s.toast)
  const [config, setConfig] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState('')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState(false)
  const ctl = useRef(null)
  const img = useRef(null)
  const source = ex.mediaSource || stored?.mediaSource
  const alternateName = ex.n && ex.n !== query ? ex.n : null
  const library = useMemo(() => mode === 'catalogue' ? relatedImages(ex, query) : [], [mode, ex.n, ex.eq, ex.bp, ex.tg, query])
  useEffect(() => {
    if (expanded && user && media) api('/api/illustrations').then(setConfig).catch(() => {})
  }, [user, media, expanded])
  useEffect(() => () => ctl.current?.abort(), [])
  const perform = async fn => {
    if (busy) return
    const controller = new AbortController()
    ctl.current = controller
    setBusy(true)
    setVerified(false)
    try {
      const result = await fn(controller.signal)
      if (!controller.signal.aborted) {
        if (result.items) setItems(result.items)
        else setPreview(result)
      }
    } catch (e) { if (!controller.signal.aborted) toast(artError(e)) }
    finally { setBusy(false) }
  }
  const select = (mediaFrom, ref, mediaSource) => {
    if (user?.id !== useStore.getState().user?.id) return
    if (onSelect) onSelect({ mediaFrom, media: ref, mediaSource })
    else if (ex.custom) {
      update(s => {
        const c = s.customEx.find(e => e.id === ex.id)
        if (!c) return
        if (mediaFrom) c.mediaFrom = mediaFrom
        else delete c.mediaFrom
        if (ref) { c.media = ref; c.mediaSource = mediaSource }
        else { delete c.media; delete c.mediaSource }
      })
      if (ref) syncMedia({ force: true })
    } else {
      update(s => {
        if (ref) {
          setExMedia(s, ex.id, ref)
          if (mediaSource) s.exMedia[ex.id].mediaSource = mediaSource
        } else {
          s.exMedia ||= {}
          s.exMedia[ex.id] = { mediaFrom, _ts: Date.now() }
        }
      })
      if (ref) syncMedia({ force: true })
    }
    setMode('')
    setPreview(null)
    toast(onSelect ? t('Preview selected') : t('Saved'))
  }
  const save = async () => {
    try {
      const ref = await storePreview(preview, img.current)
      if (useStore.getState().user?.id === user?.id) select(null, ref, preview.mediaSource)
    } catch (e) { toast(e.message) }
  }
  const choose = next => {
    setMode(next)
    setQuery(next === 'web' ? exerciseNameText(ex) : '')
    setPreview(null)
    setItems(null)
  }
  const suggest = async () => {
    try {
      await syncMedia({ force: true })
      if (user?.id !== useStore.getState().user?.id) return
      await artPost('illustrations/submit', { exercise: ex.id, mediaSource: source })
      toast(t('Sent for review'))
    } catch (e) { toast(e.message === 'Wait for image sync' ? t('Retry after image sync') : e.message) }
  }
  return <details className="training-details" onToggle={e => setExpanded(e.currentTarget.open)}><summary>{t('Exercise illustration')}</summary>
    <div className="training-fields">
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <button type="button" className="chip" disabled={busy} onClick={() => choose('catalogue')}>{t('From library')}</button>
        {user && media && <button type="button" className="chip" disabled={busy} onClick={() => choose('web')}>Wikimedia Commons</button>}
        {showAdd && <button className="chip" type="button" disabled={!canAdd || busy} onClick={() => file.current?.click()}>{t('Upload your own')}</button>}
        <input hidden ref={file} type="file" accept="image/*,video/*" onChange={async event => {
          const picked = event.target.files?.[0]
          event.target.value = ''
          if (!picked) return
          const ref = await pick(picked)
          if (ref) select(null, ref, null)
        }} />
        {config?.enabled && <button type="button" className="chip" disabled={busy} onClick={() => choose('generate')}>{t('Create with AI')}</button>}
      </div>
      {(mode === 'web' || mode === 'catalogue') && <input className="input" type="search" maxLength={120} placeholder={t('Search')} value={query} onChange={e => setQuery(e.target.value)} />}
      {mode === 'catalogue' && <div className="training-art">{library.map(e => <button key={e.id} onClick={() => select(e.id, null, null)}>
        <img loading="lazy" src={imgSrc(e)} alt="" />{exerciseNameText(e)}</button>)}</div>}
      {mode === 'web' && <>
        {alternateName && <button type="button" className="chip" onClick={() => setQuery(alternateName)}>{alternateName}</button>}
        <Button disabled={busy || !query.trim()} onClick={() => perform(() => artPost('illustrations/search', { q: query }))}>{t('Search Wikimedia Commons')}</Button>
        {items?.length === 0 && <span>{t('No images found')}</span>}
        <div className="training-art">{items?.map(item => <div key={item.image}>
          <button onClick={() => perform(() => artPost('illustrations/import', { item }))}>
            <img src={item.image} referrerPolicy="no-referrer" loading="lazy" alt={item.source.title} />
          </button><Source source={item.source} />
        </div>)}</div>
      </>}
      {mode === 'generate' && <Generation retry={!!preview} ex={ex} provider={config?.provider} busy={busy} perform={perform} />}
      {busy && <div role="status">{t('Loading…')}</div>}
      {preview && <>
        <img className="training-image" ref={img} src={dataUrl(preview)} alt={ex.n} />
        <Source source={preview.mediaSource} />
        <label><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />{t('I checked the technique shown')}</label>
        <Button disabled={!verified || busy} onClick={save}>{t('Use image')}</Button>
      </>}
      {onSelect && ex.mediaFrom && builtinById(ex.mediaFrom)?.img && <img className="thumb" src={imgSrc(builtinById(ex.mediaFrom))} alt="" />}
      {!onSelect && source && user && <Button onClick={suggest}>{t('Suggest to everyone')}</Button>}
      {!onSelect && stored?.mediaFrom && <Button onClick={() => update(s => { s.exMedia[ex.id] = { _ts: Date.now() } })}>{t('Restore original')}</Button>}
    </div>
  </details>
}

export function ArtQueue() {
  const [queue, setQueue] = useState(null)
  const toast = useUI(s => s.toast)
  const refresh = () => api('/api/mod/illustrations').then(setQueue).catch(() => {})
  useEffect(() => { refresh() }, [])
  const decide = async (id, action) => {
    try {
      await artPost('mod/illustrations/review', { id, action })
      await refresh()
      await useStore.getState().pullPool(true)
    } catch (e) { toast(e.message) }
  }
  if (!queue?.items?.length) return null
  return <div className="card"><h2>{t('Illustrations to review')}</h2>
    {queue.items.map(item => {
      const ex = EXIDX[item.exercise]
      const current = queue.current?.[item.exercise]
      return <div key={item.id} className="training-fields">
        <b>{ex ? exerciseNameText(ex) : item.exercise}</b>
        <div className="training-art">
          <div>{t('Current image')}{current ? <ArtPicture item={current} /> : ex?.img && <img src={imgSrc(ex)} alt="" />}</div>
          <div>{t('Proposed image')}<ArtPicture item={item} /></div>
        </div>
        <div className="row"><Button onClick={() => decide(item.id, 'approve')}>{t('Approve')}</Button>
          <Button onClick={() => decide(item.id, 'reject')}>{t('Decline')}</Button></div>
      </div>
    })}
  </div>
}

export function ArtSettings() {
  const [cfg, setCfg] = useState(null)
  const [busy, setBusy] = useState(false)
  const [sample, setSample] = useState(null)
  const toast = useUI(s => s.toast)
  const ctl = useRef(null)
  useEffect(() => {
    api('/api/admin/illustrations').then(setCfg).catch(() => {})
    return () => ctl.current?.abort()
  }, [])
  if (!cfg) return null
  const save = async test => {
    setBusy(true)
    try {
      const saved = await artPost('admin/illustrations', cfg)
      setCfg(saved)
      if (test) {
        ctl.current = new AbortController()
        setSample(null)
        const result = await generateIllustration(techniquePrompt({ n: 'Bodyweight squat', bp: 'legs' }), ctl.current.signal)
        if (!ctl.current.signal.aborted) setSample(result)
      } else toast(t('Saved'))
    } catch (e) { if (!ctl.current?.signal.aborted) toast(artError(e)) }
    finally { setBusy(false) }
  }
  return <div className="card training-fields">
    <h2>{t('Exercise illustrations')}</h2>
    <div className="row between">{t('Create with AI')}<Switch checked={cfg.enabled} onChange={enabled => setCfg({ ...cfg, enabled })} /></div>
    <select aria-label={t('Provider')} className="input" value={cfg.provider} onChange={e => setCfg({ ...cfg, provider: e.target.value })}>
      <option value="compatible">LocalAI</option><option value="gemini">Gemini</option>
    </select>
    <label>{t('Image model')}<input className="input" value={cfg.model} maxLength={128} onChange={e => setCfg({ ...cfg, model: e.target.value })} /></label>
    <label>{t('Images per person per day')}<input className="input" type="number" min="1" max="100" value={cfg.daily} onChange={e => setCfg({ ...cfg, daily: Number(e.target.value) })} /></label>
    <Button disabled={busy} onClick={() => save(false)}>{t('Save')}</Button>
    <Button disabled={!cfg.enabled || busy} onClick={() => save(true)}>{t('Save and test generation')}</Button>
    {sample && <img className="training-image" src={dataUrl(sample)} alt={t('Created with AI')} />}
  </div>
}
