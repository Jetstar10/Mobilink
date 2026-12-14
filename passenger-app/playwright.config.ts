import { defineConfig, devices } from '@playwright/test'
import os from 'node:os'
import path from 'node:path'

/**
 * End-to-end tests run against their own servers so the developer's apps on
 * 8000 / 5173 / 5174 are never touched:
 *   backend   http://127.0.0.1:8001  (temporary MOBILINK_DATA_DIR)
 *   passenger http://127.0.0.1:5175
 *   admin     http://127.0.0.1:5176
 */
const API = 'http://127.0.0.1:8001'
const dataDir = path.join(os.tmpdir(), 'mobilink-e2e-data')

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '../validation/playwright-results.json' }]],
  outputDir: '../validation/playwright-artifacts',
  use: {
    baseURL: 'http://127.0.0.1:5175',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } }, grep: /@mobile/ },
  ],
  webServer: [
    {
      command: 'python -m uvicorn main:app --port 8001 --host 127.0.0.1',
      cwd: '../backend',
      url: `${API}/api/health`,
      reuseExistingServer: true,
      timeout: 60_000,
      env: { MOBILINK_DATA_DIR: dataDir },
    },
    {
      command: 'npx vite --port 5175 --strictPort --host 127.0.0.1 --bypass-lock',
      url: 'http://127.0.0.1:5175',
      reuseExistingServer: true,
      timeout: 60_000,
      env: { VITE_API_URL: API },
    },
    {
      command: 'npx vite --port 5176 --strictPort --host 127.0.0.1 --bypass-lock',
      cwd: '../admin-dashboard',
      url: 'http://127.0.0.1:5176',
      reuseExistingServer: true,
      timeout: 60_000,
      env: { VITE_API_URL: API },
    },
  ],
})
