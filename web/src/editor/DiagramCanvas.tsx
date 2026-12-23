import {
  Background,
  getSmoothStepPath,
  getViewportForBounds,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  ViewportPortal,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { Plus } from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as Press,
} from 'react'
import '@xyflow/react/dist/base.css'
import { useTouch } from '../ui/typing'
import type { DiagramEditor, Typing } from './diagramEditor'
import {
  boundsOf,
  centerOf,
  closest,
  distance,
  EDGE,
  groupAt,
  meet,
  onTitle,
  newBox,
  ROOM,
  type ArrowPart,
  type Point,
  type Rect,
} from './flowPicture'
import { opposite, steps, type Side } from './sides'

// The canvas of an open flowchart. React Flow moves the boxes, and Mermaid draws them
// and the arrows (see diagramEditor.ts).

// The room below the boxes, to put another one there.
const FOOT = 36
// How close to a box the pointer catches it, on the screen.
const REACH = 15
const sides = Object.keys(steps) as Side[]
const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** An arrow that is being drawn, or one end of it that is on its way to another box. */
interface Pull {
  /** Where it is held. */
  still: Point & { box: string; side: Side }
  end: Point & { side: Side }
  /** The box that it would go to. Without one it makes a new box. */
  over?: string
  ghost?: Rect
  /** The arrow whose end it is, and which end. */
  arrow?: { id: string; end: 'from' | 'to' }
}

interface Shared {
  editor: DiagramEditor
  pull: Pull | null
  startPull: (event: Press, still: Pull['still'], arrow?: Pull['arrow']) => void
}
const Canvas = createContext<Shared>(null!)
const useDiagram = () => {
  const shared = useContext(Canvas)
  const { subscribe, getState } = shared.editor
  return { ...shared, ...useSyncExternalStore(subscribe, getState) }
}

export const DiagramCanvas = ({ editor }: { editor: DiagramEditor }) => (
  <ReactFlowProvider>
    <Stage editor={editor} />
  </ReactFlowProvider>
)

type PartNode = Node<{ src: string; label: string }, 'box' | 'group'>
const nodeTypes = { box: Box, group: Group }
const noEdges: never[] = []
const partOf = (id: string) => id.slice(id.indexOf(' ') + 1)

/** The point on the middle of one side of a box. */
function middleOf(box: Rect, side: Side) {
  const { x, y } = centerOf(box),
    [dx, dy] = steps[side]
  return { x: x + (dx * box.width) / 2, y: y + (dy * box.height) / 2 }
}
/** The side of a box that faces a point. */
function facing(box: Rect, { x, y }: Point): Side {
  const from = centerOf(box)
  const dx = x - from.x,
    dy = y - from.y
  // Past a corner, the side with more way to go.
  const wide = Math.max(0, Math.abs(dx) - box.width / 2),
    high = Math.max(0, Math.abs(dy) - box.height / 2)
  if (wide || high ? wide >= high : Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'left' : 'right'
  return dy < 0 ? 'top' : 'bottom'
}
/** The side of a box that the pointer is closest to. Around its middle it stays as it was. */
function sideAt(box: Rect, at: Point, before: Side): Side {
  const { x, y } = centerOf(box)
  const dx = ((at.x - x) * 2) / box.width,
    dy = ((at.y - y) * 2) / box.height
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 0.35) return before
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right'
  return dy < 0 ? 'top' : 'bottom'
}

