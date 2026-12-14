import { expect, test, type Page } from '@playwright/test'
import { blockPlaceSearch, mockPlan, openTab, planTrip, shot } from './helpers'

type Leg = { mode: string; coordinates: [number, number][]; steps: { instruction: string }[]; distance: number; from: string; to: string }
type Route = { id: string; legs: Leg[] }
type Plan = { recommendedId: string; alternatives: Route[] }

const recommended = (plan: Plan) => plan.alternatives.find(route => route.id === plan.recommendedId)!
const card = (page: Page) => page.locator('.route-card').first()

test.describe('journey planning', () => {
  test.beforeEach(async ({ page }) => { await blockPlaceSearch(page) })

  test('Tampines Mall → MacPherson CC: walk, DTL with stations and codes, walk @mobile', async ({ page }, testInfo) => {
    const plan = await mockPlan(page, 'plan-tampines-macpherson.json') as Plan
    const route = recommended(plan)
    const walks = route.legs.filter(leg => leg.mode === 'Walk')
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')

    const first = card(page)
    await expect(first.locator('.route-line-strip .line-badge').first()).toHaveText('DT')
    await expect(first.locator('.mrt-leg-card').first().locator('.line-badge')).toContainText('Downtown Line')
    const mrt = first.locator('.mrt-leg-card').first()
    await expect(mrt).toContainText('Board at Tampines')
    await expect(mrt).toContainText('DT32')
    await expect(mrt).toContainText('towards Bukit Panjang')
    await expect(mrt).toContainText('Alight at Mattar')
    await expect(mrt).toContainText('DT25')
    await mrt.locator('.mrt-stops-toggle').click()
    await expect(mrt.locator('.mrt-station-list li')).toHaveCount(8)
    await expect(mrt.locator('.mrt-station-list')).toContainText('DT26')

    // OSM walking geometry and turn steps are rendered as returned, never regenerated.
    await expect(first.locator('path.route-line-walk')).toHaveCount(walks.length)
    await expect(first.locator('.walk-leg-panel')).toHaveCount(walks.length)
    await expect(first.locator('.walk-progress-label').first()).toContainText(`Step 1 of ${walks[0].steps.length}`)
    await expect(first.locator('.walk-progress-label').nth(1)).toContainText(`Step 1 of ${walks[1].steps.length}`)
    await expect(first.locator('.walk-leg-head').first()).toContainText(`${walks[0].distance} m`)
    await shot(page, `journey-tampines-macpherson-${testInfo.project.name}`, true)

    // Segment focus keeps only the selected walk on the map.
    await first.getByRole('button', { name: `Focus on ${walks[1].from} to ${walks[1].to}` }).click()
    await expect(first.locator('path.route-line-walk')).toHaveCount(1)
    await expect(first.locator('path.route-line-mrt')).toHaveCount(0)
    await first.getByRole('button', { name: 'Full trip' }).click()
    await expect(first.locator('path.route-line-walk')).toHaveCount(walks.length)
  })

  test('DTL → EWL interchange is explained with codes, colours and direction', async ({ page }) => {
    await mockPlan(page, 'plan-dtl-ewl.json')
    await page.goto('/')
    await planTrip(page, 'Bendemeer MRT', 'Lavender MRT')
    const first = card(page)
    const change = first.locator('.interchange-card').first()
    await expect(change).toContainText('Change trains at Bugis')
    await expect(change.locator('.line-badge').first()).toContainText('DT14')
    await expect(change.locator('.line-badge').nth(1)).toContainText('EW12')
    await expect(change).toContainText('towards Pasir Ris')
    await expect(change).toContainText('not verified')
    await expect(change.locator('.line-badge').nth(1)).toHaveCSS('background-color', 'rgb(0, 150, 69)')
    await expect(first.locator('.mrt-leg-card').first()).toHaveCSS('border-left-color', 'rgb(0, 94, 196)')
    await shot(page, 'journey-dtl-ewl-interchange-desktop', true)
  })

  test('multiple MRT changes are listed in order', async ({ page }) => {
    await mockPlan(page, 'plan-multi-change.json')
    await page.goto('/')
    await planTrip(page, 'Bukit Panjang MRT', 'Changi Airport MRT')
    const first = card(page)
    const changes = first.locator('.interchange-card')
    await expect(changes).toHaveCount(2)
    await expect(changes.nth(0)).toContainText('Change trains at Bugis')
    await expect(changes.nth(1)).toContainText('Change trains at Tanah Merah')
    await expect(changes.nth(1)).toContainText('East-West Line (Changi Airport branch)')
    await expect(changes.nth(1)).toContainText('towards Changi Airport')
    const strip = first.locator('.route-line-strip .line-badge')
    await expect(strip).toHaveCount(3)
    await expect(strip.nth(0)).toHaveText('DT')
    await expect(strip.nth(1)).toHaveText('EW')
    await expect(strip.nth(2)).toHaveText('CG')
    await expect(page.locator('.route-card')).toHaveCount(2)
  })

  test('step-by-step navigator: next, previous, all directions, manual progression', async ({ page }) => {
    const plan = await mockPlan(page, 'plan-tampines-macpherson.json') as Plan
    const steps = recommended(plan).legs[0].steps
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const nav = card(page).locator('.walk-navigator').first()
    await expect(nav.locator('.walk-instruction')).toHaveText(steps[0].instruction)
    await expect(nav.locator('.walk-prev')).toBeDisabled()
    await expect(nav.locator('.walk-gps-note')).toContainText('does not assume you have completed a step')
    await nav.locator('.walk-next').click()
    await expect(nav.locator('.walk-progress-label')).toContainText(`Step 2 of ${steps.length}`)
    await expect(nav.locator('.walk-instruction')).toHaveText(steps[1].instruction)
    await nav.locator('.walk-prev').click()
    await expect(nav.locator('.walk-progress-label')).toContainText(`Step 1 of ${steps.length}`)
    await nav.getByRole('button', { name: 'View all directions' }).click()
    await expect(nav.locator('.walk-all-steps li')).toHaveCount(steps.length)
    await nav.locator('.walk-all-steps li').nth(steps.length - 1).getByRole('button').click()
    await expect(nav.locator('.walk-next')).toBeDisabled()
    await expect(nav.locator('.walk-progress')).toHaveAttribute('aria-valuenow', String(steps.length))
    await expect(nav.getByRole('button', { name: 'Return to full route' })).toBeVisible()
  })

  test('each qualifying route explains why it fits the walking limits', async ({ page }) => {
    await mockPlan(page, 'plan-tampines-macpherson.json')
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const why = card(page).locator('.route-why')
    await expect(why).toHaveAttribute('open', '')
    await expect(why).toContainText('Longest single walk 591 m is within your 700 m limit')
    await expect(why).toContainText('Total walking 940 m is within your 1200 m limit')
    await expect(card(page).locator('.route-stats')).toContainText('Fare not available')
  })
})

test.describe('live backend smoke', () => {
  test('Tampines Mall → MacPherson CC through the real OSM foot router', async ({ page }) => {
    test.slow()
    await blockPlaceSearch(page)
    await page.goto('/')
    await openTab(page, 'My needs')
    await page.locator('.profile-card input[type=range]').nth(0).fill('700')
    await page.locator('.profile-card input[type=range]').nth(1).fill('1200')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    const first = card(page)
    await expect(first).toContainText('Tampines', { timeout: 60_000 })
    await expect(first.locator('.mrt-leg-card').first()).toContainText('DT32')
    await expect(first.locator('.mrt-leg-card').first()).toContainText('DT25')
    await expect(first.locator('path.route-line-walk')).toHaveCount(2)
  })

  test('default limits reject the trip and say which walk is too long', async ({ page }) => {
    test.slow()
    await blockPlaceSearch(page)
    await page.goto('/')
    await planTrip(page, 'Tampines Mall', 'MacPherson Community Club')
    await expect(page.locator('.routes')).toContainText(/longest|walk/i, { timeout: 60_000 })
    await expect(page.locator('.route-rejected').first()).toContainText(/m/)
  })
})
