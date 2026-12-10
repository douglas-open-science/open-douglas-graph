import type { ContentDetails } from "../../plugins/emitters/contentIndex"
import {
  SimulationNodeDatum,
  SimulationLinkDatum,
  Simulation,
  forceSimulation,
  forceManyBody,
  forceCenter,
  forceLink,
  forceCollide,
  forceRadial,
  forceX,
  forceY,
  zoomIdentity,
  select,
  drag,
  zoom,
} from "d3"
import { Text, Graphics, Application, Container, Circle } from "pixi.js"
import { Group as TweenGroup, Tween as Tweened } from "@tweenjs/tween.js"
import { registerEscapeHandler, removeAllChildren } from "./util"
import { FullSlug, SimpleSlug, getFullSlug, resolveRelative, simplifySlug } from "../../util/path"
import { D3Config } from "../Graph"

type GraphicsInfo = {
  color: string
  gfx: Graphics
  alpha: number
  active: boolean
}

type NodeData = {
  id: SimpleSlug
  text: string
  tags: string[]
} & SimulationNodeDatum

type SimpleLinkData = {
  source: SimpleSlug
  target: SimpleSlug
}

type LinkData = {
  source: NodeData
  target: NodeData
} & SimulationLinkDatum<NodeData>

type LinkRenderData = GraphicsInfo & {
  simulationData: LinkData
}

type NodeRenderData = GraphicsInfo & {
  simulationData: NodeData
  label: Text
}

const localStorageKey = "graph-visited"
function getVisited(): Set<SimpleSlug> {
  return new Set(JSON.parse(localStorage.getItem(localStorageKey) ?? "[]"))
}

function addToVisited(slug: SimpleSlug) {
  const visited = getVisited()
  visited.add(slug)
  localStorage.setItem(localStorageKey, JSON.stringify([...visited]))
}

type TweenNode = {
  update: (time: number) => void
  stop: () => void
}

// Node colour map: maps each type/ tag to a CSS variable defined in custom.scss.
// The first matching tag on a node wins; nodes with no matching tag fall back to
// --gray. Edit this table when the type taxonomy changes. Edit the CSS variable
// values in custom.scss to adjust the colours for each category.
// Colours use the Okabe-Ito palette — designed to be distinguishable under the
// three most common forms of colour vision deficiency (CVD). Shape differentiation
// (nodeShapeMap below) provides a redundant non-colour channel per WCAG 1.4.1.
const nodeColorMap: Record<string, string> = {
  // Standards — blue
  "type/fileformat":    "--color-node-standard",
  "type/ontology":      "--color-node-standard",
  "type/datamodel":     "--color-node-standard",
  "type/protocol":      "--color-node-standard",
  // Resources — teal
  "type/repository":    "--color-node-resource",
  "type/tool":          "--color-node-resource",
  // Governance — vermillion
  "type/policy":        "--color-node-governance",
  "type/principles":    "--color-node-governance",
  "type/network":       "--color-node-governance",
  "type/working-group": "--color-node-governance",
  "type/authority":     "--color-node-governance",
  // Actors — reddish-purple
  "type/institute":     "--color-node-actor",
  "type/consortium":    "--color-node-actor",
  "type/programme":     "--color-node-actor",
  "type/biobank":       "--color-node-actor",
  "type/facility":      "--color-node-actor",
}

// Node shape map: maps each type/ tag to a geometric shape, providing a
// colour-independent visual channel for CVD accessibility (WCAG 1.4.1).
// The first matching tag wins; unmatched nodes fall back to "circle".
// Keep in sync with nodeColorMap above and with the SVG legend in Graph.tsx.
type NodeShape = "circle" | "square" | "diamond" | "triangle"
const nodeShapeMap: Record<string, NodeShape> = {
  // Standards → square (structured, formally defined)
  "type/fileformat":    "square",
  "type/ontology":      "square",
  "type/datamodel":     "square",
  "type/protocol":      "square",
  // Resources → diamond (versatile, tool-oriented)
  "type/repository":    "diamond",
  "type/tool":          "diamond",
  // Governance → triangle (directional, policy-setting)
  "type/policy":        "triangle",
  "type/principles":    "triangle",
  "type/network":       "triangle",
  "type/working-group": "triangle",
  "type/authority":     "triangle",
  // Actors → circle (people and organisations — the default shape)
  "type/institute":     "circle",
  "type/consortium":    "circle",
  "type/programme":     "circle",
  "type/biobank":       "circle",
  "type/facility":      "circle",
}

