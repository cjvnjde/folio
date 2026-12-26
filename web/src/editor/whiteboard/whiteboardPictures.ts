/**
 * Puts each picture of a drawing where it shows. Excalidraw keeps them aside and refers to them
 * with <use>, which can bring in anything and is therefore not allowed in a note. A picture that
 * is not in the file itself is left out, so that a drawing never loads something from elsewhere.
 */
export function placePictures(svg: SVGSVGElement) {
  const symbols = [...svg.querySelectorAll('symbol')]
  const pictures = new Map(symbols.map((symbol) => ['#' + symbol.id, symbol.querySelector('image')]))
  for (const use of svg.querySelectorAll('use')) {
    const image = pictures.get(use.getAttribute('href') ?? '')?.cloneNode() as SVGImageElement | undefined
    if (!image || !/^data:image\//i.test(image.getAttribute('href') ?? '')) {
      use.remove()
      continue
    }
    for (const name of ['opacity', 'transform']) {
      const value = use.getAttribute(name)
      if (value) image.setAttribute(name, value)
    }
    use.replaceWith(image)
  }
  for (const symbol of symbols) symbol.remove()
}