function Stage({ editor }: { editor: DiagramEditor }) {
  const state = useSyncExternalStore(editor.subscribe, editor.getState)
  const { flow, picked, more, typing, moving, big, fits } = state
  const picture = state.picture!
  const rf = useReactFlow()
  const touch = useTouch()
  const stage = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(editor.start.height)
  const [pull, startPull] = usePull(editor, stage)

  // After a change everything is in view, with as little movement as possible.
  const settled = useRef({ picture, fits, big, ready: false })
  const settle = useEffectEvent(() => {
    if (!editor.isDrawn || moving) return
    const last = settled.current
    settled.current = { picture, fits, big, ready: true }
    const area = boundsOf(picture)
    const { x, y, width, height: high } = area
    const view = rf.getViewport(),
      room = stage.current!.clientWidth
    const move = (next: typeof view) => {
      if (next.x === view.x && next.y === view.y && next.zoom === view.zoom) return
      void rf.setViewport(next, { duration: isCalm() ? 0 : 180 })
    }
    if (big) {
      if (last.big && fits === last.fits) return
      const { top, bottom } = editor.bars()
      const free = { width: room, height: stage.current!.clientHeight - top - bottom }
      const next = getViewportForBounds(area, free.width, free.height, 0.2, 1.25, '28px')
      const one = picked?.kind === 'box' && picture.boxes.get(picked.id)
      // On a phone the boxes stay large enough for a finger.
      if (touch && next.zoom < 0.8) {
        const { x, y } = centerOf(one || area)
        next.zoom = 0.8
        next.x = free.width / 2 - x * 0.8
        next.y = free.height / 2 - y * 0.8
      }
      return move({ ...next, y: next.y + top })
    }
    const { frame } = picture
    if (!last.ready)
      return setHeight(Math.max(height, (frame.y + frame.height) * view.zoom + view.y + EDGE + FOOT))
    // Everything has the size that it will have in the closed picture. When that changes,
    // or with Undo and Arrange, which can change everything, it goes to its place there.
    const zoom = editor.zoomFor(frame)
    if (fits !== last.fits || last.big || Math.abs(zoom - view.zoom) > 0.01) {
      setHeight(frame.height * zoom + 2 * EDGE + FOOT)
      return move({ x: EDGE - frame.x * zoom, y: EDGE - frame.y * zoom, zoom })
    }
    // Its circles need some room beside the boxes.
    const edge = touch ? EDGE : EDGE + 6
    const next = { ...view }
    next.x += Math.max(0, EDGE - (x * view.zoom + next.x))
    next.x -= Math.max(0, (x + width) * view.zoom + next.x - room + edge)
    next.y += Math.max(0, EDGE - (y * view.zoom + next.y))
    setHeight(Math.max(height, (y + high) * view.zoom + next.y + FOOT))
    move(next)
  })
  useEffect(() => {
    // The canvas has its new size by then.
    const frame = requestAnimationFrame(() => requestAnimationFrame(settle))
    return () => cancelAnimationFrame(frame)
  }, [picture, moving, big, fits, editor.isDrawn])

  const nodes = useMemo(() => {
    const parts = (kind: 'box' | 'group') =>
      [...(kind === 'box' ? picture.boxes : picture.groups)].map(
        ([id, { x, y, width, height, src }]): PartNode => {
          const label = flow?.nameOf(id) ?? ''
          const chosen = picked?.kind === kind && (picked.id === id || (kind === 'box' && more.has(id)))
          const free = !!flow && !(typing?.kind === kind && typing.id === id)
          return {
            id: `${kind} ${id}`,
            type: kind,
            position: (kind === 'box'
              ? moving?.places.get(id)
              : moving?.group?.id === id && moving.group) || { x, y },
            ...{ width, height },
            data: { src, label },
            selected: chosen,
            // A finger scrolls the page over the other boxes.
            draggable: free && (!touch || chosen),
            focusable: !!flow,
            zIndex: kind === 'group' ? -2 : chosen ? 2 : 1,
            ariaRole: 'button',
            ariaLabel: kind === 'box' ? label : `Group ${label}`,
          }
        },
      )
    const area = ({ width, height }: PartNode) => width! * height!
    // A group inside of another one is on top of it.
    return [...parts('group').sort((one, other) => area(other) - area(one)), ...parts('box')]
  }, [picture, flow, picked, more, typing, moving, touch])

  const pointOf = ({ clientX: x, clientY: y }: Pick<MouseEvent, 'clientX' | 'clientY'>) =>
    rf.screenToFlowPosition({ x, y })
  const shared = useMemo(() => ({ editor, pull, startPull }), [editor, pull, startPull])
  const opened = useRef(0)

  // React Flow starts to move a box a few pixels after the press, or many when the mouse
  // is quick. Without that part the box would be behind the pointer.
  const pressed = useRef<Point>({ x: 0, y: 0 }),
    skipped = useRef<Point>({ x: 0, y: 0 })
  const press = ({ clientX: x, clientY: y }: React.MouseEvent) => void (pressed.current = { x, y })
  const moveTo = (node: string, { x, y }: Point) =>
    editor.move(partOf(node), { x: x + skipped.current.x, y: y + skipped.current.y })

  return (
    <Canvas value={shared}>
      <div
        ref={stage}
        className={`diagram-stage${moving || pull ? ' is-moving' : ''}${flow ? '' : ' is-off'}`}
        style={{ height: big ? undefined : height }}
        onPointerDownCapture={press}
        onMouseDownCapture={press}
        onFocus={({ target }) => {
          // The Tab key goes from box to box and from arrow to arrow.
          if (!target.matches(':focus-visible') || !flow) return
          const { id } = target.dataset
          if (id && target.matches('.react-flow__node'))
            editor.pick(
              { kind: target.matches('.react-flow__node-box') ? 'box' : 'group', id: partOf(id) },
              true,
            )
          else if (id && target.matches('.diagram-arrow')) editor.pick({ kind: 'arrow', id }, true)
        }}
        onDoubleClick={(event) => {
          if (!flow || !(event.target as Element).closest('.react-flow__pane, .react-flow__node-group'))
            return
          const at = pointOf(event)
          // Nobody wants a new box right beside another one: that was a near miss.
          const one = closest(picture, at, 28 / rf.getZoom())
          if (one && (one.kind !== 'group' || onTitle(picture, one.id, at))) editor.type(one)
          else if (performance.now() - opened.current > 700) void editor.addAt(at)
        }}
      >
        <ReactFlow
          nodes={nodes}
          edges={noEdges}
          nodeTypes={nodeTypes}
          defaultViewport={editor.start}
          minZoom={0.2}
          maxZoom={2.5}
          onInit={() => {
            editor.pointAt = rf.screenToFlowPosition
            opened.current = performance.now()
            requestAnimationFrame(() => void editor.ready())
          }}
          onNodesChange={(changes) => {
            for (const { id, position } of changes.getByType('position')) if (position) moveTo(id, position)
          }}
          onNodeDragStart={(event, { id, type }) => {
            const from = rf.screenToFlowPosition(pressed.current),
              to = pointOf('touches' in event ? event.touches[0] : event)
            skipped.current = { x: to.x - from.x, y: to.y - from.y }
            editor.grab(partOf(id), type === 'group')
          }}
          onNodeDragStop={(_, { id, position }) => {
            // The last step of a quick move may not have come yet.
            moveTo(id, position)
            editor.drop()
          }}
          onNodeClick={(event, { id: node, type }) => {
            const id = partOf(node)
            if (!flow) editor.pick(null)
            else if (type === 'box' && event.shiftKey) editor.pickMore(id)
            else if (type === 'box') editor.click({ kind: 'box', id })
            else if (onTitle(picture, id, pointOf(event))) editor.click({ kind: 'group', id })
            else editor.pick({ kind: 'group', id })
          }}
          onPaneClick={() => editor.pick(null)}
          nodeDragThreshold={3}
          nodesConnectable={false}
          elementsSelectable={false}
          elevateNodesOnSelect={false}
          selectNodesOnDrag={false}
          disableKeyboardA11y
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
          panOnDrag={big}
          panOnScroll={big}
          zoomOnPinch={big}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={big}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={20} size={1.5} />
          <Arrows />
          <Guides />
          <Wire />
          <Zoom stage={stage} />
        </ReactFlow>
      </div>
    </Canvas>
  )
}

