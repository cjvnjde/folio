import {
  DEFAULT_FONT_SIZE,
  FONT_FAMILY,
  ROUNDNESS,
  arrayToMap,
  getFontString,
  getLineHeight,
  getSizeFromPoints,
  getStrokeWidthByKey,
} from '@excalidraw/common'
import {
  LinearElementEditor,
  Scene,
  bindBindingElement,
  bumpVersion,
  computeContainerDimensionForBoundText,
  deepCopyElement,
  fixBindingsAfterDeletion,
  getBoundTextElement,
  isArrowElement,
  isBindableElement,
  isFrameLikeElement,
  isTextBindableContainer,
  isTextElement,
  measureText,
  newArrowElement,
  newElement,
  newFreeDrawElement,
  newImageElement,
  newLinearElement,
  newTextElement,
  redrawTextBoundingBox,
  rescalePointsInElement,
  syncInvalidIndices,
  syncMovedIndices,
  unbindBindingElement,
  updateBoundArrow,
  updateBoundElements,
} from '@excalidraw/element'
import type {
  ExcalidrawArrowElement,
  ExcalidrawElement,
  ExcalidrawFreeDrawElement,
  ExcalidrawLinearElement,
  ExcalidrawTextElement,
  FileId,
  NonDeleted,
} from '@excalidraw/element/types'
import type { LocalPoint } from '@excalidraw/math'
import type { CanvasEdit, Shape, ShapeColor } from '../../api'
import { fillOf, inks, none } from './whiteboardInks'

// The changes that the assistant makes to a canvas. It names shapes and what they should be
// like, and Excalidraw's own functions fit the text and keep the arrows on their boxes.

/** Something in the changes that the assistant can correct. */
export class ShapeMistake extends Error {}

/** A picture of the vault that is on the canvas. */
export interface Picture {
  id: string
  width: number
  height: number
}

export interface Changed {
  /** Everything on the canvas, also what was removed now. */
  elements: ExcalidrawElement[]
  /** The IDs of what was added or changed. */
  touched: Set<string>
  /** Gives the name by which the assistant knows a shape. */
  nameOf: (id: string) => string
}

type Live<T extends ExcalidrawElement = ExcalidrawElement> = NonDeleted<T>
type Path = Live<ExcalidrawLinearElement | ExcalidrawFreeDrawElement>
type End = 'start' | 'end'

const zoom = { value: 1 } as Parameters<typeof bindBindingElement>[5]
const boxes = { rect: 'rectangle', ellipse: 'ellipse', diamond: 'diamond' } as const
const isBox = (kind?: string): kind is keyof typeof boxes => !!kind && kind in boxes
const isPath = (element: ExcalidrawElement): element is ExcalidrawLinearElement | ExcalidrawFreeDrawElement =>
  'points' in element
const heads = {
  end: [null, 'arrow'],
  start: ['arrow', null],
  both: ['arrow', 'arrow'],
  none: [null, null],
} as const
const radians = (degrees: number) => ((((degrees % 360) + 360) % 360) * Math.PI) / 180
const fontOf = (sketch?: boolean) => (sketch ? FONT_FAMILY.Excalifont : FONT_FAMILY.Nunito)
const roundnessOf = (type: ExcalidrawElement['type']) => ({
  type: type === 'rectangle' ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS,
})

const lineOf = (color: ShapeColor): string => inks.find(({ id }) => id === color)!.line

function styleOf({ color, filled, stroke, dashed, sketch, angle }: Shape, type: ExcalidrawElement['type']) {
  const line = lineOf(color ?? 'default')
  return {
    strokeColor: line,
    backgroundColor: filled ? fillOf(line) : none,
    fillStyle: 'solid' as const,
    strokeWidth: getStrokeWidthByKey(type, stroke ?? 'medium'),
    strokeStyle: dashed ? ('dashed' as const) : ('solid' as const),
    roughness: sketch ? 1 : 0,
    angle: radians(angle ?? 0) as ExcalidrawElement['angle'],
  }
}

/** The points of a path from its first one, and where that is. */
function pathOf(points: number[][]) {
  const [[x, y]] = points
  const local = points.map(([px, py]) => [px - x, py - y] as unknown as LocalPoint)
  return { x, y, points: local, ...getSizeFromPoints(local) }
}

