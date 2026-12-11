import { PageLayout, SharedLayout } from "./quartz/cfg"
import * as Component from "./quartz/components"
import ConditionalRender from "./quartz/components/ConditionalRender"
import LogoTitle from "./quartz/components/LogoTitle"
import HighContrast from "./quartz/components/HighContrast"
import SchemaOrg from "./quartz/components/SchemaOrg"

// Tags that are structural/internal and should not appear in the public tag list.
// type/MOC is intentionally NOT in this set so it renders as a tag pill on MOC pages.
const HIDDEN_TAGS = new Set(["MOC"])

// Explorer config: filter out admin/structural nodes that don't belong in the public sidebar
const explorerConfig = {
  filterFn: (node: any) => ![
    "tags",        // Quartz tag index
    "CONTRIBUTE",  // linked from footer instead
    "Privacy",     // linked from footer instead
  ].includes(node.slugSegment),
  // Sort top-level directories in the same order as the graph legend and index tables.
  // IMPORTANT: the order array must be inlined inside the function body.
  // Explorer serialises sortFn with .toString() and evaluates it client-side;
  // any outer-scope variable (e.g. a const above) is undefined at runtime.
  // Node properties: use displayName (not name) and isFolder (not !file).
  sortFn: (a: any, b: any) => {
    const order = ["Definitions","Actors", "Standards", "Resources", "Governance", "Perspectives"]
    const aIdx = order.indexOf(a.displayName)
    const bIdx = order.indexOf(b.displayName)
    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx       // both known dirs: use list position
    if (aIdx !== -1) return -1                                // only a is a known dir: a first
    if (bIdx !== -1) return 1                                 // only b is a known dir: b first
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1 // folders before files
    return a.displayName.localeCompare(b.displayName, undefined, { numeric: true, sensitivity: "base" })
  },
}

// components shared across all pages
export const sharedPageComponents: SharedLayout = {
  head: Component.Head(),
  header: [],
  afterBody: [SchemaOrg()],
  footer: Component.CustomFooter({
    copyright: "Douglas Open Science Program",
    licenseUrl: "https://gitlab.com/icm-institute/dac/opensciencegraph/-/blob/main/LICENSE.md",
    links: {
      Contribute: "https://gitlab.com/icm-institute/dac/opensciencegraph/-/blob/main/CONTRIBUTE.md",
      Privacy: "/Privacy",
    },
  }),
}


// Graph shown on all content pages except MOC pages. Tag overview pages show a
// graph seeded from all nodes carrying that tag; perspective pages seed from their
// outgoing wikilinks. Both behaviours are implemented in graph.inline.ts.
// removeTags is retained for reference but is a no-op while showTags is false.
const graphConfig = {
  localGraph: { showTags: false, removeTags: ["icm/uses", "icm/participates", "MOC", "type/MOC", "type/perspective"], initialZoom: 1.3 },
  // globalGraph drives the expanded full-graph overlay opened by the side-widget
  // expand button. With ~300 nodes the upstream default (1) zooms in too far on
  // the centre; 0.35 zooms out so the whole graph fits. The global graph uses
  // depth -1, so it skips the tag/perspective seeding overrides in
  // graph.inline.ts that reset initialZoom to 1 — this value is honoured. See QUARTZ.md.
  globalGraph: { showTags: false, removeTags: ["icm/uses", "icm/participates", "MOC", "type/MOC", "type/perspective"], initialZoom: 0.35 },
}
const GraphOnContentPages = ConditionalRender({
  component: Component.Graph(graphConfig),
  // Suppress on MOC pages. The vault uses the tag system for type classification;
  // MOC pages carry type/MOC as a tag, not as a standalone frontmatter field.
  // Tag and perspective pages are handled in graph.inline.ts.
  condition: (props) =>
    !props.fileData.frontmatter?.tags?.includes("type/MOC"),
})

const TagListOnContentPages = ConditionalRender({
  component: Component.TagList({ filter: (tag) => HIDDEN_TAGS.has(tag) }),
  condition: (props) => !props.fileData.frontmatter?.tags?.includes("type/MOC"),
})

// components for pages that display a single page (e.g. a single note)

export const defaultContentPageLayout: PageLayout = {
  beforeBody: [
    Component.Breadcrumbs(),
    // Component.ArticleTitle(),
    // Component.ContentMeta(),
    // Component.TagList(),
    Component.FrontmatterFields({ keys: ["DOI","ORCID","ROR","RRID","website"] }),
  ],
  left: [
    Component.MobileOnly(GraphOnContentPages),
    LogoTitle(),
    Component.MobileOnly(Component.Search()),
    Component.DesktopOnly(Component.Explorer(explorerConfig)),
    Component.Flex({
      components: [
        { Component: Component.Darkmode() },
        { Component: HighContrast() },
      ],
      direction: "row",
      gap: "0.5rem",
    }),
  ],
  right: [
    Component.DesktopOnly(Component.Search()),
    GraphOnContentPages,
    TagListOnContentPages,
    Component.DesktopOnly(Component.TableOfContents()),
    Component.Backlinks(),
  ],
  header: [],
}

// components for pages that display lists of pages  (e.g. tags or folders)
export const defaultListPageLayout: PageLayout = {
  beforeBody: [Component.Breadcrumbs()],
  left: [
    Component.MobileOnly(GraphOnContentPages),
    LogoTitle(),
    Component.MobileOnly(Component.Search()),
    Component.DesktopOnly(Component.Explorer(explorerConfig)),
    Component.Flex({
      components: [
        { Component: Component.Darkmode() },
        { Component: HighContrast() },
      ],
      direction: "row",
      gap: "0.5rem",
    }),
  ],
  right: [
    Component.DesktopOnly(Component.Search()),
    GraphOnContentPages,
    TagListOnContentPages,
    Component.DesktopOnly(Component.TableOfContents()),
    Component.Backlinks(),
  ],
}