// The circles, lines and outlines keep their size on the screen.
function Zoom({ stage }: { stage: React.RefObject<HTMLDivElement | null> }) {
  const { editor } = useContext(Canvas)
  const { zoom } = useViewport()
  useLayoutEffect(() => {
    editor.zoom = zoom
    stage.current?.style.setProperty('--zoom', String(zoom))
  }, [editor, stage, zoom])
  return null
}

/* Boxes */

function Box({ id: node, data: { src, label }, selected }: NodeProps<PartNode>) {
  const { editor, flow, more, typing, pull, startPull, picture, moving } = useDiagram()
  const id = partOf(node)
  const naming = typing?.kind === 'box' && typing.id === id
  const dots = flow && !naming && !moving && !more.size && (!pull || (!pull.arrow && pull.still.box === id))
  const box = picture?.boxes.get(id)
  return (
    <div className={`diagram-box${selected ? ' is-picked' : ''}${pull?.over === id ? ' is-aim' : ''}`}>
      <img src={src} alt="" draggable={false} />
      {naming && <Field key={id} typing={typing} label={label} />}
      {dots &&
        box &&
        sides.map((side) => (
          <button
            key={side}
            type="button"
            tabIndex={-1}
            className={`diagram-dot nodrag nopan is-${side}`}
            aria-label={`Add a box: ${side}`}
            onPointerDown={(event) => startPull(event, { ...middleOf(box, side), box: id, side })}
            onClick={(event) => {
              event.stopPropagation()
              // The second click of a double click would add another one.
              if (event.detail < 2) void editor.addNext(id, side)
            }}
          >
            <Plus />
          </button>
        ))}
    </div>
  )
}

