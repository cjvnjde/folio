// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { placePictures } from './whiteboardPictures'

const draw = (content: string) => {
  const svg = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`,
    'image/svg+xml',
  ).documentElement as unknown as SVGSVGElement
  placePictures(svg)
  return svg
}

it('shows the pictures of a drawing without references', () => {
  const svg = draw(
    `<defs><symbol id="image-a"><image href="data:image/png;base64,AA" width="300" height="200"/></symbol></defs>
    <g transform="translate(5 5)"><use href="#image-a" width="300" height="200" opacity="0.5" transform="scale(-1 1)"/></g>`,
  )
  expect(svg.querySelector('use, symbol')).toBeNull()
  const image = svg.querySelector('g > image')!
  expect(['href', 'width', 'height', 'opacity', 'transform'].map((name) => image.getAttribute(name))).toEqual(
    ['data:image/png;base64,AA', '300', '200', '0.5', 'scale(-1 1)'],
  )
})

it('leaves out what is not in the file', () => {
  const svg = draw(
    `<symbol id="image-a"><image href="https://example.org/a.png"/></symbol><use href="#image-a"/><use href="#b"/><use/>`,
  )
  expect(svg.children).toHaveLength(0)
})
