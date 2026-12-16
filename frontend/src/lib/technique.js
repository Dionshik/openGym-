import { api } from './api.js'
import { CATALOGUE, searchExercises } from './exercises.ts'

export function techniquePrompt(ex) {
  const v = ex.variant || {}
  return [
    'Create a professional fitness exercise instruction illustration.',
    'Exercise: ' + ex.n, 'Equipment: ' + (ex.eq || 'body weight'),
    'Primary muscles: ' + (ex.primaries?.join(', ') || ex.tg || ex.bp || ''),
    'Grip: ' + [v.grip, v.width].filter(Boolean).join(', '),
    'Body position: ' + [v.position, v.angle].filter(Boolean).join(', '),
    'Movement description: ' + (ex.desc || ''),
    'Show two side-by-side panels. Left: correct starting position. Right: correct finishing position.',
    'Use the same adult athletic model in sportswear, the same equipment, camera angle and proportions.',
    'Clean anatomical fitness manual style. Neutral light background.',
    'Clearly visible joints, grip and equipment. Highlight the primary working muscles in red.',
    'Show the complete body and machine. No text, labels, logos or watermarks.'
  ].join('\n')
}

export function relatedImages(ex, query) {
  const choices = query ? searchExercises(CATALOGUE, query) : CATALOGUE
  const score = e => (e.id === ex.parentId ? 100 : 0) + (e.tg === ex.tg ? 5 : 0) +
    (e.eq === ex.eq ? 4 : 0) + (e.bp === ex.bp ? 2 : 0)
  return choices.filter(e => e.id !== ex.id && (e.gif || e.img2))
    .sort((a, b) => score(b) - score(a)).slice(0, 12)
}

export const artPost = (path, body) => api('/api/' + path, { method: 'POST', body: JSON.stringify(body) })

export async function generateIllustration(prompt, signal) {
  const job = await artPost('illustrations/generate', { prompt })
  while (!signal.aborted) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (signal.aborted) break
    const r = await api('/api/illustrations/job?id=' + encodeURIComponent(job.id), { signal })
    if (r.error) throw new Error(r.error)
    if (r.result) return r.result
  }
  throw new Error('Cancelled')
}
