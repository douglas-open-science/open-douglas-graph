import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"

interface FrontmatterFieldsOptions {
  keys: string[]
}

function formatLabel(key: string): string {
  return key
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function renderFieldValue(value: unknown) {
  const raw = Array.isArray(value) ? value.join(", ") : String(value).trim()

  // Support [[Target|Alias]] or [[Target]] syntax if present in frontmatter
  const wikiMatch = raw.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/)
  if (wikiMatch) {
    const target = wikiMatch[1].trim()
    const label = (wikiMatch[2] ?? target).trim()
    const href = /^https?:\/\//i.test(target)
      ? target
      : `/${target.replace(/^\/+/, "")}`
    return (
      <a href={href} className="internal" target={/^https?:\/\//i.test(target) ? "_blank" : undefined} rel={/^https?:\/\//i.test(target) ? "noopener noreferrer" : undefined}>
        {label}
      </a>
    )
  }

  // Support direct external URLs (e.g. website: https://example.org)
  if (/^https?:\/\/\S+$/i.test(raw)) {
    return (
      <a href={raw} className="external" target="_blank" rel="noopener noreferrer">
        {raw}
      </a>
    )
  }

  return <span>{raw}</span>
}

export default ((opts?: FrontmatterFieldsOptions): QuartzComponent => {
  const keys = opts?.keys ?? []

  const FrontmatterFields: QuartzComponent = ({ fileData, displayClass }: QuartzComponentProps) => {
    const fm = fileData.frontmatter as Record<string, unknown> | undefined
    if (!fm || keys.length === 0) return null

    const entries = keys
      .map((key) => [key, fm[key]] as const)
      .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")

    if (entries.length === 0) return null

    return (
      <dl className={`frontmatter-fields ${displayClass ?? ""}`}>
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{formatLabel(key)}:</dt>
            <dd>{renderFieldValue(value)}</dd>
          </div>
        ))}
      </dl>
    )
  }

  return FrontmatterFields
}) satisfies QuartzComponentConstructor<FrontmatterFieldsOptions>