function Group({ id: node, data: { src }, selected }: NodeProps<PartNode>) {
  const { moving, pull, picture } = useDiagram()
  const id = partOf(node)
  const aim = pull?.ghost ? groupAt(picture!.groups, centerOf(pull.ghost)) : moving?.into
  return (
    <div className={`diagram-box${selected ? ' is-picked' : ''}${aim === id ? ' is-aim' : ''}`}>
      <img src={src} alt="" draggable={false} />
    </div>
  )
}

/** Types the text of a box, an arrow or a group in its place. */
function Field({ typing, label }: { typing: Typing; label: string }) {
  const { editor } = useContext(Canvas)
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const stop = (keep: boolean) => {
    if (done.current) return
    done.current = true
    const { value } = field.current!
    const text = value.trim()
    const focused = document.activeElement === field.current
    editor.finish = undefined
    editor.stopTyping()
    if (keep && text !== label && (text || typing.kind === 'arrow')) editor.rename(typing, text)
    if (focused) editor.focus()
  }
  const start = useEffectEvent(() => {
    const node = field.current!
    editor.finish = () => stop(true)
    node.focus({ preventScroll: true })
    if (typing.typed) node.setSelectionRange(1, 1)
    else node.select()
    return () => {
      // It can be gone from the canvas by a change somewhere else.
      if (!done.current) editor.finish = undefined
    }
  })
  useLayoutEffect(() => start(), [])
  return (
    <textarea
      ref={field}
      className="diagram-text nodrag nopan nowheel"
      rows={1}
      defaultValue={typing.typed ?? label}
      autoCapitalize="sentences"
      autoComplete="off"
      aria-label={fields[typing.kind]}
      onBlur={() => stop(true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      // It has the menu of the browser, for the clipboard.
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') stop(false)
        else if (event.key === 'Enter' && !event.shiftKey) {
          stop(true)
          if ((event.metaKey || event.ctrlKey) && typing.kind === 'box') void editor.addNext(typing.id)
        } else return
        event.preventDefault()
      }}
    />
  )
}

const fields = { box: 'Text of the box', arrow: 'Label of the arrow', group: 'Title of the group' }

/* Arrows */

