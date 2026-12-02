import { ReactNode } from 'react'

/** The one page title for every screen: size and weight live on `.page-title` in styles.css. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="page-title">{children}</h1>
}
