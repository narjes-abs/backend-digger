/** What the assistant may ask the console to do (navigate, highlight, scroll): validation and the chip text under an answer. */
import { CONSOLE_MAP, findMapTarget, routeLabel } from './console-map'
import type { ConsoleMap } from './console-map'
import { isInternalHref, TARGET_ID } from './markdown'

export interface UiAction { action: 'navigate' | 'highlight' | 'scroll'; route?: string; target?: string; label?: string }

/** Accepts only well-formed actions: in-app /dev routes and kebab-case target ids. Anything else is dropped. */
export function validateUiAction(raw: { action?: string; route?: string; target?: string; label?: string }): UiAction | null {
  const action = raw.action
  if (action !== 'navigate' && action !== 'highlight' && action !== 'scroll') return null
  const route = typeof raw.route === 'string' && raw.route ? raw.route.slice(0, 300) : undefined
  const target = typeof raw.target === 'string' && raw.target ? raw.target : undefined
  if (route && !isInternalHref(route)) return null
  if (target && !TARGET_ID.test(target)) return null
  if (action === 'navigate' && !route) return null
  if (action !== 'navigate' && !target) return null
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : undefined
  return { action, route, target, label }
}

export function describePending(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  if (a.action === 'navigate') return describeUiAction(a, map)
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  return `Looking for ${what}...`
}

/** The chip text when the element never showed up. */
export function describeMissing(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  return `Could not find ${what} on this page`
}

/** The chip text under an answer: "Went to Evaluation › Compare (A/B) · highlighted Faithfulness". */
export function describeUiAction(a: UiAction, map: ConsoleMap = CONSOLE_MAP): string {
  const what = a.label ?? (a.target ? findMapTarget(a.target, map)?.label : undefined) ?? a.target
  const where = a.route ? (routeLabel(a.route, map) ?? a.route) : undefined
  const parts: string[] = []
  if (where) parts.push(`Went to ${where}`)
  if (a.action === 'highlight' && what) parts.push(where ? `highlighted ${what}` : `Highlighted ${what}`)
  if (a.action === 'scroll' && what) parts.push(where ? `scrolled to ${what}` : `Scrolled to ${what}`)
  return parts.join(' · ')
}
