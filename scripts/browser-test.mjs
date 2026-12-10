import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createReadStream, existsSync } from 'node:fs'
import { stat, readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { chromium, devices, webkit } from 'playwright'
import { assertChartPaint, chartScreenshotInProgress } from './chart-paint-check.mjs'
import { auditCharts } from './chart-browser-checks.mjs'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'

const root = resolve('dist')
const fixture = await readFile('docs/nutrition-example-v1.json', 'utf8')
const mime = { js: 'text/javascript', css: 'text/css', html: 'text/html', png: 'image/png', svg: 'image/svg+xml', webmanifest: 'application/manifest+json', json: 'application/json', md: 'text/plain' }
let updateWorker = false
let freshPage = false
let freshHome = false
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  if (!pathname.startsWith('/vitatrack/')) { response.writeHead(404).end(); return }
  const file = resolve(root, pathname.slice('/vitatrack/'.length) || 'index.html')
  if (!file.startsWith(root + sep)) { response.writeHead(404).end(); return }
  try {
    const info = await stat(file)
    if (!info.isFile()) { response.writeHead(404).end(); return }
    if ((freshPage && file.endsWith('/open.html')) || (freshHome && file.endsWith('/index.html'))) {
      const html = (await readFile(file, 'utf8')).replace('</head>', '<meta name="test-fresh-page" content="network"></head>')
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(html)
      return
    }
    if (updateWorker && file.endsWith('/sw.js')) {
      const update = (await readFile(file, 'utf8')).replace(/vitatrack-static-[a-f0-9]+/, 'vitatrack-static-update-test')
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(update)
      return
    }
    response.writeHead(200, { 'Content-Type': mime[file.split('.').at(-1)] ?? 'application/octet-stream', 'Content-Length': info.size })
    createReadStream(file).pipe(response)
  } catch { response.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + server.address().port + '/vitatrack/'
const executablePath = process.env.VITATRACK_CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const testWebKit = process.argv.includes('--webkit-import')
let browser
try {
  browser = testWebKit ? await webkit.launch({ executablePath: process.env.VITATRACK_WEBKIT }) : await chromium.launch({ executablePath, args: ['--no-sandbox'] })
  const context = await browser.newContext({ ...devices['iPhone 14'], acceptDownloads: true, timezoneId: 'Asia/Manila' })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.clock.setFixedTime(new Date('2026-12-10T10:00:00+08:00'))
  const errors = []
  const externalRequests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() !== 'error') return
    // Playwright briefly injects a "body {}" stylesheet before WebKit screenshots.
    if (testWebKit && chartScreenshotInProgress.has(page) &&
      message.text().startsWith('Refused to apply a stylesheet because its hash, its nonce')) return
    errors.push(message.text())
  })
  page.on('request', request => {
    if (request.url().startsWith('http') && !request.url().startsWith(url)) externalRequests.push(request.url())
  })
  await page.goto(url)
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  freshHome = true
  await page.reload()
  assert.equal(await page.locator('meta[name="test-fresh-page"]').getAttribute('content'), 'network')
  freshHome = false
  const width = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, viewport: innerWidth }))
  assert.ok(width.doc <= width.viewport)
  const icon = await context.request.get(url + 'icon-192.png')
  assert.equal(icon.status(), 200)

  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
  await zip.add('apple_health_export/export.xml', new TextReader('<HealthData><Record type="HKQuantityTypeIdentifierStepCount" sourceName="Synthetic Watch" unit="count" value="1234" startDate="2026-12-10 08:00:00 +0800" endDate="2026-12-10 08:30:00 +0800"/></HealthData>'), { useWebWorkers: false })
  const payload = Buffer.from(await (await zip.close()).arrayBuffer())

  await context.setOffline(true)
  await page.reload()
  await page.getByRole('button', { name: 'Import Apple Health', exact: true }).click()
  await page.getByLabel('Apple Health export').setInputFiles({ name: 'synthetic.zip', mimeType: 'application/zip', buffer: payload })
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  const preview = page.getByText('1 candidates · 0 exact duplicates')
  const error = page.getByRole('alert')
  await preview.or(error).first().waitFor()
  if (await error.count()) assert.fail(await error.first().innerText())
  await preview.waitFor()
  await page.getByRole('button', { name: 'VitaTrack home', exact: true }).click()
  await page.getByRole('button', { name: 'Import Centre', exact: true }).click()
  await page.getByRole('button', { name: 'Resume pending import', exact: true }).click()
  await preview.waitFor()
  await page.evaluate(() => {
    window.appleSaveProgressShown = false
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll('[role=status]')) {
        const panel = node.closest('.import-progress')
        if (panel && getComputedStyle(panel).position === 'fixed' && /Saving on this device · \d+%/.test(node.textContent)) {
          window.appleSaveProgressShown = true
          observer.disconnect()
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await page.getByRole('button', { name: 'Confirm Apple Health import', exact: true }).click()
  await page.getByText('1 records saved · 0 duplicates skipped').waitFor()
  assert.equal(await page.evaluate(() => window.appleSaveProgressShown), true)
  await page.getByLabel('Apple Health export').setInputFiles({ name: 'synthetic.zip', mimeType: 'application/zip', buffer: payload })
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  await page.getByText('0 candidates · 1 exact duplicates').waitFor()
  await page.getByRole('button', { name: 'Cancel import', exact: true }).click()
  await page.getByText('Import cancelled.').waitFor()
  await context.setOffline(false)
  freshPage = true
  await page.goto(url + 'open.html')
  assert.equal(await page.locator('meta[name="test-fresh-page"]').getAttribute('content'), 'network')
  await page.getByText('Total energy burned', { exact: true }).waitFor()
  await page.locator('dt').filter({ hasText: /^Resting energy$/ }).waitFor()
  await page.getByText('How energy is counted', { exact: true }).click()
  await page.getByText('Workout calories are shown on the workout itself', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'Apple Health Data Quality', exact: true }).click()
  await page.getByRole('heading', { name: 'Apple Health Data Quality', exact: true }).waitFor()
  await page.getByText('Last successful Apple Health import', { exact: true }).waitFor()
  await page.getByText('Latest available measurement', { exact: true }).waitFor()
  const quality = page.getByRole('table', { name: 'Daily Apple Health measurements' })
  await quality.getByRole('row', { name: /^Steps/ }).getByText('1,234 count', { exact: false }).waitFor()
  await page.getByText('Compare with values in Apple Health', { exact: true }).click()
  await page.getByLabel('Steps (count)', { exact: true }).fill('1200')
  await page.getByText('VitaTrack minus Apple: 34 count', { exact: true }).waitFor()
  await page.getByRole('main').getByRole('button', { name: 'Import Centre', exact: true }).click()
  await page.getByText('1 saved · 0 skipped', { exact: false }).waitFor()
  await context.setOffline(true)
  await auditCharts(page)
  await page.getByRole('button', { name: 'Nutrition JSON', exact: true }).click()
  await page.getByLabel('Diary JSON', { exact: true }).fill(fixture)
  await page.getByRole('button', { name: 'Validate and preview', exact: true }).click()
  await page.getByText('1 days · 2 entries and deletions · 0 rejected').waitFor()
  await page.getByRole('button', { name: 'Confirm diary import', exact: true }).click()
  await page.getByText('2 diary changes saved.').waitFor()

  await page.getByRole('navigation').getByRole('button', { name: 'Nutrition', exact: true }).click()
  await page.getByLabel('Diary day', { exact: true }).fill('2026-12-10')
  await page.getByText('Boiled eggs', { exact: true }).waitFor()
  const chart = page.getByRole('figure', { name: /^Calories · recorded subtotal/ })
  await chart.getByText('No measurements in this period.').waitFor()
  await page.getByLabel('Complete days only').uncheck()
  await chart.locator('svg[data-chart-kind="bar"]').waitFor()
  await chart.getByRole('status').getByText('155 kcal', { exact: true }).waitFor()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Mark day complete', exact: true }).click()
  await chart.getByRole('status').getByText('Dec 10', { exact: true }).waitFor()
  await assertChartPaint(page, chart.locator('svg[data-chart-kind="bar"]'), '[data-chart-mark="bar"]')
  if (testWebKit) {
    assert.deepEqual(externalRequests, [])
    assert.deepEqual(errors, [])
    console.log('Passed WebKit iPhone viewport: offline ZIP import, populated and empty charts, missing and zero values, touch, date ranges, and both themes.')
  } else {
    await page.getByRole('button', { name: 'Log food', exact: true }).click()
    const form = page.getByRole('dialog', { name: 'Log food or drink', exact: true })
    await form.getByLabel('Name', { exact: true }).fill('Synthetic offline meal')
    await form.getByRole('button', { name: 'Save entry', exact: true }).click()
    await page.getByText('Synthetic offline meal', { exact: true }).waitFor()
    await page.getByRole('navigation').getByRole('button', { name: 'Quick log', exact: true }).click()
    await page.getByRole('dialog', { name: 'Quick log', exact: true }).getByRole('button', { name: 'Water', exact: true }).click()
    const water = page.getByRole('dialog', { name: 'Log plain water', exact: true })
    await water.getByLabel('Amount (mL)', { exact: true }).fill('125')
    await water.getByRole('button', { name: 'Save water log', exact: true }).click()
    await page.getByText(/125 mL · 0 kcal/).waitFor()

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByLabel('Theme', { exact: true }).selectOption('light')
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    await page.getByLabel('Text size', { exact: true }).selectOption('150')
    await page.waitForFunction(() => document.documentElement.dataset.text === '150')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.getByLabel('Text size', { exact: true }).selectOption('100')
    await page.getByRole('button', { name: 'Backup Centre', exact: true }).click()
    const password = 'synthetic browser passphrase'
    await page.getByLabel('Backup passphrase').fill(password)
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Create backup', exact: true }).click()])
    const encrypted = await readFile(await file.path())
    assert.ok(encrypted.length > 200)
    assert.equal(encrypted.includes(Buffer.from('Synthetic offline meal')), false)
    await page.getByText('Encrypted backup generated.', { exact: false }).waitFor()
    await page.getByLabel('Encrypted backup file').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/octet-stream', buffer: encrypted })
    await page.getByLabel('Backup passphrase').fill('synthetic wrong passphrase')
    await page.getByRole('button', { name: 'Verify and preview backup', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: 'Backup authentication failed' }).waitFor()
    await page.getByLabel('Backup passphrase').fill(password)
    await page.getByRole('button', { name: 'Verify and preview backup', exact: true }).click()
    await page.getByText('Backup authenticated and validated.', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Confirm merge', exact: true }).click()
    await page.getByText('0 records restored.', { exact: true }).waitFor()
    await page.getByLabel('Backup passphrase').fill(password)
    await page.getByRole('button', { name: 'Verify and preview backup', exact: true }).click()
    await page.getByLabel('Restore mode').selectOption('replace')
    await page.getByLabel('Type REPLACE').fill('REPLACE')
    await page.getByRole('button', { name: 'Confirm replace', exact: true }).click()
    await page.getByText(/^[1-9]\d* records restored\.$/).waitFor()
    await page.getByRole('button', { name: 'Preview snapshot', exact: true }).waitFor()

    await page.getByRole('navigation').getByRole('button', { name: 'Insights', exact: true }).click()
    await page.getByRole('button', { name: 'Reports', exact: true }).click()
    await page.getByLabel('From', { exact: true }).fill('2026-12-01')
    await page.getByLabel('Through', { exact: true }).fill('2026-12-10')
    await page.getByRole('cell', { name: '1,234 count', exact: true }).waitFor()
    page.once('dialog', dialog => dialog.accept())
    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV', exact: true }).click()])
    const content = await readFile(await csv.path(), 'utf8')
    assert.ok(content.includes('"2026-12-10","steps","1234"'))
    const pdf = await page.pdf({ format: 'A4' })
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF')
    assert.ok(pdf.length > 6000)
    await page.reload()
    await page.getByRole('heading', { name: 'Today', exact: true }).waitFor()
    await page.getByRole('navigation').getByRole('button', { name: 'Nutrition', exact: true }).click()
    await page.getByLabel('Diary day', { exact: true }).fill('2026-12-10')
    await page.getByText('Synthetic offline meal', { exact: true }).waitFor()
    // Simulate a deployment with a new asset-cache version and verify opt-in activation.
    await context.setOffline(false)
    updateWorker = true
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update())
    await page.getByText('Synthetic offline meal', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    page.once('dialog', dialog => dialog.accept())
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Install available update', exact: true }).click()])
    await page.getByRole('navigation').getByRole('button', { name: 'Nutrition', exact: true }).click()
    await page.getByLabel('Diary day', { exact: true }).fill('2026-12-10')
    await page.getByText('Synthetic offline meal', { exact: true }).waitFor()
    assert.deepEqual(externalRequests, [])
    assert.deepEqual(errors, [])
    console.log('Passed iPhone 14 Chromium emulation: subpath, offline reload/imports, manual diary, theme, text size, encrypted verify/merge/replace, CSV, printable PDF and service worker update preservation.')
    console.log('Synthetic ZIP: ' + payload.length + ' bytes. Nutrition fixture: ' + Buffer.byteLength(fixture) + ' bytes.')
  }
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
