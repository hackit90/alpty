// Language is a UI preference only. It must never change host names, PTY data,
// credentials, server prompts or the values used by the native API.
export type Language = 'en' | 'de'
const key = 'alpty.language'
function initialLanguage(): Language {
  try {
    return typeof window !== 'undefined' && JSON.parse(window.localStorage.getItem(key) || 'null') === 'de'
      ? 'de'
      : 'en'
  } catch {
    return 'en'
  }
}
let current = initialLanguage()
const listeners = new Set<() => void>()
export function language(): Language {
  return current
}
export function subscribeLanguage(refresh: () => void) {
  listeners.add(refresh)
  return () => {
    listeners.delete(refresh)
  }
}
export function setLanguage(next: Language) {
  if (next === current) return
  current = next
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, JSON.stringify(next))
  } catch {
    /* Keep the current selection even if storage is unavailable. */
  }
  listeners.forEach((refresh) => refresh())
}
export function t(english: string, german: string) {
  return current === 'de' ? german : english
}

// Validation messages can stay visible across a language switch.
export function uiError(english: string, german: string) {
  const error = new Error(t(english, german))
  error.toString = () => t(english, german)
  return error
}
