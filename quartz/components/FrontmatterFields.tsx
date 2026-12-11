import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"

interface FrontmatterFieldsOptions {
  keys: string[]
}

export default ((opts?: FrontmatterFieldsOptions): QuartzComponent => {
  const keys = opts?.keys ?? []

  const FrontmatterFields: QuartzComponent = ({ fileData, displayClass }: QuartzComponentProps) => {
    const fm = fileData.frontmatter as Record<string, unknown> | undefined
    if (!fm || keys.length === 0) return null

    const entries = keys
      .map((key) => [key, fm[key]] as const)
      .filter(([, value]) => value !== undefined && value !== null && value !== "")

    if (entries.length === 0) return null

    return (
      <dl className={`frontmatter-fields ${displayClass ?? ""}`}>
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{Array.isArray(value) ? value.join(", ") : String(value)}</dd>
          </div>
        ))}
      </dl>
    )
  }

  return FrontmatterFields
}) satisfies QuartzComponentConstructor<FrontmatterFieldsOptions>