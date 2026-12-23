/** Runs both real UIs in a private, temporary take library. No external server required. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { exerciseHost } from './host.mjs'
import { exerciseAudition } from './audition.mjs'
import { exercisePitch } from './pitch.mjs'

async function start() {
  const local = resolve(process.platform === 'win32' ? '../.venv/Scripts/python.exe' : '../.venv/bin/python')
  const flag = resolve('test-results', 'run-' + process.pid + '.flag')
  await writeFile(flag, '')
  const child = spawn(existsSync(local) ? local : 'python', ['-X', 'utf8', 'tests/ui_server.py', flag], {
    cwd: resolve('..'),
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const done = once(child, 'exit')
  const output = createInterface({ input: child.stdout })
  const url = await Promise.race([once(output, 'line').then(([line]) => line), done.then(() => null)])
  if (!url?.startsWith('http://127.0.0.1:')) {
    await unlink(flag)
    throw Error('The isolated Studio server could not start.')
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await fetch(url + '/api/health')
      .then((r) => r.json())
      .catch(() => null)
    if (result?.ui && result.mcp_ui)
      return {
        url,
        close: async () => {
          await unlink(flag)
          assert.equal((await done)[0], 0)
        },
      }
    if (result || child.exitCode !== null) break
    await delay(100)
  }
  await unlink(flag)
  throw Error('Run npm run build before the browser tests.')
}

async function desktop(browser, url, errors) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(12000)
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 260))
  })
  page.on('pageerror', (e) => errors.push(e.message))
  const label = (name, where = page) => where.getByLabel(name, { exact: true })
  const button = (name, where = page) => where.getByRole('button', { name, exact: true })
  const dialog = page.locator('dialog[open]')
  const script = label('Speech script')
  const voiceId = label('Voice ID')
  const number = async (name, value) => {
    const field = label(name)
    await field.fill(String(value))
    await field.press('Enter')
    assert.equal(await field.inputValue(), String(value))
  }
  const voice = async (id, value = id) => {
    await voiceId.fill(id)
    await voiceId.press('Enter')
    await page.locator(`.voice-input input[value="${value}"]`).waitFor()
  }
  const select = async (word, last = false) => {
    await script.evaluate(
      (el, data) => {
        const pos = data.last ? el.value.lastIndexOf(data.word) : el.value.indexOf(data.word)
        if (pos === -1) throw Error('Word missing from the script')
        el.focus()
        el.setSelectionRange(pos, pos + data.word.length)
      },
      { word, last },
    )
  }
  const take = async () => await fetch(url + '/api/takes').then((r) => r.json())
  const screenshot = async (name) => page.screenshot({ path: `test-results/${name}.png` })
  async function checkSize(width, height) {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => document.fonts.ready)
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll('body,main,.panel,.topbar,.tabs,.blend-rows,.line-settings,.dock,footer')]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
        .map((el) => el.className || el.nodeName),
    )
    assert.deepEqual(overflow, [], 'Horizontal overflow at ' + width + ': ' + overflow)
    await screenshot('studio-' + width)
  }
  try {
    await page.goto(url)
    await label('Sentence 2 speed').waitFor()
    const original = await script.inputValue()
    assert.match(original, /Look up/)
    assert.equal(await voiceId.inputValue(), 'reader@1')
    assert.equal(await label('af_heart weight').inputValue(), '60')
    assert.equal(await label('Varispeed').inputValue(), '98')
    assert.equal(await label('Sentence 1 speed').inputValue(), '95')
    await button('Add voice').click()
    assert.equal(await page.locator('.blend-row').count(), 4)
    await page.locator('.blend-row').last().locator('.icon-btn').click()
    await number('af_heart weight', 61)
    await label('af_heart weight slider').press('ArrowLeft')
    assert.equal(await label('af_heart weight').inputValue(), '60.9')
    await button('Normalize weights').click()
    await page.getByText('100% total').waitFor()
    await voice('af_heart')
    assert.equal(await page.locator('.blend-row').count(), 1)
    await voice('reader', 'reader@1')
    assert.equal(await script.inputValue(), original)
    await button('More settings').click()
    assert.equal(await label('Pauses and gaps').inputValue(), 'source')
    assert.equal(await label('WAV sample rate').inputValue(), '48000')
    await number('Lead silence', 200)
    await screenshot('options')
    await button('Done', dialog).click()
    await button('Take name and project').click()
    await dialog.getByPlaceholder('Use the first line').fill('Demo')
    await dialog.getByPlaceholder('Optional project name').fill('Night sky')
    await button('Done', dialog).click()
    await button('Preview phonemes').click()
    await dialog.locator('.pass').nth(1).waitFor()
    assert.match(await dialog.innerText(), /180 ms/)
    await screenshot('preview')
    await dialog.getByRole('button', { name: 'Edit as phonemes' }).click()
    assert.match(await script.inputValue(), /\[180ms\]/)
    await button('Restore previous draft').click()
    assert.equal(await script.inputValue(), original)
    await number('af_heart weight', 53)
    await label('af_heart weight').fill('60')
    await page.keyboard.press('Control+Enter')
    await page.locator('.track-name').filter({ hasText: 'Demo' }).waitFor({ timeout: 45000 })
    const [one] = await take()
    assert.match(one.dry_sha256, /^[a-f0-9]{64}$/)
    assert.equal(await page.locator('.transport audio').evaluate((el) => el.paused), true)
    await button('Dry').click()
    assert.match(await page.locator('.transport audio').getAttribute('src'), /dry\.wav$/)
    assert.match(await page.locator('.download').getAttribute('href'), /dry\.wav$/)
    assert.equal(await page.locator('.transport audio').evaluate((el) => el.paused), true)
    await button('Mix').click()
    await button('Play').click()
    await button('Pause').waitFor()
    await select('stars')
    const preview = page.waitForResponse((r) => r.url().endsWith('/api/audition'))
    await button('Play selection').click()
    assert((await preview).ok())
    await button('Play selection').waitFor()
    const transport = page.locator('.transport audio')
    assert.equal(await transport.evaluate((el) => el.paused), true)
    assert.equal(await transport.getAttribute('src'), '/api/takes/' + one.id + '/audio.wav')
    assert.equal((await take()).length, 1)
    await button('Play').click()
    await button('Pause').click()
    await label('Playback position').press('ArrowRight')
    assert(Number(await label('Playback position').inputValue()) > 0)
    await page.locator('.track-name').click()
    await dialog.getByRole('link', { name: 'Dry WAV' }).waitFor()
    assert.equal(
      await dialog.getByRole('link', { name: 'Mix WAV' }).getAttribute('href'),
      '/api/takes/' + one.id + '/audio.wav',
    )
    const download = page.waitForEvent('download')
    await dialog.getByRole('link', { name: 'Recipe' }).click()
    const recipe = JSON.parse(await readFile(await (await download).path(), 'utf8'))
    assert.equal(recipe.take_id, one.id)
    const alignment = page.waitForEvent('download')
    await dialog.getByRole('link', { name: 'Alignment' }).click()
    const bytes = await readFile(await (await alignment).path())
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      recipe.render.file_hashes['alignment.json'],
    )
    assert.equal(JSON.parse(bytes).words[0].text, 'Look')
    await screenshot('take')
    await button('Render & verify', dialog).click()
    await page.getByText('Verified identical replay').waitFor({ timeout: 45000 })
    const list = await take()
    assert.equal(list.length, 2)
    assert.equal(list[0].sha256, one.sha256)
    assert.equal(list[0].dry_sha256, one.dry_sha256)
    assert.equal(list[0].alignment_sha256, one.alignment_sha256)
    await button('Library').click()
    await page.locator('.take-row').nth(1).waitFor()
    await page.getByPlaceholder('Search takes, voices or projects').fill('Night')
    await screenshot('library')
    await page.locator('.take-row').first().getByText('Load', { exact: true }).click()
    await button('MCP').click()
    assert((await dialog.innerText()).includes(url + '/mcp'))
    await screenshot('connection')
    await page.keyboard.press('Escape')
    for (const [w, h] of [
      [1280, 720],
      [940, 768],
      [390, 844],
      [360, 760],
      [1440, 900],
    ])
      await checkSize(w, h)
    await script.fill('Sit it. Is it ready?')
    await select('it', true)
    await button('Add pause').click()
    assert.equal(await label('Occurrence').inputValue(), '2')
    await number('Pause duration', 312)
    await button('Apply pause').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await label('Pause after it').inputValue(), '312')
    await select('ready')
    await button('Pronounce').click()
    await label('Kokoro phonemes').fill('ɹˈɛdi')
    await button('Apply pronunciation').click()
    await dialog.waitFor({ state: 'detached' })
    await button('Timing').click()
    await number('Sentence 2 speed', 94.3)
    await number('Room', 14)
    await button('Save voice').click()
    await button('Save as new').click()
    await dialog.getByPlaceholder('Voice name').fill('Stage Test')
    await label('Voice ID', dialog).fill('stage-test')
    await button('Save voice', dialog).click()
    await page.getByText('Saved stage-test@1').waitFor()
    await number('Sentence 2 speed', 101)
    await page.keyboard.press('Control+s')
    await button('Save revision').click()
    await page.getByText('Saved stage-test@2').waitFor()
    await page.reload()
    await voice('stage-test', 'stage-test@2')
    assert.equal(await label('Sentence 2 speed').inputValue(), '101')
    await voice('stage-test@1')
    assert.equal(await label('Sentence 2 speed').inputValue(), '94.3')
    await button('Voices').click()
    await page.getByPlaceholder('Search by name or ID').fill('stage-test')
    const exported = page.waitForEvent('download')
    await button('Export Stage Test').click()
    const voiceJson = JSON.parse(await readFile(await (await exported).path(), 'utf8'))
    assert.equal(voiceJson.settings.pronunciations.ready, 'ɹˈɛdi')
    assert.equal(voiceJson.settings.pauses.at(-1).ms, 312)
    assert.equal(voiceJson.settings.pauses.at(-1).occurrence, 2)
    assert.equal(voiceJson.settings.room, 0.14)
    await page.locator('input[type=file]').setInputFiles({
      name: 'voice.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...voiceJson, voice_id: 'copied' })),
    })
    await button('Save voice', dialog).click()
    await page.getByText('Saved copied@1').waitFor()
    await button('Voices').click()
    await page.locator('.voice-card').nth(2).waitFor()
    await screenshot('voices')
    await button('Library').click()
    await button('Take information').first().click()
    await button('Save as voice', dialog).click()
    await dialog.getByPlaceholder('Voice name').fill('Demo Capture')
    await button('Save voice', dialog).click()
    await page.getByText('Saved demo-capture@1').waitFor()
    const copied = await fetch(url + '/api/voices/demo-capture').then((r) => r.json())
    const originalRequest = await fetch(url + '/api/takes/' + one.id + '/recipe.json').then((r) => r.json())
    assert.deepEqual(copied.settings, originalRequest.request.settings)
    assert.equal(copied.sample_text, original)
    console.log(
      'Studio verified editing, ID recall, revisions, JSON transfer, demo audio, playback, history, replay and layout.',
    )
  } catch (e) {
    await screenshot('studio-error')
    console.error(e)
    console.log('Last Studio message', await page.locator('.toast').allInnerTexts(), errors)
    throw e
  } finally {
    await page.close()
  }
}

await mkdir('test-results', { recursive: true })
const server = await start()
const errors = []
try {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  })
  try {
    await exercisePitch(browser, server.url, errors)
    await exerciseAudition(browser, server.url, errors)
    await desktop(browser, server.url, errors)
    await exerciseHost(browser, server.url, errors)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
