import { api } from './live'

const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const installed = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
/** iPhone and iPad allow web notifications only from the Home Screen. */
export const needsHomeScreen = apple && !installed
export const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

async function current() {
  const worker = await navigator.serviceWorker.getRegistration()
  return worker?.pushManager.getSubscription() ?? null
}

/** True when this phone gets notifications. It also ties them to whoever is signed in now. */
export async function notificationsOn(): Promise<boolean> {
  if (!supported || Notification.permission !== 'granted') return false
  const subscription = await current()
  if (!subscription) return false
  await api('POST', '/push', subscription.toJSON())
  return true
}

/** Call this straight from a tap: iPhone refuses to ask otherwise. */
export async function turnOn(key: string): Promise<'on' | 'refused'> {
  if ((await Notification.requestPermission()) !== 'granted') return 'refused'
  await navigator.serviceWorker.register('/sw.js')
  const worker = await navigator.serviceWorker.ready
  // An older subscription may belong to a different site key, which the browser would reject.
  await (await worker.pushManager.getSubscription())?.unsubscribe()
  const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await api('POST', '/push', subscription.toJSON())
  return 'on'
}

export async function turnOff() {
  if (supported) await (await current())?.unsubscribe()
}