/** Where a picture goes that keeps its proportions, in the middle of the room that it gets. */
function within(
  { x, y, width, height }: { x: number; y: number; width?: number; height?: number },
  ratio: number,
) {
  const wide = Math.min(width ?? Infinity, (height ?? Infinity) * ratio)
  const high = wide / ratio
  return {
    x: x + ((width ?? wide) - wide) / 2,
    y: y + ((height ?? high) - high) / 2,
    width: wide,
    height: high,
  }
}

/** Where the corner of a path is from its first point. */
function cornerOf(points: readonly LocalPoint[]) {
  return { x: Math.min(...points.map(([x]) => x)), y: Math.min(...points.map(([, y]) => y)) }
}

class Canvas {
  readonly touched = new Set<string>()
  readonly names = new Map<string, string>()
  private readonly ids = new Map<string, string>()
  private readonly scene: Scene

  constructor(
    private all: ExcalidrawElement[],
    private readonly pictures: ReadonlyMap<string, Picture>,
    /** Without it, a shape that is gone meanwhile is left out. */
    private readonly strict: boolean,
  ) {
    this.scene = new Scene(syncInvalidIndices(all), { skipValidation: true })
  }

  get elements() {
    return this.all
  }

  private get shown() {
    return this.scene.getNonDeletedElementsMap()
  }

  private put(all: ExcalidrawElement[], moved?: ExcalidrawElement[]) {
    this.all = moved ? syncMovedIndices(all, arrayToMap(moved)) : syncInvalidIndices(all)
    this.scene.replaceAllElements(this.all, { skipValidation: true })
  }

  private find(name: string): Live | undefined {
    const element = this.scene.getNonDeletedElement(this.ids.get(name) ?? name) ?? this.earlier(name)
    if (element) return element
    if (this.strict) throw new ShapeMistake(`There is no shape with the ID "${name}".`)
  }

  // A shape by the name it had when it was drawn, without the step in its ID.
  private earlier(name: string): Live | undefined {
    const step = /^-[0-9a-f]{8}$/
    const found = [...this.shown.values()].filter(
      ({ id }) => id.startsWith(name) && step.test(id.slice(name.length)),
    )
    return found.length === 1 ? found[0] : undefined
  }

  private set<T extends ExcalidrawElement>(element: T, change: Partial<T>) {
    this.touched.add(element.id)
    this.scene.mutateElement(element, change)
  }

  private erase(element: ExcalidrawElement) {
    this.scene.mutateElement(element, { isDeleted: true })
  }

  remove(name: string) {
    const element = this.find(name)
    if (!element) return
    const gone = [element, getBoundTextElement(element, this.shown)].filter((one) => !!one)
    if (isFrameLikeElement(element))
      for (const one of this.shown.values()) if (one.frameId === element.id) this.set(one, { frameId: null })
    for (const one of gone) this.erase(one)
    this.put(this.all)
    fixBindingsAfterDeletion([...this.shown.values()], gone)
  }

  add(shape: Shape, step: string) {
    const { id: name, kind } = shape
    if (!/^[\w-]{1,64}$/.test(name))
      throw new ShapeMistake(`The ID "${name}" may only have letters, digits, - and _.`)
    if (this.ids.has(name) || this.all.some(({ id }) => id === name))
      throw new ShapeMistake(`There already is a shape with the ID "${name}".`)
    // Other devices can add a shape with the same name at the same time.
    const id = `${name}-${step}`
    const created = this.create(shape)
    if (!created) return
    const element = { ...created, id }
    this.ids.set(name, id)
    this.names.set(id, name)
    this.touched.add(id)
    this.put([...this.all, element])
    if (isBox(kind) || kind === 'arrow') this.write(this.find(id)!, shape)
    if (kind === 'arrow') this.connect(this.find(id) as Live<ExcalidrawArrowElement>, shape)
    if (kind === 'text') this.wrap(this.find(id) as Live<ExcalidrawTextElement>, shape.width)
    this.arrange(this.find(id)!, shape, step)
  }

