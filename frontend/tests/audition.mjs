import assert from 'node:assert/strict'
import { sounds } from '../src/phonemes.ts'

export async function exerciseAudition(browser, url, errors) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(10000)
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const dialog = page.locator('dialog[open]')
  const script = field('Speech script')
  const calls = []
  const jobs = []
  const screenshot = (name) => page.screenshot({ path: 'test-results/' + name + '.png' })
  page.on('request', (req) => {
    if (req.url().endsWith('/api/audition')) calls.push(req.postDataJSON())
    if (req.url().endsWith('/api/jobs')) jobs.push(req.postDataJSON())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    window.clips = []
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      const buffer = this.buffer
      const sample = {
        seconds: buffer.duration,
        channels: buffer.numberOfChannels,
        audible: buffer.getChannelData(0).some((n) => Math.abs(n) > 0.005),
        ended: false,
      }
      window.clips.push(sample)
      this.addEventListener('ended', () => {
        sample.ended = true
      })
      return start.apply(this, args)
    }
  })
  const select = async (target, value) => {
    await target.evaluate((el, str) => {
      el.focus()
      const index = el.value.indexOf(str)
      if (index < 0) throw Error('Missing ' + str + ' from ' + el.value)
      el.setSelectionRange(index, index + str.length)
    }, value)
  }
  const heard = async (count, end = true) => {
    await page.waitForFunction(
      ({ count, end }) => window.clips.length === count && (!end || window.clips[count - 1].ended),
      { count, end },
      { timeout: 30000 },
    )
    const clip = await page.evaluate(() => window.clips.at(-1))
    assert(clip.audible && clip.seconds > 0.05 && clip.channels === 2)
  }
  const layout = async (width, height, name) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => document.fonts.ready)
    const overflow = await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll('.sound-keys,.sound-key,.sound-edit,.sound-filter,.sound-bar')]
        .filter((child) => child.clientWidth + 1 < child.scrollWidth)
        .map((child) => child.className),
    )
    assert.deepEqual(overflow, [], 'Dialog overflow at ' + width)
    assert(
      await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      'Bottom actions not visible at ' + width + ' × ' + height,
    )
    await screenshot(name)
  }
  try {
    assert.equal(new Set(sounds.map((s) => s.symbol)).size, 114)
    for (const s of sounds) assert(!s.phones || s.phones.includes(s.symbol), s.example)
    const examples = sounds
      .map((s) => s.phones)
      .filter(Boolean)
      .join('\n')
    const inventory = await page.request.post(url + '/api/preview', {
      data: { text: examples, mode: 'phonemes', settings: { gap_ms: 0 } },
    })
    assert(inventory.ok(), await inventory.text())
    await page.goto(url)
    await field('Sentence 2 speed').waitFor()
    const original = await script.inputValue()
    await field('af_heart weight').fill('77')
    await field('af_heart weight').press('Enter')
    await select(script, 'moon')
    await button('Play selection').click()
    await heard(1)
    assert.equal(calls.at(-1).text, 'moon')
    assert.equal(calls.at(-1).mode, 'text')
    assert.equal(calls.at(-1).settings.blend.af_heart, 77)
    assert.equal(calls.at(-1).settings.sentence_speeds[0], 1.05)
    await button('Pronounce').click()
    const phones = field('Kokoro phonemes')
    await button('From spelling').click()
    await page.waitForFunction(() => document.querySelector('.phone-field').value === 'mˈun')
    await layout(1440, 900, 'pronunciation-keyboard')
    await select(phones, 'u')
    await button('Play selection', dialog).click()
    await heard(2)
    assert.equal(calls.at(-1).text, 'u')
    assert.equal(calls.at(-1).mode, 'phonemes')
    const search = field('Find a sound')
    await search.fill('sh')
    const keys = dialog.locator('.sound-keys')
    await button('Hear ship for ʃ', keys).click()
    await heard(3)
    assert.equal(calls.at(-1).text, 'ʃˈɪp')
    assert.equal(await phones.inputValue(), 'mˈun')
    await button('Insert ʃ · ship', keys).click()
    assert.equal(await phones.inputValue(), 'mˈʃn')
    await button('Insert ʃ · ship', keys).click()
    assert.equal(await phones.inputValue(), 'mˈʃʃn')
    await button('Backspace').click()
    assert.equal(await phones.inputValue(), 'mˈʃn')
    await select(phones, 'ʃ')
    await search.fill('th')
    await button('Insert θ · thin', keys).waitFor()
    await button('Insert ð · then', keys).waitFor()
    await search.fill('moon')
    await search.press('Enter')
    assert.equal(await phones.inputValue(), 'mˈun')
    await button('Marks').click()
    await layout(360, 760, 'pronunciation-mobile')
    await button('Cancel', dialog).click()
    assert.equal(await script.inputValue(), original)
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Preview phonemes').click()
    const first = dialog.locator('.sound-word').first()
    const segment = await first.locator('strong').evaluate((node) => {
      const range = document.createRange()
      range.setStart(node.firstChild, 1)
      range.setEnd(node.firstChild, 3)
      const rect = range.getBoundingClientRect()
      return { x: rect.left, right: rect.right, y: rect.y + rect.height / 2 }
    })
    await page.mouse.move(segment.x, segment.y)
    await page.mouse.down()
    await page.mouse.move(segment.right, segment.y, { steps: 6 })
    await page.mouse.up()
    await dialog.locator('.preview-pick code').filter({ hasText: /^ˈʊ$/ }).waitFor()
    await layout(1440, 900, 'sound-selection')
    await page.keyboard.press('Alt+Enter')
    await heard(4)
    assert.equal(calls.at(-1).text, 'ˈʊ')
    await first.click()
    await button('Play selection', dialog).click()
    await heard(5)
    assert.equal(calls.at(-1).text, await first.locator('strong').textContent())
    await dialog.locator('.sound-word strong').evaluateAll((nodes) => {
      const start = nodes[1].firstChild
      const end = nodes[2].firstChild
      window.getSelection().setBaseAndExtent(start, 0, end, end.length)
    })
    await dialog.locator('.preview-pick code').filter({ hasText: 'ˈʌp[180ms] æt' }).waitFor()
    await button('Edit as phonemes').click()
    const raw = await script.inputValue()
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea')
      return el.value.slice(el.selectionStart, el.selectionEnd) === 'ˈʌp[180ms] æt'
    })
    await select(script, 'ˈʊ')
    await button('Sound keyboard').click()
    const edit = field('Phoneme script')
    assert.equal(await edit.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), 'ˈʊ')
    await layout(1280, 720, 'keyboard-compact')
    await button('Consonants').click()
    await layout(1440, 900, 'keyboard')
    await button('Insert ɡ · go', keys).click()
    await button('Done', dialog).click()
    assert.equal(await script.inputValue(), raw.replace('ˈʊ', 'ɡ'))
    await page.waitForFunction(() => {
      const el = document.querySelector('textarea')
      return el.selectionStart === 2 && el.selectionEnd === 2
    })
    await script.fill('həlˈO\nʃˈɪp')
    await select(script, 'ʃ')
    await button('Play selection').click()
    await heard(6)
    assert.equal(calls.at(-1).text, 'ʃ')
    assert.equal(calls.at(-1).settings.sentence_speeds[0], 1.05)
    await script.press('Alt+Enter')
    await heard(7)
    assert.equal(calls.length, 6, 'Replay did not reuse the in-memory clip')
    await script.press('ArrowRight')
    await button('Play line').click()
    await heard(8, false)
    await button('Stop preview').click()
    await heard(8)
    assert.equal(calls.at(-1).text, 'ʃˈɪp')
    await select(script, 'ˈ')
    await button('Play example').click()
    await heard(9)
    assert(calls.at(-1).text.includes('ˈ') && calls.at(-1).text.length > 1)
    await script.fill('ʃˈɪp')
    await button('Sound keyboard').click()
    await layout(390, 844, 'keyboard-mobile')
    await button('Play line', dialog).click()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await page.waitForTimeout(1200)
    assert.equal(await page.evaluate(() => window.clips.length), 9, 'Closed dialog played stale audio')
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Text').click()
    await script.fill('The ship is ready.')
    await select(script, 'ship')
    await button('Pronounce').click()
    await button('From spelling').click()
    await page.waitForFunction(() => document.querySelector('.phone-field').value === 'ʃˈɪp')
    await button('Consonants').click()
    await select(phones, 'ʃ')
    await button('Play selection', dialog).waitFor()
    await page.mouse.move(1, 1)
    await dialog.screenshot({ path: 'test-results/ship-to-chip.png' })
    await button('Insert ʧ · chip', keys).click()
    assert.equal(await phones.inputValue(), 'ʧˈɪp')
    await button('Play pronunciation', dialog).click()
    await heard(10)
    assert.equal(calls.at(-1).text, 'ʧˈɪp')
    await button('Apply pronunciation').click()
    await dialog.waitFor({ state: 'detached' })
    await page.locator('.edit-detail code').filter({ hasText: 'ʧˈɪp' }).waitFor()
    assert.equal(await script.inputValue(), 'The ship is ready.')
    assert.deepEqual(jobs, [])
    assert.deepEqual(await (await page.request.get(url + '/api/takes')).json(), [])
    const state = await (await page.request.get(url + '/api/state')).json()
    assert.deepEqual(state.jobs, [])
    assert.equal(state.latest, null)
    console.log(
      'Verified sound search, insertion, real in-memory audio, selection, replay, stop and no takes.',
    )
  } catch (error) {
    await screenshot('audition-error')
    console.log('Last preview error', await page.locator('[role="alert"]').allTextContents(), errors)
    throw error
  } finally {
    await page.close()
  }
}
