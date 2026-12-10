import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

export const chartScreenshotInProgress = new WeakSet()

// Sample the pixels around measured geometry, away from gridlines and labels.
export async function assertChartPaint(page, svg, selector, type = 'fill') {
  const mark = svg.locator(selector).first()
  await mark.waitFor({ state: 'attached' })
  await svg.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  chartScreenshotInProgress.add(page)
  let png
  try {
    png = await svg.screenshot({ scale: 'css', caret: 'initial' })
  } finally {
    chartScreenshotInProgress.delete(page)
  }
  const geometry = await svg.evaluate((svgElement, { selector, mode }) => {
    const element = svgElement.querySelector(selector)
    if (!element) throw new Error('Chart mark was removed: ' + selector)
    const plot = svgElement.getBoundingClientRect()
    const box = element.getBBox()
    const point = mode === 'stroke' ?
      element.getPointAtLength(element.getTotalLength() * .34) :
      new DOMPoint(box.x + box.width / 2, box.y + box.height / 2)
    const onScreen = point.matrixTransform(element.getScreenCTM())
    const style = getComputedStyle(element)
    return {
      x: onScreen.x - plot.x,
      y: onScreen.y - plot.y,
      width: plot.width,
      height: plot.height,
      color: mode === 'stroke' ? style.stroke : style.fill,
    }
  }, { selector, mode: type })
  assert.ok(geometry.width > 0 && geometry.height > 0)
  assert.ok(Number.isFinite(geometry.x) && Number.isFinite(geometry.y))
  assert.match(geometry.color, /^rgb\(/)
  const painted = await page.evaluate(async ({ png, geometry }) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + png
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    const [r, g, b] = geometry.color.match(/\d+/g).map(Number)
    const x = Math.round(geometry.x * image.width / geometry.width)
    const y = Math.round(geometry.y * image.height / geometry.height)
    const left = Math.max(0, x - 3)
    const top = Math.max(0, y - 3)
    const { data } = context.getImageData(left, top, Math.min(7, image.width - left), Math.min(7, image.height - top))
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 220 && Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b)) <= 30) return true
    }
    return false
  }, { png: png.toString('base64'), geometry })
  if (!painted && process.env.VITATRACK_PAINT_DEBUG) {
    await writeFile(process.env.VITATRACK_PAINT_DEBUG, png)
    console.log(geometry)
  }
  assert.ok(painted, 'Expected painted pixels at ' + selector + ' in ' + (await svg.getAttribute('aria-label') ?? 'activity rings'))
}
