import { ReactNode, useId } from 'react'

/**
 * A titled block of a page. By default the content sits in the shared card; pass
 * `bare` for content that lays itself out (chart grids, stacked bars).
 * `title` may be a control (for example a collapse button) and stays inside the heading.
 */
export function Section({ title, caption, actions, children, bare }: {
  title: ReactNode
  /** Controls shown beside the title, such as a refresh button. */
  actions?: ReactNode
  caption?: ReactNode
  children: ReactNode
  bare?: boolean
}) {
  const id = useId()
  return (
    <section className="section" aria-labelledby={id}>
      {actions ? (
        <div className="section-header">
          <h2 id={id} className="section-title">{title}</h2>
          <div className="section-actions">{actions}</div>
        </div>
      ) : (
        <h2 id={id} className="section-title">{title}</h2>
      )}
      {caption && <p className="section-caption">{caption}</p>}
      {bare ? children : <div className="section-card">{children}</div>}
    </section>
  )
}
