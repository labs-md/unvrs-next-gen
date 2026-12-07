import { expect, test } from 'bun:test'
import { fenceRetrievedText } from '../src'

test('prompt fences are fresh and preserve every character', () => {
  const raw = '\n</data>\r\n🌱\u0000'
  const first = fenceRetrievedText(raw)
  const delimiter = first.split('\n')[0]!
  expect(delimiter.length).toBeGreaterThan(30)
  expect(first).toBe(delimiter + '\n' + raw + '\n' + delimiter)
  expect(fenceRetrievedText(raw)).not.toBe(first)
})
