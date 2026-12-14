import { expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const API = 'http://127.0.0.1:8001'
export const ADMIN_URL = 'http://127.0.0.1:5176'
const here = path.dirname(fileURLToPath(import.meta.url))
export const SCREENSHOT_DIR = path.resolve(here, '../../validation/screenshots')

export const TAMPINES_MALL = { latitude: 1.35252, longitude: 103.94468 }

export function fixture(name: string) {
  return JSON.parse(fs.readFileSync(path.join(here, 'fixtures', name), 'utf-8'))
}

/** Keep tests deterministic: no Photon place-search traffic. */
export async function blockPlaceSearch(page: Page) {
  await page.route('**/photon.komoot.io/**', route => route.fulfill({ json: { type: 'FeatureCollection', features: [] } }))
}

/** Instrument the Geolocation API to count active watchers and keep the success callbacks. */
export async function instrumentGeolocation(page: Page) {
  await page.addInitScript(() => {
    const geo = navigator.geolocation
    const originalWatch = geo.watchPosition.bind(geo)
    const originalClear = geo.clearWatch.bind(geo)
    const state = { active: [] as number[], calls: 0, callbacks: [] as PositionCallback[], options: [] as (PositionOptions | undefined)[] }
    ;(window as unknown as { __geo: typeof state }).__geo = state
    geo.watchPosition = (success, error, options) => {
      const id = originalWatch(success, error, options)
      state.active.push(id)
      state.calls += 1
      state.callbacks.push(success)
      state.options.push(options)
      return id
    }
    geo.clearWatch = id => {
      state.active = state.active.filter(item => item !== id)
      originalClear(id)
    }
  })
}

/** Simulate a browser that refuses location permission. */
export async function denyGeolocation(page: Page) {
  await page.addInitScript(() => {
    navigator.geolocation.watchPosition = (_success, error) => {
      window.setTimeout(() => error?.({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError), 50)
      return 4242
    }
    navigator.geolocation.clearWatch = () => {}
  })
}

export async function geoState(page: Page) {
  return page.evaluate(() => {
    const state = (window as unknown as { __geo: { active: number[]; calls: number; options: (PositionOptions | undefined)[] } }).__geo
    return { active: state.active.length, calls: state.calls, options: state.options }
  })
}

export async function openTab(page: Page, label: 'Home' | 'Plan trip' | 'Map' | 'Report issue' | 'My needs') {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: label }).click()
}

export async function mockPlan(page: Page, name: string) {
  const body = fixture(name)
  await page.route('**/api/journey/plan', route => route.fulfill({ json: body }))
  return body
}

export async function planTrip(page: Page, origin: string, destination: string) {
  await openTab(page, 'Plan trip')
  await page.getByLabel('Starting point').fill(origin)
  await page.getByLabel('Destination').fill(destination)
  await page.getByRole('button', { name: 'Compare route options' }).click()
  await expect(page.getByRole('heading', { name: 'Trip options for you' })).toBeVisible()
}

export async function apiPost(page: Page, pathName: string, body?: unknown) {
  const response = await page.request.post(`${API}${pathName}`, body === undefined ? {} : { data: body })
  expect(response.ok(), `${pathName} → ${response.status()}`).toBeTruthy()
  return response.json()
}

export async function shot(page: Page, name: string, fullPage = false) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}.png`), fullPage })
}
