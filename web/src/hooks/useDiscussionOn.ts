import { useConfig } from '../context/ConfigContext'

/** Whether this instance shows comments and member votes (#1172). On until the config says otherwise, so an older API reads as on. */
export function useDiscussionOn(): boolean {
  return useConfig().config?.discussion !== false
}
