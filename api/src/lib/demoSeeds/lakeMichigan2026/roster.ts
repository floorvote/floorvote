import { LM_USERS } from '../lakeMichigan/roster'

/**
 * The dated demo's people: the shared Lake Michigan roster, with the visitor's
 * persona under a plainly invented name.
 */
export const LM26_USERS = LM_USERS.map(u => (u.id === 'demo-user' ? { ...u, name: 'Wade Rivers' } : u))