  private create(shape: Shape): ExcalidrawElement | undefined {
    const { id, kind, x, y, width, height, text, textSize: fontSize = DEFAULT_FONT_SIZE, sketch } = shape
    const place = () => {
      if (x === undefined || y === undefined) throw new ShapeMistake(`"${id}" needs x and y.`)
      return { x, y }
    }
    if (isBox(kind)) {
      const type = boxes[kind]
      const size = this.sizeFor(shape)
      return newElement({
        ...styleOf(shape, type),
        ...place(),
        type,
        width: width ?? size.width,
        height: height ?? size.height,
        roundness: type === 'ellipse' ? null : roundnessOf(type),
      })
    }
    switch (kind) {
      case 'text': {
        if (!text?.trim()) throw new ShapeMistake(`"${id}" needs a text.`)
        const { strokeColor, angle } = styleOf({ ...shape, color: shape.color ?? shape.textColor }, 'text')
        const fontFamily = fontOf(sketch)
        return newTextElement({ ...place(), text, fontSize, fontFamily, strokeColor, angle })
      }
      case 'arrow':
      case 'line': {
        const path = this.route(shape)
        if (!path) return
        const style = {
          ...styleOf(shape, kind),
          ...path,
          roundness: shape.curved ? roundnessOf(kind) : null,
        }
        if (kind === 'line') return newLinearElement({ ...style, type: kind })
        const [startArrowhead, endArrowhead] = heads[shape.heads ?? 'end']
        return newArrowElement({ ...style, type: kind, startArrowhead, endArrowhead })
      }
      case 'pen': {
        if ((shape.points?.length ?? 0) < 2) throw new ShapeMistake(`"${id}" needs at least two points.`)
        return newFreeDrawElement({
          ...styleOf(shape, 'freedraw'),
          ...pathOf(shape.points!),
          type: 'freedraw',
          simulatePressure: true,
        })
      }
      case 'image': {
        const picture = this.pictures.get(shape.image ?? '')
        if (!picture) throw new ShapeMistake(`"${id}" needs the path of a picture in image.`)
        // An SVG can have no size of its own. A page shows it in 300 by 150 pixels then.
        const own = picture.width > 0 && picture.height > 0 ? picture : { width: 300, height: 150 }
        const room = width || height ? { width, height } : { width: Math.min(own.width, 400) }
        return newImageElement({
          ...styleOf(shape, 'image'),
          type: 'image',
          ...within({ ...place(), ...room }, own.width / own.height),
          fileId: picture.id as FileId,
          status: 'saved',
        })
      }
      default:
        throw new ShapeMistake(
          `"${id}" needs one of the kinds rect, ellipse, diamond, text, arrow, line, pen or image.`,
        )
    }
  }

  // A box without a size gets one that suits its text.
  private sizeFor({ kind, text, textSize: fontSize = DEFAULT_FONT_SIZE, sketch }: Shape) {
    const fontFamily = fontOf(sketch)
    const font = getFontString({ fontSize, fontFamily })
    const { width, height } = measureText(text ?? '', font, getLineHeight(fontFamily))
    const type = boxes[kind as keyof typeof boxes]
    const size = (length: number) =>
      Math.ceil(computeContainerDimensionForBoundText(length + 20, type) / 10) * 10
    return { width: Math.max(120, size(width)), height: Math.max(60, size(height)) }
  }

  // An arrow between shapes goes from the middle of one to that of the other, and Excalidraw
  // then ends it at their edges.
  private route({ id, x, y, width, height, points, from, to }: Shape) {
    let path = points
    if (!path?.length && x !== undefined && y !== undefined && (width || height))
      path = [
        [x, y],
        [x + (width ?? 0), y + (height ?? 0)],
      ]
    const way = [...(path ?? [])]
    for (const [name, end] of [
      [from, 'start'],
      [to, 'end'],
    ] as const) {
      const shape = name && this.connectable(name)
      if (!shape) {
        // The shape is gone, and nothing says where the arrow should end instead.
        if (name && !path?.length) return
        continue
      }
      const near = 40
      const point = way.at(end === 'start' ? 0 : -1)
      const [left, top] = [shape.x - near, shape.y - near]
      const inside =
        point &&
        way.length > 1 &&
        point[0] >= left &&
        point[0] <= left + shape.width + 2 * near &&
        point[1] >= top &&
        point[1] <= top + shape.height + 2 * near
      const middle = [shape.x + shape.width / 2, shape.y + shape.height / 2]
      if (inside) way.splice(end === 'start' ? 0 : -1, 1, middle)
      else if (end === 'start') way.unshift(middle)
      else way.push(middle)
    }
    if (way.length < 2) throw new ShapeMistake(`"${id}" needs at least two points, or from and to.`)
    return pathOf(way)
  }

