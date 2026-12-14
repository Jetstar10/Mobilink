import { expect, test } from '@playwright/test'
import { TAMPINES_MALL, blockPlaceSearch, denyGeolocation, geoState, instrumentGeolocation, openTab, shot } from './helpers'

test.describe('live location', () => {
  test.beforeEach(async ({ page, context }) => {
    await blockPlaceSearch(page)
    await context.grantPermissions(['geolocation'])
  })

  test('high-accuracy fix shows accuracy, circle, timestamp and fills the start @mobile', async ({ page, context }, testInfo) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 15 })
    await instrumentGeolocation(page)
    await page.goto('/')
    await openTab(page, 'Map')
    await expect(page.getByTestId('location-badge')).toContainText('Location not shared')
    await page.locator('.location-control').getByRole('button', { name: 'Use my location' }).click()

    const accuracy = page.getByTestId('location-accuracy')
    await expect(accuracy).toContainText('Accurate location')
    await expect(accuracy).toContainText('about 15 m')
    await expect(accuracy).toContainText(/updated \d{1,2}:\d{2}/i)
    await expect(page.locator('path.accuracy-circle')).toHaveCount(1)
    await expect(page.locator('path.live-location-dot')).toHaveCount(1)

    const geo = await geoState(page)
    expect(geo.active).toBe(1)
    expect(geo.options[0]).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 })
    await shot(page, `location-accurate-${testInfo.project.name}`)

    await openTab(page, 'Plan trip')
    await expect(page.getByLabel('Starting point')).toHaveValue('My location')
    await expect(page.getByTestId('origin-note')).toContainText('accurate to about 15 m')
  })

  test('poor fix (300 m) is not used automatically and asks for confirmation', async ({ page, context }) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 300 })
    await page.goto('/')
    await openTab(page, 'Plan trip')
    await page.getByRole('button', { name: '⌖ Use my location' }).click()

    const prompt = page.locator('.poor-fix-prompt')
    await expect(prompt).toContainText('up to 300 m away')
    await expect(page.getByLabel('Starting point')).toHaveValue('')
    await page.getByRole('button', { name: 'Compare route options' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Still waiting for your location' })).toBeVisible()

    await openTab(page, 'Map')
    await expect(page.getByTestId('location-accuracy')).toContainText('Poor location accuracy')
    await expect(page.locator('.location-quality-note')).toContainText('up to 300 m away')
    await shot(page, 'location-poor-desktop')

    await openTab(page, 'Plan trip')
    await prompt.getByRole('button', { name: 'Use it anyway' }).click()
    await expect(page.getByLabel('Starting point')).toHaveValue('My approximate location')
    await expect(page.getByTestId('origin-note')).toContainText('confirmed')
  })

  test('stop sharing removes marker, circle, nearby list and the auto-filled start', async ({ page, context }) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 20 })
    await instrumentGeolocation(page)
    await page.goto('/')
    await openTab(page, 'Map')
    const control = page.locator('.location-control')

    for (let round = 0; round < 3; round += 1) {
      await control.getByRole('button', { name: 'Use my location' }).click()
      await expect(page.locator('path.live-location-dot')).toHaveCount(1)
      await expect(page.locator('.nearby-widget')).toBeVisible()
      expect((await geoState(page)).active).toBe(1)
      await control.getByRole('button', { name: 'Stop sharing' }).click()
      await expect(page.locator('path.live-location-dot')).toHaveCount(0)
      await expect(page.locator('path.accuracy-circle')).toHaveCount(0)
      await expect(page.locator('.nearby-widget')).toHaveCount(0)
      await expect(page.getByTestId('location-badge')).toContainText('Location not shared')
      await expect(control).toContainText('Location not shared')
      expect((await geoState(page)).active).toBe(0)
    }
    expect((await geoState(page)).calls).toBe(3)

    // A late callback from a stopped watcher must not bring the position back.
    await page.evaluate(() => {
      const state = (window as unknown as { __geo: { callbacks: PositionCallback[] } }).__geo
      const late = { coords: { latitude: 1.3, longitude: 103.9, accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() } as unknown as GeolocationPosition
      state.callbacks.forEach(callback => callback(late))
    })
    await page.waitForTimeout(300)
    await expect(page.locator('path.live-location-dot')).toHaveCount(0)

    await openTab(page, 'Plan trip')
    await expect(page.getByLabel('Starting point')).toHaveValue('')
    await expect(page.getByTestId('origin-note')).toContainText('Location not shared')
  })

  test('switching tabs while sharing keeps a single watcher', async ({ page, context }) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 20 })
    await instrumentGeolocation(page)
    await page.goto('/')
    await openTab(page, 'Map')
    await page.locator('.location-control').getByRole('button', { name: 'Use my location' }).click()
    await expect(page.locator('path.live-location-dot')).toHaveCount(1)
    for (const tab of ['Home', 'Plan trip', 'Map', 'Report issue', 'Map'] as const) await openTab(page, tab)
    await page.getByRole('button', { name: 'Centre map on my location' }).click()
    expect((await geoState(page)).active).toBe(1)
    expect((await geoState(page)).calls).toBe(1)
  })

  test('a typed starting point is never replaced by GPS and survives stop sharing', async ({ page, context }) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 10 })
    await page.goto('/')
    await openTab(page, 'Plan trip')
    const start = page.getByLabel('Starting point')
    await start.fill('MacPherson CC')
    await page.getByLabel('Destination').fill('Bugis')
    await page.getByRole('button', { name: '⌖ Use my location' }).click()
    await openTab(page, 'Map')
    await expect(page.getByTestId('location-accuracy')).toContainText('Accurate location')
    await openTab(page, 'Plan trip')
    await expect(start).toHaveValue('MacPherson CC')
    await page.getByRole('button', { name: 'Stop sharing location' }).click()
    await expect(start).toHaveValue('MacPherson CC')
    await expect(page.getByLabel('Destination')).toHaveValue('Bugis')
  })

  test('confirmed GPS start is kept when the device moves', async ({ page, context }) => {
    await context.setGeolocation({ ...TAMPINES_MALL, accuracy: 12 })
    await page.goto('/')
    await openTab(page, 'Map')
    await page.locator('.location-control').getByRole('button', { name: 'Use my location' }).click()
    await page.getByRole('button', { name: 'Use this location as my starting point' }).click()
    await context.setGeolocation({ latitude: 1.3, longitude: 103.85, accuracy: 12 })
    await page.waitForTimeout(1500)
    await page.locator('.location-control').getByRole('button', { name: 'Stop sharing' }).click()
    await openTab(page, 'Plan trip')
    await expect(page.getByLabel('Starting point')).toHaveValue('My location')
    await expect(page.getByTestId('origin-note')).toContainText('confirmed')
  })

  test('permission denied explains what to do instead', async ({ page }) => {
    await denyGeolocation(page)
    await page.goto('/')
    await openTab(page, 'Map')
    await page.locator('.location-control').getByRole('button', { name: 'Use my location' }).click()
    await expect(page.locator('.location-error')).toContainText('Location permission was not granted')
    await expect(page.locator('path.live-location-dot')).toHaveCount(0)
    await expect(page.locator('.location-control').getByRole('button', { name: 'Use my location' })).toBeVisible()
  })

  test('start marker can be placed by picking on the map', async ({ page }) => {
    await page.goto('/')
    await openTab(page, 'Map')
    await page.getByRole('button', { name: 'Pick start' }).click()
    const map = page.locator('.leaflet-map')
    await map.scrollIntoViewIfNeeded()
    const box = await map.boundingBox()
    if (!box) throw new Error('map not visible')
    // A spot near the top-left of the visible map, clear of the fixed bottom navigation.
    await map.click({ position: { x: Math.round(box.width * 0.55), y: 140 } })
    await page.getByRole('button', { name: 'Use as start' }).click()
    await expect(page.getByLabel('Starting point')).not.toHaveValue('')
    await expect(page.getByTestId('origin-note')).toContainText('Chosen on the map')
    await openTab(page, 'Map')
    await expect(page.locator('.start-marker')).toHaveCount(1)
  })
})
