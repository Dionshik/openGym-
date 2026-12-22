import { useEffect, useRef, useState } from 'react'
import { t, dateLocale } from '../lib/i18n.js'
import { useUI } from '../store/useUI.js'
import { useStore } from '../store/useStore.js'
import { barcodeOf } from '../lib/food-search.js'
import { webScanner, scanCode } from '../lib/scan.js'
import { MOBILE } from '../lib/mobile.js'
import CameraScan from './CameraScan.jsx'
import Icon from './Icon.jsx'

export function FoodScanner({ found }) {
  const toast = useUI(s => s.toast)
  const open = useUI(s => s.openSheet)
  const scan = async () => {
    const read = code => {
      const digits = barcodeOf(code?.value)
      if (digits) found(digits)
      else toast(t('No code found in that image'))
    }
    try {
      if (await webScanner()) {
        open(close => <CameraScan onCancel={close} onFound={code => { close(); read(code) }}
          importPhoto onImportError={toast} hint={t('Point the camera at the barcode')} />)
      } else {
        const code = await scanCode()
        if (code) read(code)
      }
    } catch { toast(t('Camera access was denied. Allow it in your browser and try again.')) }
  }
  return <button type="button" className="iconbtn" aria-label={t('Scan barcode')} onClick={scan}><Icon name="barcode" /></button>
}

// Dictation fills editable text. Only the separate Send action contacts the Coach.
export function Dictate({ onText, disabled = false }) {
  const active = useRef(null)
  const [listening, setListening] = useState(false)
  const toast = useUI(s => s.toast)
  const uid = useStore(s => s.user?.id)
  const fallback = () => toast(t('Use the microphone on your keyboard to dictate.'))
  useEffect(() => {
    setListening(false)
    return () => {
      const speech = active.current
      active.current = null
      speech?.abort()
    }
  }, [uid, disabled])
  const toggle = () => {
    if (active.current) { active.current.stop(); return }
    // The native shells have no speech-recognition permissions. Their keyboards
    // can still dictate into the same inputs.
    if (MOBILE) return fallback()
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Recognition) return fallback()
    try {
      const speech = new Recognition()
      speech.lang = dateLocale().split('-u-')[0]
      speech.interimResults = false
      speech.onresult = e => {
        if (active.current !== speech || useStore.getState().user?.id !== uid) return
        const text = Array.from(e.results).map(r => r[0].transcript).join(' ').trim()
        if (text) onText(text)
      }
      speech.onerror = () => { if (active.current === speech) fallback() }
      speech.onend = () => {
        if (active.current === speech) { active.current = null; setListening(false) }
      }
      active.current = speech
      speech.start()
      setListening(true)
    } catch { active.current = null; setListening(false); fallback() }
  }
  return <button type="button" disabled={disabled} className={'iconbtn nt-mic' + (listening ? ' listening' : '')}
    aria-label={listening ? t('Stop') : t('Voice input')} aria-pressed={listening} onClick={toggle}>
    <Icon name="mic" />
  </button>
}