  private connectable(name: string) {
    const element = this.find(name)
    if (element && !isBindableElement(element))
      throw new ShapeMistake(`An arrow can't be connected with "${name}".`)
    return element
  }

  private connect(arrow: Live<ExcalidrawArrowElement>, { from, to }: Shape) {
    for (const [name, end] of [
      [from, 'start'],
      [to, 'end'],
    ] as const) {
      if (name === undefined) continue
      if (end === 'start' ? arrow.startBinding : arrow.endBinding)
        unbindBindingElement(arrow, end, this.scene)
      const shape = name && this.connectable(name)
      if (!shape || !isBindableElement(shape)) continue
      this.aim(arrow, shape, end)
      bindBindingElement(arrow, shape, 'orbit', end, this.scene, zoom)
    }
    if (arrow.startBinding || arrow.endBinding) updateBoundArrow(arrow, this.scene, this.shown)
    this.touched.add(arrow.id)
  }

  /** Points an end of an arrow to the middle of a shape. */
  private aim(arrow: Live<ExcalidrawArrowElement>, { x, y, width, height }: Live, end: End) {
    const points = [...arrow.points]
    const middle = [x + width / 2 - arrow.x, y + height / 2 - arrow.y] as unknown as LocalPoint
    points.splice(end === 'start' ? 0 : -1, 1, middle)
    this.reroute(
      arrow,
      points.map(([px, py]) => [arrow.x + px, arrow.y + py]),
    )
  }

  private reroute(path: Path, points: number[][]) {
    this.set(path, pathOf(points))
  }

  // The text in a box and the one beside an arrow are elements of their own.
  private write(element: Live, { text, textSize, color, textColor, sketch }: Shape, before = '') {
    const label = isTextElement(element) ? element : getBoundTextElement(element, this.shown)
    if (!label) {
      if (!text?.trim()) return
      if (!isTextBindableContainer(element))
        throw new ShapeMistake(`"${this.nameOf(element.id)}" can't have a text.`)
      const written = newTextElement({
        x: element.x,
        y: element.y,
        text,
        containerId: element.id,
        textAlign: 'center',
        verticalAlign: 'middle',
        strokeColor: textColor ? lineOf(textColor) : element.strokeColor,
        fontSize: textSize ?? DEFAULT_FONT_SIZE,
        fontFamily: fontOf(sketch ?? element.roughness > 0),
        // Without this, it would only lie on top of the arrow.
        labelPosition: isArrowElement(element) ? 0.5 : null,
      })
      this.set(element, {
        boundElements: [...(element.boundElements ?? []), { type: 'text', id: written.id }],
      })
      const at = this.all.indexOf(this.all.find(({ id }) => id === element.id)!)
      this.put(this.all.toSpliced(at + 1, 0, written))
      this.fit(this.scene.getNonDeletedElement(written.id) as Live<ExcalidrawTextElement>)
      return
    }
    if (text !== undefined && !text.trim()) {
      this.erase(label)
      if (label !== element)
        this.set(element, { boundElements: element.boundElements?.filter(({ id }) => id !== label.id) })
      return this.put(this.all)
    }
    // A label in another color than its box keeps it.
    const ink = textColor ?? (label === element || label.strokeColor === before ? color : undefined)
    const line = ink && lineOf(ink)
    if (text === undefined && !textSize && !line && sketch === undefined) return
    const fontFamily = sketch === undefined ? label.fontFamily : fontOf(sketch)
    this.set(label, {
      ...(text !== undefined && { text, originalText: text }),
      ...(textSize && { fontSize: textSize }),
      ...(line && { strokeColor: line }),
      fontFamily,
      lineHeight: getLineHeight(fontFamily),
    })
    this.fit(label)
  }