function Arrows() {
  const { editor, flow, picture, picked, typing, pull, startPull } = useDiagram()
  const { zoom } = useViewport()
  const { arrows, shift, title } = picture!
  const chosen = picked?.kind === 'arrow' && arrows.find(({ id }) => id === picked.id)
  const naming = typing?.kind === 'arrow' && chosen
  const ends = chosen && flow?.arrow(chosen.id)
  const group = typing?.kind === 'group' && picture!.groups.get(typing.id)
  return (
    <ViewportPortal>
      {title && (
        <img
          className="diagram-title"
          src={title.src}
          alt={'Title'}
          style={{ left: title.x - ROOM, top: title.y - ROOM }}
        />
      )}
      <svg className="diagram-arrows">
        {arrows.map((arrow) => {
          const { id, d, strokes, label } = arrow
          const click = () => flow && editor.click({ kind: 'arrow', id })
          return (
            <g
              key={id}
              data-id={id}
              className={`diagram-arrow${chosen && chosen.id === id ? ' is-picked' : ''}${pull?.arrow?.id === id ? ' is-pulled' : ''}`}
              tabIndex={flow ? 0 : -1}
              role="button"
              aria-label={nameOf(flow, id)}
              onClick={click}
            >
              <g transform={`translate(${shift.x},${shift.y})`}>
                <path className="diagram-halo" d={d} />
                {strokes.map(({ tag: Tag, attributes }, i) => (
                  <Tag key={i} {...attributes} />
                ))}
                <path className="diagram-hit" d={d} />
              </g>
              {label && (
                <>
                  <image
                    href={label.src}
                    x={label.x - ROOM}
                    y={label.y - ROOM}
                    width={label.width + 2 * ROOM}
                    height={label.height + 2 * ROOM}
                  />
                  <rect
                    className="diagram-tag"
                    x={label.x}
                    y={label.y}
                    width={label.width}
                    height={label.height}
                    rx="6"
                  />
                </>
              )}
            </g>
          )
        })}
      </svg>
      {group && (
        <div className="diagram-over" key={typing.id}>
          <div style={at(group.title)}>
            <Field typing={typing} label={flow?.nameOf(typing.id) ?? ''} />
          </div>
        </div>
      )}
      {chosen && ends && !pull && (
        <div className="diagram-over" key={chosen.id}>
          {naming ? (
            <div style={at(chosen.middle)}>
              <Field typing={typing} label={ends.label} />
            </div>
          ) : (
            <>
              {!chosen.label && (
                <button
                  type="button"
                  className={'diagram-ghost' + aside(chosen, zoom)}
                  style={at(chosen.middle)}
                  onClick={() => editor.type({ kind: 'arrow', id: chosen.id })}
                >
                  Add label
                </button>
              )}
              {(['from', 'to'] as const).map((end) => {
                const other = end === 'from' ? 'to' : 'from'
                const still = {
                  ...(end === 'from' ? chosen.end : chosen.start),
                  box: ends[other],
                  side: end === 'from' ? chosen.sides.target : chosen.sides.source,
                }
                return (
                  <i
                    key={end}
                    className="diagram-grip nodrag nopan"
                    style={at(end === 'from' ? chosen.start : chosen.end)}
                    onPointerDown={(event) => startPull(event, still, { id: chosen.id, end })}
                  />
                )
              })}
            </>
          )}
        </div>
      )}
    </ViewportPortal>
  )
}

const at = ({ x, y }: Point): CSSProperties => ({ left: x, top: y })

// On a short arrow the button goes next to the line, so that both ends stay free.
function aside({ start, end }: ArrowPart, zoom: number) {
  const wide = Math.abs(end.x - start.x) * zoom,
    high = Math.abs(end.y - start.y) * zoom
  return wide > 130 || high > 72 ? '' : wide > high ? ' is-above' : ' is-beside'
}

function nameOf(flow: ReturnType<DiagramEditor['getState']>['flow'], id: string) {
  const arrow = flow?.arrow(id)
  if (!arrow) return
  const { from, to, label } = arrow
  return `Arrow from ${flow!.nameOf(from)} to ${flow!.nameOf(to)}${label && ': ' + label}`
}

// The lines that a moving box is in line with others on.
function Guides() {
  const { moving, picture } = useDiagram()
  const { x, y } = moving?.guides ?? {}
  if (x === undefined && y === undefined) return null
  const all = boundsOf(picture!)
  return (
    <ViewportPortal>
      <svg className="diagram-guides">
        {x !== undefined && <path d={`M${x},${all.y - 30}V${all.y + all.height + 30}`} />}
        {y !== undefined && <path d={`M${all.x - 30},${y}H${all.x + all.width + 30}`} />}
      </svg>
    </ViewportPortal>
  )
}

/* Drawing an arrow */

const at4: Record<Side, Position> = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom,
}

// The arrow while it is drawn: with right angles, up to the border of a box.
function Wire() {
  const { pull } = useContext(Canvas)
  const { zoom } = useViewport()
  if (!pull) return null
  const { still, end, over, ghost, arrow } = pull
  const [from, to] = arrow?.end === 'from' ? [end, still] : [still, end]
  const [line] = getSmoothStepPath({
    sourceX: from.x,
    sourceY: from.y,
    sourcePosition: at4[from.side],
    targetX: to.x,
    targetY: to.y,
    targetPosition: at4[to.side],
    borderRadius: 5,
    offset: 18,
  })
  const [dx, dy] = steps[to.side],
    size = 7 / zoom
  // The head points at the side that the arrow reaches.
  const head = [
    [0, 0],
    [dx * size * 1.4 + dy * size * 0.8, dy * size * 1.4 + dx * size * 0.8],
    [dx * size * 1.4 - dy * size * 0.8, dy * size * 1.4 - dx * size * 0.8],
  ].map(([x, y]) => `${to.x + x},${to.y + y}`)
  return (
    <ViewportPortal>
      <svg className="diagram-wire">
        {ghost && <rect {...ghost} rx="4" />}
        <path d={line} />
        <polygon points={head.join(' ')} />
        {over && <circle cx={end.x} cy={end.y} r={4.5 / zoom} />}
      </svg>
    </ViewportPortal>
  )
}

