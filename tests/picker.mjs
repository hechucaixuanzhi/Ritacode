import assert from 'node:assert/strict'

export const selected = (locator) => locator.evaluate((el) => el.value)
export async function openPicker(locator) {
  await locator.click()
  const strip = locator.page().locator('.pick-strip:popover-open')
  await strip.waitFor()
  assert.equal(await strip.getAttribute('id'), await locator.getAttribute('popovertarget'))
  return strip
}
export async function pickChoice(locator, value) {
  const strip = await openPicker(locator)
  const choice = strip.locator('button[value=' + JSON.stringify(value) + ']')
  if (!(await choice.count())) await strip.locator('.pick-nav button[aria-pressed=false]').click()
  await choice.click()
  await strip.waitFor({ state: 'hidden' })
  await locator.page().waitForFunction(
    ({ label, value }) => {
      const choices = Array.from(document.querySelectorAll('.picker-button'))
      return choices.some(
        (element) => element.getAttribute('aria-label') === label && element.value === value,
      )
    },
    { label: await locator.getAttribute('aria-label'), value },
  )
}

