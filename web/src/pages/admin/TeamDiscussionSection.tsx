import { useState } from 'react'
import { useConfig } from '../../context/ConfigContext'
import { useDemo } from '../../context/DemoContext'
import { apiFetch } from '../../lib/api'
import { CARD } from '../../lib/cardStyle'
import { CARD_TITLE, HELPER_TEXT } from '../../lib/textStyles'
import { settingBox, SETTING_BOX_HEADER, SETTING_BOX_TITLE, SETTING_BOX_DESC } from '../../lib/settingBoxStyle'
import { IosToggle } from '../../components/ui/IosToggle'
import { ALL_DISCUSSION_ON, DISCUSSION_FEATURES, DISCUSSION_FEATURE_KEYS, type DiscussionFeature, type DiscussionFeatures } from '../../lib/discussionFeatures'
import { color, fontSize } from '../../styles/tokens'

/** What /admin/config said about the switches: each as saved (missing reads as on), and whether the operator's lock hides them. */
export interface DiscussionSaved {
  features: Partial<Record<DiscussionFeature, boolean | undefined>>
  locked: boolean
}

/** Each switch's title, what it covers, and the question asked before turning it off. */
const COPY: Record<DiscussionFeature, { title: string; desc: string; confirmOff: string }> = {
  notes: {
    title: 'Private notes',
    desc: 'Each person’s own notes on a bill, which only they can see. Off, notes are hidden and none can be written. Notes already written are kept, and come back if you turn this on again.',
    confirmOff: 'Turn off private notes? No one will see their notes or be able to write new ones until you turn them back on. Notes already written are kept.',
  },
}

const SAVE_ERROR = "Couldn't save that change. Try again."
const LOCKED_TEXT = 'Turned off for this instance by whoever runs it. To change this, ask them.'

interface Props {
  /** True until /admin/config answers, so nobody saves over a value not yet read. */
  loading: boolean
  saved: DiscussionSaved
}

/**
 * The team discussion switches (#1172): each turns off a feature that saves what members write, for everyone. Each
 * saves at once. Under the operator's lock (`DISCUSSION_FEATURES = "off"`) the box says so and shows no switch.
 */
export function TeamDiscussionSection({ loading, saved }: Props) {
  return (
    <div style={{ ...CARD, padding: 24, marginBottom: 20 }}>
      <h2 style={CARD_TITLE}>Team discussion</h2>
      <div style={{ ...HELPER_TEXT, marginTop: 4, marginBottom: 12 }}>
        Turn off a feature if your members shouldn&rsquo;t keep that kind of record in FloorVote.
      </div>
      {loading
        ? <div style={HELPER_TEXT}>Loading…</div>
        : saved.locked
          ? <div style={HELPER_TEXT}>{LOCKED_TEXT}</div>
          : <DiscussionControls saved={saved.features} />}
    </div>
  )
}

function DiscussionControls({ saved }: { saved: DiscussionSaved['features'] }) {
  const { demoLocked } = useDemo()
  const { config, patchConfig } = useConfig()
  const [on, setOn] = useState<DiscussionFeatures>(
    () => Object.fromEntries(DISCUSSION_FEATURES.map(f => [f, saved[f] !== false])) as DiscussionFeatures,
  )
  const [saving, setSaving] = useState<DiscussionFeature | null>(null)
  const [error, setError] = useState(false)

  async function change(feature: DiscussionFeature, next: boolean) {
    if (saving) return
    if (!next && !window.confirm(COPY[feature].confirmOff)) return
    setError(false)
    setSaving(feature)
    setOn(prev => ({ ...prev, [feature]: next }))
    try {
      await apiFetch('/admin/config', { method: 'PUT', body: JSON.stringify({ [DISCUSSION_FEATURE_KEYS[feature]]: next }) })
      patchConfig?.({ discussion: { ...ALL_DISCUSSION_ON, ...config?.discussion, [feature]: next } })
    } catch {
      setOn(prev => ({ ...prev, [feature]: !next }))
      setError(true)
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      {DISCUSSION_FEATURES.map((feature, i) => (
        <div key={feature} style={{ ...settingBox(demoLocked), marginTop: i === 0 ? 0 : 10 }}>
          <div style={SETTING_BOX_HEADER}>
            <div>
              <div style={SETTING_BOX_TITLE}>{COPY[feature].title}</div>
              <div style={SETTING_BOX_DESC}>{COPY[feature].desc}</div>
            </div>
            <IosToggle
              checked={on[feature]}
              disabled={demoLocked}
              busy={saving === feature}
              onChange={next => void change(feature, next)}
              ariaLabel={COPY[feature].title}
            />
          </div>
        </div>
      ))}
      {error && <div role="alert" style={{ marginTop: 8, fontSize: fontSize.sm, color: color.textErrorRed }}>{SAVE_ERROR}</div>}
    </>
  )
}
