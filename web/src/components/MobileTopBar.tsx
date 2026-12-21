import { Link } from 'react-router-dom'
import { fontSize } from '../styles/tokens'
import { PRODUCT_NAME } from '../../../shared/brand'
import { Wordmark } from './Wordmark'

export function MobileTopBar() {
  return (
    <div className="mobile-topbar">
      {/* The menu toggle is the Sidebar's drawer tab (see .sidebar-drawer-tab),
          which sits over this slot while the drawer is closed. The slot keeps
          the lockup where it was when the hamburger lived here. */}
      <span className="mobile-topbar-tab-slot" aria-hidden="true" style={{ width: 34, flexShrink: 0 }} />
      {/* xxl, not base: at 14px the lockup read as subordinate to the 22px-wide
          hamburger beside it. The whole lockup scales from `size` (mark height and
          mark→name gap are em-based), and the bar is 48px tall, so there's headroom.
          The link is here rather than inside Wordmark — the login pages share that
          component and must not link into an authed route. */}
      <Link
        to="/"
        aria-label={`${PRODUCT_NAME} home`}
        style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none', minWidth: 0 }}
      >
        <Wordmark dark size={fontSize.xxl} />
      </Link>
    </div>
  )
}