  private fit(text: Live<ExcalidrawTextElement>) {
    const box = text.containerId ? this.scene.getNonDeletedElement(text.containerId) : null
    redrawTextBoundingBox(text, box, this.scene)
  }

  // A short text is only as wide as it is, or it would not be where it seems to be.
  private wrap(text: Live<ExcalidrawTextElement>, width?: number) {
    this.set(text, { text: text.originalText, autoResize: true })
    this.fit(text)
    if (!width || width >= text.width) return
    this.set(text, { width, autoResize: false })
    this.fit(text)
  }

  change(shape: Shape, step: string) {
    const element = this.find(shape.id)
    if (!element) return
    this.touched.add(element.id)
    const { strokeColor } = element
    this.turnInto(element, shape)
    this.restyle(element, shape)
    this.write(element, shape, strokeColor)
    if (element.isDeleted) return
    this.resize(element, shape)
    if (isArrowElement(element)) this.connect(element, shape)
    else if (shape.from !== undefined || shape.to !== undefined)
      throw new ShapeMistake(`"${shape.id}" is no arrow, so it can't connect shapes.`)
    this.arrange(element, shape, step)
  }

  private turnInto(element: Live, { id, kind }: Shape) {
    if (!kind || !isBox(kind) || boxes[kind] === element.type) return
    if (!Object.values<string>(boxes).includes(element.type))
      throw new ShapeMistake(`The kind of "${id}" can't change. Remove it and add another shape.`)
    const type = boxes[kind]
    Object.assign(element, { type })
    this.set(element, { roundness: type === 'ellipse' ? null : roundnessOf(type) })
  }

  private restyle(element: Live, shape: Shape) {
    const { color, filled, stroke, dashed, sketch, angle, curved } = shape
    const { type } = element
    const style = styleOf({ ...shape, filled: filled ?? element.backgroundColor !== none }, type)
    const line = color ? style.strokeColor : element.strokeColor
    this.set(element, {
      ...(color && type !== 'image' && { strokeColor: style.strokeColor }),
      ...((color || filled !== undefined) && {
        backgroundColor: style.backgroundColor === none ? none : fillOf(line),
        fillStyle: style.fillStyle,
      }),
      ...(stroke && { strokeWidth: style.strokeWidth }),
      ...(dashed !== undefined && { strokeStyle: style.strokeStyle }),
      ...(sketch !== undefined && { roughness: style.roughness }),
      ...(angle !== undefined && { angle: style.angle }),
      ...(curved !== undefined && isPath(element) && { roundness: curved ? roundnessOf(type) : null }),
    })
    if (isArrowElement(element) && shape.heads) {
      const [startArrowhead, endArrowhead] = heads[shape.heads]
      this.set(element, { startArrowhead, endArrowhead })
    }
  }

  private resize(element: Live, { id, x, y, width, height, points, angle }: Shape) {
    if (points) {
      if (!isPath(element)) throw new ShapeMistake(`"${id}" has no points.`)
      if (points.length < 2) throw new ShapeMistake(`"${id}" needs at least two points.`)
      this.reroute(element, points)
    } else if (isPath(element)) {
      if (width !== undefined || height !== undefined) {
        const corner = cornerOf(element.points)
        const size = { width: width ?? element.width, height: height ?? element.height }
        const scaled =
          rescalePointsInElement(element, size.width, size.height, false).points ?? element.points
        const moved = cornerOf(scaled)
        // It grows from its corner and not from its first point.
        const at = { x: element.x + corner.x - moved.x, y: element.y + corner.y - moved.y }
        this.reroute(
          element,
          scaled.map(([px, py]) => [at.x + px, at.y + py]),
        )
      }
      const corner = cornerOf(element.points)
      this.set(element, {
        x: (x ?? element.x + corner.x) - corner.x,
        y: (y ?? element.y + corner.y) - corner.y,
      })
    } else {
      const before = { x: element.x, y: element.y }
      if (isTextElement(element)) {
        this.set(element, { x: x ?? element.x, y: y ?? element.y })
        if (width) this.wrap(element, width)
      } else if (element.type === 'image' && (width || height))
        this.set(
          element,
          within({ x: x ?? element.x, y: y ?? element.y, width, height }, element.width / element.height),
        )
      else
        this.set(element, {
          x: x ?? element.x,
          y: y ?? element.y,
          width: width ?? element.width,
          height: height ?? element.height,
        })
      if (isFrameLikeElement(element)) this.shift(element.id, element.x - before.x, element.y - before.y)
    }
    if ([x, y, width, height, points, angle].every((value) => value === undefined)) return
    this.settle(element)
  }

