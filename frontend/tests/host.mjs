/** Optional interop check against YuE2's unmodified reference Invoker. */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'vite'

export async function exerciseHost(browser, url, logs) {
  const reference = resolve(
    process.env.YUE2_HOST || '../../YuE2-Studio/specs/mcp-micro-ui-jobs/reference/host',
  )
  if (!existsSync(reference)) {
    console.log('Set YUE2_HOST to test the optional reference host.')
    return
  }
  // Keep Vite's transient files in this project. No writes to the reference repo.
  const root = resolve('test-results/host')
  await mkdir(resolve(root, 'src'), { recursive: true })
  for (const file of ['index.html', 'src/main.ts', 'src/style.css']) {
    await copyFile(resolve(reference, file), resolve(root, file))
  }
  const host = await createServer({
    configFile: false,
    root,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, proxy: { '/mcp': { target: url, changeOrigin: true } } },
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1030 } })
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.previewSeconds = this.buffer.duration
      return start.apply(this, args)
    }
  })
  await page.route('**/favicon.ico', (r) => r.fulfill({ status: 204 }))
  page.setDefaultTimeout(15000)
  page.on('console', (m) => {
    if (m.type() === 'error') logs.push('host: ' + m.text().slice(0, 220))
  })
  page.on('pageerror', (e) => logs.push('host: ' + e.message))
  try {
    await host.listen()
    await page.goto(host.resolvedUrls.local[0])
    await page.locator('#invoke-empty').click()
    const frame = page.frameLocator('iframe').first()
    const script = frame.getByLabel('Speech script')
    await script.waitFor()
    const select = frame.getByLabel('Voice ID', { exact: true })
    await select.fill('reader')
    await select.press('Enter')
    await frame.locator('input[value="reader@1"]').waitFor()
    await script.fill('Look up at the stars. Can you find the moon?')
    await page.screenshot({ path: 'test-results/mcp-input.png' })
    await frame.getByRole('button', { name: 'Controls' }).click()
    assert.equal(await frame.getByLabel('Varispeed', { exact: true }).inputValue(), '98')
    assert.equal(await frame.getByLabel('Sentence 2 speed', { exact: true }).inputValue(), '105')
    const dims = await frame
      .locator('.micro-controls')
      .evaluate((el) => [el.scrollWidth, el.clientWidth, ...Array.from(el.children, (c) => c.clientWidth)])
    assert.equal(dims[0], dims[1], 'The view must not scroll sideways')
    assert(
      dims.slice(2).every((w) => w >= dims[1] - 4),
      'Overlapping controls',
    )
    await page.screenshot({ path: 'test-results/mcp-controls.png' })
    await frame.getByRole('button', { name: 'Pronounce', exact: true }).click()
    const modal = frame.locator('dialog[open]')
    await modal.getByRole('button', { name: 'Consonants' }).click()
    await modal.getByRole('button', { name: 'Insert ʃ · ship' }).click()
    assert.equal(await frame.getByLabel('Kokoro phonemes').inputValue(), 'ʃ')
    await modal.getByRole('button', { name: 'Play pronunciation' }).click()
    await modal.getByRole('button', { name: 'Stop preview' }).waitFor()
    await modal.getByRole('button', { name: 'Play pronunciation' }).waitFor()
    assert(await modal.evaluate(() => window.previewSeconds > 0), await modal.innerText())
    assert.equal(await page.locator('#delivered .ok').count(), 0)
    await page.screenshot({ path: 'test-results/mcp-sound-keyboard.png' })
    assert(await modal.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await script.evaluate((el) => {
      const start = el.value.lastIndexOf('moon')
      el.focus()
      el.setSelectionRange(start, start + 4)
    })
    await frame.getByRole('button', { name: 'Edit pitch' }).click()
    await modal.getByRole('slider', { name: 'Pitch point 5' }).waitFor()
    await modal.getByRole('button', { name: 'Question', exact: true }).click()
    await modal.evaluate(() => {
      window.previewSeconds = 0
    })
    await modal.getByRole('button', { name: 'Play edit' }).click()
    await modal.getByRole('button', { name: 'Stop preview' }).waitFor()
    await modal.getByRole('button', { name: 'Play edit' }).waitFor()
    assert(await modal.evaluate(() => window.previewSeconds > 0), await modal.innerText())
    assert.equal(await page.locator('#delivered .ok').count(), 0)
    await page.screenshot({ path: 'test-results/mcp-pitch.png' })
    await modal.getByRole('button', { name: 'Apply pitch' }).click()
    await frame.locator('.script-marks mark').filter({ hasText: 'moon' }).waitFor()
    const replay = frame.getByRole('button', { name: 'Play edit on moon in line 2' })
    await replay.click()
    await frame.getByRole('button', { name: 'Stop preview' }).waitFor()
    await replay.waitFor()
    assert.equal(await page.locator('#delivered .ok').count(), 0)
    await frame.getByRole('button', { name: 'Generate', exact: true }).click()
    await frame.getByText('Delivered', { exact: true }).waitFor({ timeout: 60000 })
    const checks = page.locator('#delivered .ok')
    assert.equal(await checks.count(), 4)
    assert.match(await page.locator('#delivered').innerText(), /\.alignment\.json/)
    assert.equal(
      await page
        .locator('#delivered audio')
        .evaluateAll((elements) => elements.length > 0 && elements.every((e) => e.paused)),
      true,
    )
    assert.equal(await frame.getByLabel('Generated speech').evaluate((e) => e.paused), true)
    await frame.getByRole('button', { name: 'Dry', exact: true }).click()
    await frame.getByText(/mono WAV/).waitFor()
    await frame.getByLabel('Generated speech').waitFor()
    assert.equal(await frame.getByLabel('Generated speech').evaluate((e) => e.paused), true)
    await frame.getByRole('button', { name: 'Mix', exact: true }).click()
    await frame.getByLabel('Generated speech').waitFor()
    const log = await page.locator('#log').innerText()
    for (const word of ['view▸started', 'view▸completed', 'model ctx', 'sha256 ok'])
      assert(log.includes(word), log)
    await page.screenshot({ path: 'test-results/mcp-output.png' })
    // Start a second job via the invoker and remove the sandbox during rendering.
    await page
      .locator('#args')
      .fill(JSON.stringify({ voice_id: 'af_heart', text: 'The sun is rising. Is it ready yet?' }))
    await page.locator('#invoke').click()
    // The host logs tools/call before the frame has connected. Detach only after
    // it has received the job handle and started its own polling loop.
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#views iframe').length === 2 &&
        document.querySelector('#log').innerText.includes('job take_'),
    )
    await page
      .locator('#views iframe')
      .first()
      .evaluate((el) => el.remove())
    await page.waitForFunction(
      () =>
        document.querySelectorAll('#log li .tag').length > 0 &&
        (document.querySelector('#log').innerText.match(/sha256 ok/g) ?? []).length === 7,
      null,
      { timeout: 45000 },
    )
    assert.equal(await checks.count(), 3)
    assert.match(await page.locator('#delivered').innerText(), /\.alignment\.json/)
    console.log('YuE2 host verified UI input, MCP progress, delivery, paused audio and detached rendering.')
  } catch (e) {
    console.log(
      'Invoker log',
      await page
        .locator('#log')
        .innerText()
        .catch(() => ''),
      logs,
    )
    await page.screenshot({ path: 'test-results/mcp-error.png' })
    throw e
  } finally {
    await page.close()
    await host.close()
  }
}
