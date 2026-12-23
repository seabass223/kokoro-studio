import assert from 'node:assert/strict'

export async function exercisePitch(browser, url, errors) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(14000)
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Pitch editor' })
  const script = page.getByLabel('Speech script')
  const calls = [],
    jobs = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/api/audition')) calls.push(r.postDataJSON())
    if (r.url().endsWith('/api/jobs')) jobs.push(r.postDataJSON())
  })
  await page.addInitScript(() => {
    const old = AudioBufferSourceNode.prototype.start
    window.pitches = []
    window.pitchBuffers = []
    AudioBufferSourceNode.prototype.start = function (...args) {
      const audio = this.buffer.getChannelData(0)
      window.pitchBuffers.push(audio.slice())
      window.pitches.push(audio.reduce((v, x) => v + x * x, 0))
      return old.apply(this, args)
    }
  })
  const select = async (str) =>
    script.evaluate((el, s) => {
      const i = el.value.lastIndexOf(s)
      if (i < 0) throw Error('Missing sound ' + s)
      el.focus()
      el.setSelectionRange(i, i + s.length)
    }, str)
  const layout = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: 'test-results/pitch-' + width + '.png' })
    const overflow = await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll('.pitch-actions,.pitch-presets,.pitch-location,.pitch-sounds,.pitch-words')]
        .filter((n) => n.scrollWidth > n.clientWidth + 2)
        .map((n) => n.className),
    )
    assert.deepEqual(overflow, [])
  }
  const point = dialog.getByRole('slider', { name: 'Pitch point 5' })
  try {
    await page.goto(url)
    await page.getByLabel('Sentence 2 speed', { exact: true }).waitFor()
    await select('moon')
    await button('Edit pitch').click()
    await point.waitFor()
    assert.equal(await button('moon', dialog).getAttribute('aria-pressed'), 'true')
    await button('Question', dialog).click()
    assert.equal(await point.getAttribute('aria-valuenow'), '5')
    await layout(1440, 900)
    await button('Play original', dialog).click()
    await page.waitForFunction(() => window.pitches.length === 1)
    await button('Play edit', dialog).click()
    await page.waitForFunction(() => window.pitches.length === 2)
    const samples = await page.evaluate(() => window.pitches)
    assert(samples[0] > 1 && samples[1] > 1 && samples[0] !== samples[1])
    assert.equal(calls[0].pass_index, 2)
    assert.deepEqual(calls[0].settings.pitch, [])
    assert.equal(calls[1].settings.pitch[0].word, 'moon')
    assert.equal(calls[1].settings.pitch[0].preset, 'question')
    await point.press('ArrowDown')
    assert.equal(await point.getAttribute('aria-valuenow'), '4.9')
    const b = await point.boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 38, { steps: 6 })
    await page.mouse.up()
    const value = Number(await point.getAttribute('aria-valuenow'))
    assert(value < 4 && value > 0)
    await page.getByLabel('Pitch strength').press('ArrowLeft')
    await layout(1280, 720)
    await layout(390, 844)
    await layout(320, 650)
    await button('Apply pitch').click()
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('Edit pitch').click()
    await point.waitFor()
    assert.equal(Number(await point.getAttribute('aria-valuenow')), value)
    await button('Apply pitch').click()
    await button('Preview phonemes').click()
    await button('Edit as phonemes').click()
    await select('mˈun')
    await button('Edit pitch').click()
    await point.waitFor()
    assert.equal(Number(await point.getAttribute('aria-valuenow')), value)
    await button('Reset word').click()
    await button('Apply pitch').click()
    await script.fill('mˈun.\nkæn ju fˈInd ðə mˈun?')
    await select('ˈu')
    await button('Edit pitch').click()
    await button('Sound 2 · ˈu').waitFor()
    assert.equal(await button('Sound 2 · ˈu').getAttribute('aria-pressed'), 'true')
    await point.waitFor()
    await button('Emphasis').click()
    await page.keyboard.press('Alt+Enter')
    await page.waitForFunction(() => window.pitches.length === 3)
    assert.equal(calls[2].pass_index, 2)
    assert.equal(calls[2].settings.pitch[0].phone_start, 2)
    assert.equal(calls[2].settings.pitch[0].occurrence, 2)
    assert.equal(calls[2].settings.pitch[0].preset, 'emphasis')
    await button('Apply pitch').click()
    const marks = page.locator('.script-marks mark')
    assert.deepEqual(await marks.allTextContents(), ['ˈu'])
    await button('Play edit on mˈun #2 in line 2').waitFor()
    await select('mˈun')
    await button('Play selection').click()
    await page.waitForFunction(() => window.pitches.length === 4)
    assert.equal(calls[3].text, 'mˈun')
    assert.equal(calls[3].settings.pitch[0].occurrence, 1)
    assert.equal(calls[3].settings.pitch[0].phone_start, 2)
    await button('Stop preview').waitFor({ state: 'hidden' })
    await script.press('ArrowRight')
    await button('Play line').click()
    await page.waitForFunction(() => window.pitches.length === 5)
    assert.equal(calls[4].pass_index, 2)
    assert.equal(calls[4].settings.pitch[0].occurrence, 2)
    await button('Edit pitch').click()
    await button('Reset all (1)').click()
    await button('Apply pitch').click()
    assert.equal(await marks.count(), 0)
    assert.equal(await page.getByRole('group', { name: 'Applied pitch edits' }).count(), 0)

    // The user can move to another sentence inside the editor. Apply must
    // follow that edit even when Script previously pointed at the first one.
    await page.reload()
    await page.getByLabel('Sentence 2 speed', { exact: true }).waitFor()
    const original = await script.inputValue()
    const toStart = () =>
      script.evaluate((el) => {
        el.focus()
        el.setSelectionRange(8, 8)
        el.scrollTop = 0
      })
    await toStart()
    await button('Edit pitch').click()
    await dialog.getByLabel('Pitch line').selectOption('2')
    await button('moon', dialog).click()
    await button('Question', dialog).click()
    await button('Play edit', dialog).click()
    await page.waitForFunction(() => window.pitches.length === 1)
    await button('Apply pitch').click()
    await marks.waitFor()
    assert.deepEqual(await marks.allTextContents(), ['moon'])
    assert.equal(await script.inputValue(), original)
    assert.equal(await script.evaluate((el) => el.selectionStart), original.lastIndexOf('moon') + 4)
    await page.locator('.script.panel').screenshot({ path: 'test-results/moon-script.png' })
    await button('Play line').click()
    await page.waitForFunction(() => window.pitches.length === 2)
    await toStart()
    await button('Play edit on moon in line 2').click()
    await page.waitForFunction(() => window.pitches.length === 3)
    assert(
      await page.evaluate(() => {
        const [edit, ...replays] = window.pitchBuffers
        return replays.every((audio) => audio.length === edit.length && audio.every((x, i) => x === edit[i]))
      }),
      'Both script controls must play the exact edited audio',
    )
    await script.press('Control+Home')
    await script.press('Alt+Enter')
    await page.waitForFunction(() => window.pitches.length === 4)
    assert.equal(calls.at(-1).pass_index, 1)
    assert.equal(calls.at(-1).settings.pitch[0].word, 'moon')
    const nav = page.locator('nav')
    await button('Voices', nav).click()
    await button('Generate', nav).click()
    await marks.waitFor()
    await button('Edit pitch on moon').click()
    assert.equal(await button('Question', dialog).getAttribute('aria-pressed'), 'true')
    for (const word of ['find', 'Can']) {
      await button(word, dialog).click()
      await button('Emphasis', dialog).click()
    }
    await button('Apply pitch').click()
    assert.deepEqual(await marks.allTextContents(), ['Can', 'find', 'moon'])
    await select('moon')
    await page.locator('.edit-curve[aria-current="true"]').filter({ hasText: 'moon' }).waitFor()
    assert(
      await button('Edit pitch on moon').evaluate((el) => {
        const row = el.closest('.script-edits').getBoundingClientRect()
        const chip = el.parentElement.getBoundingClientRect()
        return chip.left >= row.left - 1 && chip.right <= row.right + 1
      }),
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await script.fill('This is a sample sentence with many words. '.repeat(14) + 'Can you find the moon?')
    await button('Play edit on moon in line 15').waitFor()
    await toStart()
    await button('Edit pitch on moon').click()
    assert.equal(await dialog.getByLabel('Pitch line').inputValue(), '15')
    await button('Apply pitch').click()
    await page.waitForFunction(() => {
      const input = document.querySelector('textarea[aria-label="Speech script"]')
      const mirror = document.querySelector('.script-marks')
      const field = input.getBoundingClientRect()
      const word = mirror.querySelector('mark').getBoundingClientRect()
      return (
        input.scrollTop > 0 &&
        input.scrollTop === mirror.scrollTop &&
        word.top >= field.top &&
        word.bottom <= field.bottom
      )
    })
    await toStart()
    await page.waitForFunction(() => document.querySelector('.script-marks').scrollTop === 0)
    assert.equal(jobs.length, 0)
    console.log(
      'Pitch verified targeting, repeated sounds, A/B and applied playback, inline marks, keyboard, drag, reset and scrolling.',
    )
  } catch (e) {
    await page.screenshot({ path: 'test-results/pitch-error.png' })
    console.error('Pitch editor error', errors, await dialog.allTextContents())
    throw e
  } finally {
    await page.close()
  }
}