  /** What is in a frame moves with it. */
  private shift(frame: string, dx: number, dy: number) {
    for (const one of this.shown.values()) {
      if (one.frameId !== frame) continue
      this.set(one, { x: one.x + dx, y: one.y + dy })
      this.settle(one)
    }
  }

  // The text in it and the arrows at it follow.
  private settle(element: Live) {
    const label = getBoundTextElement(element, this.shown)
    if (label) this.fit(label)
    if (isBindableElement(element)) updateBoundElements(element, this.scene)
  }

  private arrange(element: Live, { group, layer }: Shape, step: string) {
    const parts = [element, getBoundTextElement(element, this.shown)].filter((one) => !!one)
    if (group !== undefined) {
      const id = group && this.groupNamed(group, step)
      for (const one of parts) this.set(one, { groupIds: id ? [id] : [] })
    }
    if (!layer) return
    const ids = new Set(parts.map(({ id }) => id))
    const rest = this.all.filter(({ id }) => !ids.has(id))
    const moved = this.all.filter(({ id }) => ids.has(id))
    this.put(layer === 'front' ? [...rest, ...moved] : [...moved, ...rest], moved)
    this.touched.add(element.id)
  }

  private groupNamed(name: string, step: string) {
    const known = (id: string) => id === (this.ids.get(`group ${name}`) ?? name)
    for (const { groupIds } of this.shown.values()) if (groupIds.some(known)) return groupIds.find(known)
    const id = `${name}-${step}`
    this.ids.set(`group ${name}`, id)
    this.names.set(id, name)
    return id
  }

  nameOf = (id: string) => this.names.get(id) ?? id

  /** Excalidraw places the text beside an arrow only when it draws it. */
  finish() {
    for (const element of this.shown.values()) {
      if (!isArrowElement(element)) continue
      const label = getBoundTextElement(element, this.shown)
      if (!label) continue
      const { x, y } = LinearElementEditor.getBoundTextElementPosition(element, label, this.shown)
      if (Math.abs(x - label.x) > 0.5 || Math.abs(y - label.y) > 0.5)
        this.scene.mutateElement(label, { x, y })
    }
  }
}

/**
 * The shapes of an older version of a canvas in place of those that are on it now. Every one
 * that differs gets a new version, because Excalidraw takes older ones for no change, and then
 * there is nothing to undo.
 */
export function goBack(
  older: readonly ExcalidrawElement[],
  now: readonly ExcalidrawElement[],
): ExcalidrawElement[] {
  const current = arrayToMap(now)
  const back = older.map((element) => {
    const { version, versionNonce } = current.get(element.id) ?? element
    if (version === element.version && versionNonce === element.versionNonce) return element
    return bumpVersion({ ...element }, Math.max(version, element.version))
  })
  const there = arrayToMap(older)
  const added = now.filter(({ id, isDeleted }) => !isDeleted && !there.has(id))
  return [...back, ...added.map((element) => bumpVersion({ ...element, isDeleted: true }))]
}

/** Makes the changes on a copy. What didn't change keeps its version. */
export function applyShapes(
  elements: readonly ExcalidrawElement[],
  edits: CanvasEdit[],
  { pictures = new Map(), strict = true }: { pictures?: ReadonlyMap<string, Picture>; strict?: boolean } = {},
): Changed {
  const canvas = new Canvas(elements.map(deepCopyElement), pictures, strict)
  for (const { id, remove = [], add = [], change = [] } of edits) {
    // What the last step changed is what counts.
    canvas.touched.clear()
    for (const name of remove) canvas.remove(name)
    for (const shape of add) canvas.add(shape, id)
    for (const shape of change) canvas.change(shape, id)
  }
  canvas.finish()
  return { elements: canvas.elements, touched: canvas.touched, nameOf: canvas.nameOf }
}