async function renderGraph(graph: HTMLElement, fullSlug: FullSlug) {
  const slug = simplifySlug(fullSlug)
  const visited = getVisited()
  removeAllChildren(graph)

  let {
    drag: enableDrag,
    zoom: enableZoom,
    depth,
    scale,
    repelForce,
    centerForce,
    linkDistance,
    fontSize,
    removeTags,
    showTags,
    focusOnHover,
    enableRadial,
    initialZoom = 1.3,
  } = JSON.parse(graph.dataset["cfg"]!) as D3Config

  // Local/side-graphs (depth >= 0: a bounded neighbourhood around the current
  // node, or the seeded set on tag/perspective pages) show all node labels at
  // full opacity — the neighbourhood is small and centred, so there is no need
  // to hover to reveal labels. The global/hero graph (depth -1, whole vault)
  // keeps the zoom-driven fade so hundreds of labels do not overwhelm the view.
  // Captured here because `depth` is mutated by the seeding block and BFS below.
  const labelsAlwaysVisible = depth >= 0

  const data: Map<SimpleSlug, ContentDetails> = new Map(
    Object.entries<ContentDetails>(await fetchData)
      .filter(([_, v]) => !v.hideInGraph)
      .map(([k, v]) => [simplifySlug(k as FullSlug), v]),
  )
  const links: SimpleLinkData[] = []
  const tags: SimpleSlug[] = []
  const validLinks = new Set(data.keys())

  const tweens = new Map<string, TweenNode>()
  for (const [source, details] of data.entries()) {
    const outgoing = details.links ?? []

    for (const dest of outgoing) {
      if (validLinks.has(dest)) {
        links.push({ source: source, target: dest })
      }
    }

    if (showTags) {
      const localTags = details.tags
        .filter((tag) => !removeTags.includes(tag))
        .map((tag) => simplifySlug(("tags/" + tag) as FullSlug))

      tags.push(...localTags.filter((tag) => !tags.includes(tag)))

      for (const tag of localTags) {
        links.push({ source: source, target: tag })
      }
    }
  }

  // Tag overview pages, perspective pages, and other hidden pages need special
  // seeding so the graph shows something useful rather than an empty canvas.
  let initialSeeds: SimpleSlug[] = [slug]
  if (depth >= 0) {
    if (slug.startsWith("tags/")) {
      // Tag overview page: seed from all content nodes carrying this tag.
      // The tag page is in the data map but has no outgoing content links.
      const tagName = slug.substring("tags/".length)
      const taggedNodes = [...data.entries()]
        .filter(([_, details]) => details.tags?.includes(tagName))
        .map(([id]) => id)
      if (taggedNodes.length > 0) {
        initialSeeds = taggedNodes
        depth = 0
        initialZoom = 1
      }
    } else if (!data.has(slug)) {
      // Hidden page (e.g. perspective): seed from the page's outgoing wikilinks.
      const allData = await fetchData
      const hiddenEntry = Object.entries<ContentDetails>(allData)
        .find(([k]) => simplifySlug(k as FullSlug) === slug)
      if (hiddenEntry) {
        const pageLinks = (hiddenEntry[1].links ?? []).filter((l) => data.has(l))
        if (pageLinks.length > 0) {
          initialSeeds = pageLinks
          depth = 0
          initialZoom = 1
        }
      }
    }
  }

  const neighbourhood = new Set<SimpleSlug>()
  const wl: (SimpleSlug | "__SENTINEL")[] = [...initialSeeds, "__SENTINEL"]
  if (depth >= 0) {
    while (depth >= 0 && wl.length > 0) {
      // compute neighbours
      const cur = wl.shift()!
      if (cur === "__SENTINEL") {
        depth--
        wl.push("__SENTINEL")
      } else {
        neighbourhood.add(cur)
        const outgoing = links.filter((l) => l.source === cur)
        const incoming = links.filter((l) => l.target === cur)
        wl.push(...outgoing.map((l) => l.target), ...incoming.map((l) => l.source))
      }
    }
  } else {
    validLinks.forEach((id) => neighbourhood.add(id))
    if (showTags) tags.forEach((tag) => neighbourhood.add(tag))
  }

  const nodes = [...neighbourhood].map((url) => {
    const text = url.startsWith("tags/") ? "#" + url.substring(5) : (data.get(url)?.title ?? url)
    return {
      id: url,
      text,
      tags: data.get(url)?.tags ?? [],
    }
  })
  const graphData: { nodes: NodeData[]; links: LinkData[] } = {
    nodes,
    links: links
      .filter((l) => neighbourhood.has(l.source) && neighbourhood.has(l.target))
      .map((l) => ({
        source: nodes.find((n) => n.id === l.source)!,
        target: nodes.find((n) => n.id === l.target)!,
      })),
  }

  const width = graph.offsetWidth
  const height = Math.max(graph.offsetHeight, 250)

  // we virtualize the simulation and use pixi to actually render it
  const simulation: Simulation<NodeData, LinkData> = forceSimulation<NodeData>(graphData.nodes)
    .force("charge", forceManyBody().strength(-100 * repelForce))
    .force("center", forceCenter().strength(centerForce))
    .force("link", forceLink(graphData.links).distance(linkDistance))
    .force("collide", forceCollide<NodeData>((n) => nodeRadius(n)).iterations(3))
    .force("x", forceX(0).strength(0.02))   // gravity — keeps disconnected nodes centred and pulls clusters inward
    .force("y", forceY(0).strength(0.02))

  const radius = (Math.min(width, height) / 2) * 0.8
  if (enableRadial) simulation.force("radial", forceRadial(radius).strength(0.2))

  // precompute style prop strings as pixi doesn't support css variables
  const cssVars = [
    "--secondary",
    "--tertiary",
    "--gray",
    "--light",
    "--lightgray",
    "--dark",
    "--darkgray",
    "--bodyFont",
  ] as const
  const computedStyleMap = cssVars.reduce(
    (acc, key) => {
      acc[key] = getComputedStyle(document.documentElement).getPropertyValue(key)
      return acc
    },
    {} as Record<(typeof cssVars)[number], string>,
  )

  // Resolve node colour CSS variable values each render so theme changes are
  // reflected when the graph re-renders on themechange.
  const nodeStyle = getComputedStyle(document.documentElement)
  const resolvedNodeColors: Record<string, string> = {}
  for (const [tag, cssVar] of Object.entries(nodeColorMap)) {
    const val = nodeStyle.getPropertyValue(cssVar).trim()
    if (val) resolvedNodeColors[tag] = val
  }

  // Returns the type-based fill colour for a node.
  //
  // Fill colour is determined purely by category (the type/ tag on the node).
  // The current-page node (nodeId === slug) is NOT special-cased here — it
  // receives the same colour as any other node of its type. Visual distinction
  // for the current page is handled by a --secondary stroke ring added to the
  // Pixi Graphics object in the node initialisation loop below, keeping fill
  // ("what category am I") and stroke ("am I the page you are on") as
  // independent concerns. Previously the current node returned --secondary as
  // its fill, overriding its type colour and making it look like an untyped or
  // differently-categorised node. Untagged nodes fall back to --gray.
  const color = (d: NodeData) => {
    for (const tag of d.tags) {
      const c = resolvedNodeColors[tag]
      if (c) return c
    }
    return computedStyleMap["--gray"]
  }

  // Returns the geometric shape for a node based on its type/ tag.
  // Tag nodes (id starts with "tags/") have no type/ tags and always use circle.
  const shape = (d: NodeData): NodeShape => {
    for (const tag of d.tags) {
      const s = nodeShapeMap[tag]
      if (s) return s
    }
    return "circle"
  }

  function nodeRadius(d: NodeData) {
    const numLinks = graphData.links.filter(
      (l) => l.source.id === d.id || l.target.id === d.id,
    ).length
    return 2 + Math.sqrt(numLinks)
  }

  let hoveredNodeId: string | null = null
  let hoveredNeighbours: Set<string> = new Set()
  const linkRenderData: LinkRenderData[] = []
  const nodeRenderData: NodeRenderData[] = []
  function updateHoverInfo(newHoveredId: string | null) {
    hoveredNodeId = newHoveredId

    if (newHoveredId === null) {
      hoveredNeighbours = new Set()
      for (const n of nodeRenderData) {
        n.active = false
      }

      for (const l of linkRenderData) {
        l.active = false
      }
    } else {
      hoveredNeighbours = new Set()
      for (const l of linkRenderData) {
        const linkData = l.simulationData
        if (linkData.source.id === newHoveredId || linkData.target.id === newHoveredId) {
          hoveredNeighbours.add(linkData.source.id)
          hoveredNeighbours.add(linkData.target.id)
        }

        l.active = linkData.source.id === newHoveredId || linkData.target.id === newHoveredId
      }

      for (const n of nodeRenderData) {
        n.active = hoveredNeighbours.has(n.simulationData.id)
      }
    }
  }

  let dragStartTime = 0
  let dragging = false

  function renderLinks() {
    tweens.get("link")?.stop()
    const tweenGroup = new TweenGroup()

    for (const l of linkRenderData) {
      let alpha = 1

      // if we are hovering over a node, we want to highlight the immediate neighbours
      // with full alpha and the rest with default alpha
      if (hoveredNodeId) {
        alpha = l.active ? 1 : 0.2
      }

      l.color = l.active ? computedStyleMap["--gray"] : computedStyleMap["--lightgray"]
      tweenGroup.add(new Tweened<LinkRenderData>(l).to({ alpha }, 200))
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("link", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  // hiding labels of nodes with certain tags
  const hiddenLabelTags = new Set([
    "ResearchObjectType:publication",
    "ResearchObjectType:preprint",
    "ResearchObjectType:postprint",
    "ResearchObjectType:poster",
    "ResearchObjectType:presentation",
    "ResearchObjectType:pre-registration",
    "ResearchObjectType:news-article",
    "ResearchObjectType:multimedia",
  ].map((t) => normalizeTag(t)))

  function normalizeTag(tag: string): string {
    return tag.replace(/^#/, "").replace(/^tags\//, "").trim().toLowerCase()
  }

  function getDetailsForId(id: string | undefined) {
    if (!id) return undefined
    const direct = data.get(id as never)
    if (direct) return direct

    const normalizedId = id.replace(/^\/|\/$/g, "")
    for (const [key, value] of data.entries()) {
      const k = String(key).replace(/^\/|\/$/g, "")
      if (k === normalizedId || k.replace(/\/index$/, "") === normalizedId) {
        return value
      }
    }
    return undefined
  }

  function hasHiddenLabelTag(n: (typeof nodeRenderData)[number]): boolean {
    const sim = n.simulationData as unknown as { id?: string; tags?: string[] } | undefined
    const rawTags: string[] =
      sim?.tags ??
      (sim?.id ? data.get(sim.id as never)?.tags : undefined) ??
      []

    return rawTags.some((tag) => hiddenLabelTags.has(normalizeTag(tag)))
  }

  function renderLabels() {
    tweens.get("label")?.stop()
    const tweenGroup = new TweenGroup()

    const defaultScale = 1 / scale
    const activeScale = defaultScale * 1.1
    // On local/side-graphs labels stay fully visible at rest (labelsAlwaysVisible).
    // On the hero/global graph (depth -1) labels stay fully hidden at rest,
    // regardless of zoom level, and are revealed only by hovering a node or its
    // direct neighbours (the `n.active` branch below). Previously this used a
    // zoom-driven formula so labels faded in gradually above zoom level 1; that
    // left labels semitransparent at rest whenever the user had zoomed in, and
    // just as semitransparent for anything hovering did not mark active.
    // Resting opacity is now a hard 0 instead.
    const restingAlpha = labelsAlwaysVisible ? 1 : 0

    for (const n of nodeRenderData) {
      // Show labels for the hovered node AND all direct neighbours.
      // n.active is set to true for both by updateHoverInfo().
      // Upstream only showed the exact hovered node (hoveredNodeId === nodeId).

      // Also hide tags
      const hideLabel = hasHiddenLabelTag(n)
      if (n.label?.text === "Isabel O.L. Bacellar") {
        const sim = n.simulationData as unknown as Record<string, unknown> | undefined
        console.log("simulationData keys:", sim ? Object.keys(sim) : null)
        console.log("simulationData:", sim)
      }



      if (n.active) {
        tweenGroup.add(
          new Tweened<Text>(n.label).to(
            {
              // Use `0` to keep hidden even on hover/active, or `hideLabel ? 0 : 1` to reveal on hover
              alpha: 1,
              scale: { x: activeScale, y: activeScale },
            },
            100,
          ),
        )
      } else {
        tweenGroup.add(
          new Tweened<Text>(n.label).to(
            {
              alpha: hideLabel ? 0 : restingAlpha,
              scale: { x: defaultScale, y: defaultScale },
            },
            100,
          ),
        )
      }
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("label", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  function renderNodes() {
    tweens.get("hover")?.stop()

    const tweenGroup = new TweenGroup()
    for (const n of nodeRenderData) {
      let alpha = 1

      // if we are hovering over a node, we want to highlight the immediate neighbours
      if (hoveredNodeId !== null && focusOnHover) {
        alpha = n.active ? 1 : 0.2
      }

      tweenGroup.add(new Tweened<Graphics>(n.gfx, tweenGroup).to({ alpha }, 200))
    }

    tweenGroup.getAll().forEach((tw) => tw.start())
    tweens.set("hover", {
      update: tweenGroup.update.bind(tweenGroup),
      stop() {
        tweenGroup.getAll().forEach((tw) => tw.stop())
      },
    })
  }

  function renderPixiFromD3() {
    renderNodes()
    renderLinks()
    renderLabels()
  }

  tweens.forEach((tween) => tween.stop())
  tweens.clear()

  const app = new Application()
  await app.init({
    width,
    height,
    antialias: true,
    autoStart: false,
    autoDensity: true,
    backgroundAlpha: 0,
    preference: "webgpu",
    resolution: window.devicePixelRatio,
    eventMode: "static",
  })
  graph.appendChild(app.canvas)

  const stage = app.stage
  stage.interactive = false

  const labelsContainer = new Container<Text>({ zIndex: 3, isRenderGroup: true })
  const nodesContainer = new Container<Graphics>({ zIndex: 2, isRenderGroup: true })
  const linkContainer = new Container<Graphics>({ zIndex: 1, isRenderGroup: true })
  stage.addChild(nodesContainer, labelsContainer, linkContainer)

  for (const n of graphData.nodes) {
    const nodeId = n.id

    const label = new Text({
      interactive: false,
      eventMode: "none",
      text: n.text,
      // Local/side-graphs start labels fully visible; the global/hero graph
      // starts them hidden and reveals via zoom/hover (labelsAlwaysVisible).
      // renderLabels() is only called on hover, so without this initial value a
      // local graph would show no labels until the first hover.
      alpha: labelsAlwaysVisible ? 1 : 0,
      anchor: { x: 0.5, y: 1.2 },
      style: {
        fontSize: fontSize * 15,
        fill: computedStyleMap["--dark"],
        fontFamily: computedStyleMap["--bodyFont"],
      },
      resolution: window.devicePixelRatio * 4,
    })
    label.scale.set(1 / scale)

    let oldLabelOpacity = 0
    const isTagNode = nodeId.startsWith("tags/")
    const r = nodeRadius(n)
    // Tag nodes carry no type/ tag and always draw as circles.
    const nodeShape: NodeShape = isTagNode ? "circle" : shape(n)

    const gfx = new Graphics({
      interactive: true,
      label: nodeId,
      eventMode: "static",
      hitArea: new Circle(0, 0, r),
      cursor: "pointer",
    })

    // Draw shape — colour-independent visual channel for CVD accessibility.
    // Area is normalised so all four shapes appear at comparable visual weight.
    // The hitArea remains a circle for consistent pointer interaction across shapes.
    switch (nodeShape) {
      case "square":
        // side ≈ 1.8r → area ≈ 3.24r² ≈ πr²
        gfx.rect(-r * 0.9, -r * 0.9, r * 1.8, r * 1.8)
        break
      case "diamond":
        // half-diagonals 1.25r × 1.05r → area ≈ 2.6r² (slightly slimmer, visually distinct)
        gfx.poly([0, -r * 1.25, r * 1.05, 0, 0, r * 1.25, -r * 1.05, 0])
        break
      case "triangle":
        // equilateral-ish pointing up → area ≈ 3.0r²
        gfx.poly([0, -r * 1.35, r * 1.15, r * 0.65, -r * 1.15, r * 0.65])
        break
      default: // circle
        gfx.circle(0, 0, r)
    }

    gfx
      .fill({ color: isTagNode ? computedStyleMap["--light"] : color(n) })
      .on("pointerover", (e) => {
        updateHoverInfo(e.target.label)
        oldLabelOpacity = label.alpha
        if (!dragging) {
          renderPixiFromD3()
        }
      })
      .on("pointerleave", () => {
        updateHoverInfo(null)
        // Only restore the label's pre-hover opacity when NOT dragging. The
        // restore exists to undo the hover preview on a normal mouse-off. During
        // a drag the cursor often slips off the dragged node's hitArea, firing
        // pointerleave mid-drag; running the restore there snapped the dragged
        // node's own label back to its faded pre-hover value (≈0 on the hero
        // graph) while its neighbours — which receive no pointerleave — stayed
        // opaque. Guarding the restore (like the render below) leaves the
        // dragged node's label as the active-state tween set it; the correct
        // resting opacity is re-established when the drag ends.
        if (!dragging) {
          label.alpha = oldLabelOpacity
          renderPixiFromD3()
        }
      })

    // Stroke rings distinguish special node kinds from regular content nodes.
    // Tag nodes (upstream behaviour, unchanged): 2px --tertiary ring.
    // Current-page node: 2px --secondary ring. The stroke makes the page you
    // are currently viewing identifiable without overriding its fill colour.
    // Previously the current node used --secondary as its fill, which erased
    // its category colour entirely. Separating fill (category) from stroke
    // ("current page") preserves both pieces of information simultaneously.
    if (isTagNode) {
      gfx.stroke({ width: 2, color: computedStyleMap["--tertiary"] })
    } else if (nodeId === slug) {
      gfx.stroke({ width: 2, color: computedStyleMap["--secondary"] })
    }

    nodesContainer.addChild(gfx)
    labelsContainer.addChild(label)

    const nodeRenderDatum: NodeRenderData = {
      simulationData: n,
      gfx,
      label,
      color: color(n),
      alpha: 1,
      active: false,
    }

    if (hasHiddenLabelTag(nodeRenderDatum)) {
      label.alpha = 0
    }

    nodeRenderData.push(nodeRenderDatum)
  }

  for (const l of graphData.links) {
    const gfx = new Graphics({ interactive: false, eventMode: "none" })
    linkContainer.addChild(gfx)

    const linkRenderDatum: LinkRenderData = {
      simulationData: l,
      gfx,
      color: computedStyleMap["--lightgray"],
      alpha: 1,
      active: false,
    }

    linkRenderData.push(linkRenderDatum)
  }

  let currentTransform = zoomIdentity
  if (enableDrag) {
    select<HTMLCanvasElement, NodeData | undefined>(app.canvas).call(
      drag<HTMLCanvasElement, NodeData | undefined>()
        .container(() => app.canvas)
        .subject(() => graphData.nodes.find((n) => n.id === hoveredNodeId))
        .on("start", function dragstarted(event) {
          if (!event.active) simulation.alphaTarget(1).restart()
          event.subject.fx = event.subject.x
          event.subject.fy = event.subject.y
          event.subject.__initialDragPos = {
            x: event.subject.x,
            y: event.subject.y,
            fx: event.subject.fx,
            fy: event.subject.fy,
          }
          dragStartTime = Date.now()
          dragging = true
        })
        .on("drag", function dragged(event) {
          const initPos = event.subject.__initialDragPos
          event.subject.fx = initPos.x + (event.x - initPos.x) / currentTransform.k
          event.subject.fy = initPos.y + (event.y - initPos.y) / currentTransform.k
        })
        .on("end", function dragended(event) {
          if (!event.active) simulation.alphaTarget(0)
          event.subject.fx = null
          event.subject.fy = null
          dragging = false

          // if the time between mousedown and mouseup is short, we consider it a click
          if (Date.now() - dragStartTime < 500) {
            const node = graphData.nodes.find((n) => n.id === event.subject.id) as NodeData
            const targ = resolveRelative(fullSlug, node.id)
            window.spaNavigate(new URL(targ, window.location.toString()))
          }
        }),
    )
  } else {
    for (const node of nodeRenderData) {
      node.gfx.on("click", () => {
        const targ = resolveRelative(fullSlug, node.simulationData.id)
        window.spaNavigate(new URL(targ, window.location.toString()))
      })
    }
  }

  if (enableZoom) {
    const zoomBehavior = zoom<HTMLCanvasElement, NodeData>()
      .extent([
        [0, 0],
        [width, height],
      ])
      .scaleExtent([0.25, 4])
      .on("zoom", ({ transform }) => {
        currentTransform = transform
        stage.scale.set(transform.k, transform.k)
        stage.position.set(transform.x, transform.y)

        // Zoom no longer changes label opacity. Local/side-graphs keep labels
        // fully visible (labelsAlwaysVisible); the hero/global graph keeps
        // non-active labels hidden at every zoom level, so only renderLabels()'s
        // hover-driven `n.active` tween ever brings a label to full opacity.
        const scaleOpacity = labelsAlwaysVisible ? 1 : 0
        const activeNodes = nodeRenderData.filter((n) => n.active).flatMap((n) => n.label)

        for (const label of labelsContainer.children) {
          const datum = nodeRenderData.find((d) => d.label === label)
          if (datum && hasHiddenLabelTag(datum) && !datum.active) {
            label.alpha = 0
            continue
          }

          if (!activeNodes.includes(label)) {
            label.alpha = scaleOpacity
          }
        }
      })

    const canvasSelection = select<HTMLCanvasElement, NodeData>(app.canvas)
    canvasSelection.call(zoomBehavior)

    // Apply initial zoom centred on the canvas midpoint.
    // tx = (width/2)(1 - k) and ty = (height/2)(1 - k) ensure the centre
    // pixel maps to itself after scaling.
    if (initialZoom !== 1) {
      const tx = (width / 2) * (1 - initialZoom)
      const ty = (height / 2) * (1 - initialZoom)
      canvasSelection.call(
        zoomBehavior.transform,
        zoomIdentity.translate(tx, ty).scale(initialZoom),
      )
    }
  }

  let stopAnimation = false
  function animate(time: number) {
    if (stopAnimation) return
    for (const n of nodeRenderData) {
      const { x, y } = n.simulationData
      if (!x || !y) continue
      n.gfx.position.set(x + width / 2, y + height / 2)
      if (n.label) {
        n.label.position.set(x + width / 2, y + height / 2)
      }
    }

    for (const l of linkRenderData) {
      const linkData = l.simulationData
      l.gfx.clear()
      l.gfx.moveTo(linkData.source.x! + width / 2, linkData.source.y! + height / 2)
      l.gfx
        .lineTo(linkData.target.x! + width / 2, linkData.target.y! + height / 2)
        .stroke({ alpha: l.alpha, width: 1, color: l.color })
    }

    tweens.forEach((t) => t.update(time))
    app.renderer.render(stage)
    requestAnimationFrame(animate)
  }

  requestAnimationFrame(animate)
  return () => {
    stopAnimation = true
    app.destroy()
  }
}

let localGraphCleanups: (() => void)[] = []
let globalGraphCleanups: (() => void)[] = []

function cleanupLocalGraphs() {
  for (const cleanup of localGraphCleanups) {
    cleanup()
  }
  localGraphCleanups = []
}

function cleanupGlobalGraphs() {
  for (const cleanup of globalGraphCleanups) {
    cleanup()
  }
  globalGraphCleanups = []
}

document.addEventListener("nav", async (e: CustomEventMap["nav"]) => {
  const slug = e.detail.url
  addToVisited(simplifySlug(slug))

  async function renderLocalGraph() {
    cleanupLocalGraphs()
    const localGraphContainers = document.getElementsByClassName("graph-container")
    for (const container of localGraphContainers) {
      localGraphCleanups.push(await renderGraph(container as HTMLElement, slug))
    }
    const heroGraphContainers = document.getElementsByClassName("hero-graph-container")
    // Hero graph: full-vault graph embedded directly in content (e.g. index.md).
    // Uses the same renderGraph() path as the local graph; cleanup is shared.
    for (const container of heroGraphContainers) {
      localGraphCleanups.push(await renderGraph(container as HTMLElement, slug))
    }
  }

  await renderLocalGraph()
  const handleThemeChange = () => {
    void renderLocalGraph()
  }

  document.addEventListener("themechange", handleThemeChange)
  window.addCleanup(() => {
    document.removeEventListener("themechange", handleThemeChange)
  })

  const containers = [...document.getElementsByClassName("global-graph-outer")] as HTMLElement[]
  async function renderGlobalGraph() {
    const slug = getFullSlug(window)
    for (const container of containers) {
      container.classList.add("active")
      const sidebar = container.closest(".sidebar") as HTMLElement
      if (sidebar) {
        sidebar.style.zIndex = "1"
      }

      const graphContainer = container.querySelector(".global-graph-container") as HTMLElement
      registerEscapeHandler(container, hideGlobalGraph)
      if (graphContainer) {
        globalGraphCleanups.push(await renderGraph(graphContainer, slug))
      }
    }
  }

  function hideGlobalGraph() {
    cleanupGlobalGraphs()
    for (const container of containers) {
      container.classList.remove("active")
      const sidebar = container.closest(".sidebar") as HTMLElement
      if (sidebar) {
        sidebar.style.zIndex = ""
      }
    }
  }

  async function shortcutHandler(e: HTMLElementEventMap["keydown"]) {
    if (e.key === "g" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      e.preventDefault()
      const anyGlobalGraphOpen = containers.some((container) =>
        container.classList.contains("active"),
      )
      anyGlobalGraphOpen ? hideGlobalGraph() : renderGlobalGraph()
    }
  }

  const containerIcons = document.getElementsByClassName("global-graph-icon")
  Array.from(containerIcons).forEach((icon) => {
    icon.addEventListener("click", renderGlobalGraph)
    window.addCleanup(() => icon.removeEventListener("click", renderGlobalGraph))
  })

  document.addEventListener("keydown", shortcutHandler)
  window.addCleanup(() => {
    document.removeEventListener("keydown", shortcutHandler)
    cleanupLocalGraphs()
    cleanupGlobalGraphs()
  })
})