// Where the end of an arrow goes with the pointer.
function follow(
  editor: DiagramEditor,
  page: DOMRect,
  { still, arrow }: Pick<Pull, 'still' | 'arrow'>,
  { clientX, clientY }: PointerEvent,
  last?: Pull,
): Pull {
  const { boxes } = editor.getState().picture!
  const point = editor.pointAt({ x: clientX, y: clientY })
  const near = [...boxes]
    .map(([id, box]) => ({ id, box, far: distance(box, point) }))
    .filter(({ id, far }) => far * editor.zoom <= REACH && (arrow || id !== still.box))
    .sort((one, other) => one.far - other.far)[0] as { id: string; box: Rect } | undefined
  if (near) {
    const { id, box } = near
    const before = last?.over === id ? last.end.side : facing(box, still)
    const side = sideAt(box, point, before)
    return { still, arrow, over: id, end: { ...middleOf(box, side), side } }
  }
  const own = boxes.get(still.box) ?? { ...still, width: 0, height: 0 }
  const ghost = { ...newBox, x: point.x - newBox.width / 2, y: point.y - newBox.height / 2 }
  const outside = meet(
    { x: clientX, y: clientY, width: 0, height: 0 },
    { x: page.left, y: page.top, width: page.width, height: page.height },
    60,
  )
  if (arrow || !outside || meet(ghost, own, 12)) {
    const side = opposite[facing({ ...own, x: still.x - 1, y: still.y - 1, width: 2, height: 2 }, point)]
    return { still, arrow, end: { ...point, side } }
  }
  const side = facing(ghost, still)
  return { still, arrow, ghost, end: { ...middleOf(ghost, side), side } }
}

function finish(editor: DiagramEditor, { still, end, over, ghost, arrow }: Pull) {
  if (arrow) {
    if (over) void editor.redirect(arrow.id, arrow.end, over, end.side)
  } else if (over) void editor.connect(still.box, over, { source: still.side, target: end.side })
  else if (ghost)
    void editor.addAt(centerOf(ghost), 'square', still.box, { source: still.side, target: end.side })
}

/**
 * Draws an arrow from a circle of a box, or takes one end of an arrow to another box. The
 * end jumps to the border of a box as soon as the pointer is near it.
 */
function usePull(editor: DiagramEditor, stage: React.RefObject<HTMLDivElement | null>) {
  const [pull, setPull] = useState<Pull | null>(null)

  const start = useMemo(
    () => (event: Press, still: Pull['still'], arrow?: Pull['arrow']) => {
      if (event.button !== 0 || !event.isPrimary) return
      event.stopPropagation()
      // The page would scroll, and the box would lose the focus.
      event.preventDefault()
      const { pointerId, clientX, clientY } = event
      const events = new AbortController()
      const { signal } = events
      let last: Pull | undefined
      const end = () => {
        events.abort()
        setPull(null)
      }
      const listen = (type: string, run: (event: PointerEvent) => void) =>
        window.addEventListener(
          type,
          (event) => {
            if (event instanceof PointerEvent && event.pointerId === pointerId) run(event)
          },
          { signal },
        )
      listen('pointermove', (event) => {
        if (!last && Math.hypot(event.clientX - clientX, event.clientY - clientY) < 4) return
        last = follow(editor, stage.current!.getBoundingClientRect(), { still, arrow }, event, last)
        setPull(last)
      })
      listen('pointerup', () => {
        const done = last
        end()
        if (!done) return
        // The click that follows would add a box beside this one.
        const swallow = (event: Event) => event.stopPropagation()
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }))
        finish(editor, done)
      })
      listen('pointercancel', end)
      window.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          end()
        },
        { signal, capture: true },
      )
    },
    [editor, stage],
  )
  return [pull, start] as const
}
