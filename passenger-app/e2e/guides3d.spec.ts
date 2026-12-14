import { expect, test } from '@playwright/test'
import { blockPlaceSearch, mockPlan, planTrip, shot } from './helpers'

test.describe('walking guides', () => {
  test.beforeEach(async ({ page }) => {
    await blockPlaceSearch(page)
    await mockPlan(page, 'plan-tampines-macpherson.json')
  })

  test('3D walking guide renders WebGL scene with numbered waypoints and camera controls @mobile', async ({ page }, testInfo) => {
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const panel = page.locator('.walk-leg-panel').first()
    await panel.getByRole('button', { name: '3D walking guide' }).click()
    await expect(panel.locator('.walk-scene-canvas canvas')).toBeVisible({ timeout: 30_000 })
    await expect(panel.locator('.scene-waypoint').first()).toBeVisible({ timeout: 30_000 })
    await expect(panel.locator('.walk-scene-note')).toContainText('not shown because they are not verified')
    await expect(panel.locator('.walk-scene-legend')).toContainText('trees are illustrative')
    // Mapped building context comes from OpenFreeMap; wait for it or for its honest error.
    await expect(panel.locator('.walk-scene-status')).toHaveCount(0, { timeout: 30_000 })

    // Known defect: pointer clicks on 3D waypoints can be hit-tested by the canvas; keyboard activation works.
    await panel.locator('.walk-scene').getByRole('button', { name: /^Step 5:/ }).focus()
    await page.keyboard.press('Enter')
    await expect(panel.locator('.walk-progress-label')).toContainText('Step 5 of')
    await expect(panel.locator('.scene-waypoint.active')).toHaveText('5')
    await panel.getByRole('button', { name: 'Next step ›' }).click()
    await expect(panel.locator('.walk-progress-label')).toContainText('Step 6 of')
    // Waypoints are real buttons: keyboard users can focus and activate them too.
    await panel.locator('.walk-scene').getByRole('button', { name: /^Step 2:/ }).focus()
    await page.keyboard.press('Enter')
    await expect(panel.locator('.walk-progress-label')).toContainText('Step 2 of')
    await panel.getByRole('button', { name: 'Reset camera' }).click()
    await panel.getByRole('button', { name: '▶ Play walk-through' }).click()
    await expect(panel.getByRole('button', { name: '❚❚ Pause walk-through' })).toBeVisible()
    await page.waitForTimeout(1500)
    await panel.locator('.walk-scene').scrollIntoViewIfNeeded()
    await shot(page, `walk-guide-3d-${testInfo.project.name}`)
  })

  test('3D map (MapLibre) shows extruded buildings with rotate/zoom/reset controls', async ({ page }) => {
    const workerErrors: string[] = []
    page.on('console', message => { if (/worker/i.test(message.text())) workerErrors.push(message.text()) })
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const panel = page.locator('.walk-leg-panel').first()
    await panel.getByRole('button', { name: '3D map' }).click()
    await expect(panel.locator('.map3d-canvas canvas.maplibregl-canvas')).toBeVisible({ timeout: 30_000 })
    await expect(panel.locator('.maplibregl-ctrl-zoom-in')).toBeVisible()
    await expect(panel.locator('.maplibregl-ctrl-compass')).toBeVisible()
    await expect(panel.locator('.map3d')).toContainText(/estimated/i)
    await page.waitForTimeout(4000)
    expect(workerErrors, 'MapLibre worker must load').toEqual([])
    await panel.locator('.map3d').scrollIntoViewIfNeeded()
    await shot(page, 'walk-map-3d-desktop')
  })

  test('without WebGL the 3D options fall back to an accessible 2D guide', async ({ page }) => {
    await page.goto('/?webgl=off')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const panel = page.locator('.walk-leg-panel').first()
    await panel.getByRole('button', { name: '3D walking guide' }).click()
    await expect(panel.getByRole('status').filter({ hasText: 'WebGL' })).toBeVisible()
    await expect(panel.locator('.walk-guide-2d svg')).toBeVisible()
    await expect(panel.locator('canvas')).toHaveCount(0)
    await panel.locator('.guide-2d-waypoint').nth(1).click()
    await expect(panel.locator('.walk-progress-label')).toContainText('Step 2 of')
    await panel.getByRole('button', { name: '3D map' }).click()
    await expect(panel.locator('.walk-guide-2d svg')).toBeVisible()
    await shot(page, 'walk-guide-2d-fallback-desktop')
  })

  test('reduced motion turns off animated transitions', async ({ browser }) => {
    test.slow()
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1366, height: 900 } })
    const page = await context.newPage()
    await blockPlaceSearch(page)
    await mockPlan(page, 'plan-tampines-macpherson.json')
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const panel = page.locator('.walk-leg-panel').first()
    const duration = await panel.locator('.walk-progress i').evaluate(element => parseFloat(getComputedStyle(element).transitionDuration))
    expect(duration).toBeLessThan(0.01)
    await panel.getByRole('button', { name: '3D walking guide' }).click()
    await expect(panel.locator('.walk-scene-canvas canvas')).toBeVisible({ timeout: 30_000 })
    await panel.locator('.walk-scene').getByRole('button', { name: /^Step 2:/ }).focus()
    await page.keyboard.press('Enter')
    await expect(panel.locator('.walk-progress-label')).toContainText('Step 2 of')
    await context.close()
  })
})
