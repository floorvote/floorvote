import { useConfig } from '../context/ConfigContext'

/**
 * Whether this instance shows comments and member votes (#1172). On until the config says otherwise, so an older API
 * reads as on. Before the config loads, or if it fails to, this reads as on, but the server sends nothing of them while
 * they're off, so the most that shows is an empty control. A bill page also follows the setting its bill reads carry,
 * so a tab left open across a redeploy that turns them off drops them.
 */
export function useDiscussionOn(): boolean {
  return useConfig().config?.discussion !== false
}
