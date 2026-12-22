import { newOptionRow, optionsFromRows, rowsFromOptions, type OptionRow } from './optionRows'
import { useEffect, useMemo, useRef, useState } from 'react'
import { color, radius, fontSize, fontWeight } from '../../styles/tokens'
import { actionRowStyle, actionRowStyleFirst, actionBtnBlue, actionBtnRed } from '../../styles/actionRow'
import { primaryButtonColors } from '../../styles/primaryButton'
import { apiFetch, ApiError } from '../../lib/api'
import { normalizeOrgNoun, MAX_ORG_NOUN_LENGTH } from '../../lib/orgNoun'
import { useConfig } from '../../context/ConfigContext'
import { exportAllData } from '../../lib/exportData'
import { ATTACHMENTS_TOO_LARGE_MESSAGE, ATTACHMENTS_UNCHECKED_MESSAGE, missingFilesMessage } from '../../lib/exportAttachments'
import { SettingsNav } from '../../components/SettingsNav'
import { CARD } from '../../lib/cardStyle'
import { CARD_TITLE, FORM_LABEL, HELPER_TEXT, SR_ONLY } from '../../lib/textStyles'
import { TOOLTIP_STYLE, tooltipPosition, COUNT_BADGE } from '../../lib/chipStyles'
import { usePageTitle } from '../../hooks/usePageTitle'
import { useDelayedReset } from '../../hooks/useDelayedReset'
import { useAuth } from '../../hooks/useAuth'
import { useDemo } from '../../context/DemoContext'
import { ResizableTextarea } from '../../components/ResizableTextarea'
import { HintText } from '../../components/HintText'
import { Fold } from '../../components/Fold'
import { DropIndicator, ReorderLiveRegion, useDragReorder } from '../../components/dragReorder'
import { inlineEditSaveStyle, inlineEditCancelStyle } from '../../lib/inlineEditStyles'
import { ReprocessScopeModal, type ReprocessScope } from '../../components/ReprocessScopeModal'
import { IosToggle } from '../../components/ui/IosToggle'
import { aiInstructionsChanged, configChanged, type ConfigSnapshot, centralSyncWarning, type KeywordResyncResult } from './aiConfig'
import { isWildcardKeyword } from '../../../../shared/keywords'
import { buildDefaultAiContext, buildDefaultRelevanceQuestion, isAiConfigDefault } from '../../../../shared/aiDefaults'
import { DEFAULT_TAXONOMY, serializeTaxonomy, type TaxonomyItem } from '../../../../shared/taxonomy'
import { absoluteTime } from '../../lib/time'
import { useUnsavedRegistration } from '../../lib/unsavedText'
import { settingBox, SETTING_BOX_HEADER, SETTING_BOX_TITLE, SETTING_BOX_DESC } from '../../lib/settingBoxStyle'
import { MissingRequiredReason, useRequiredSubmit } from '../../components/RequiredField'
import TagTaxonomyTable from './TagTaxonomyTable'
import KeywordTable from './KeywordTable'
import { rowsFromKeywords, rowsToKeywords, type KeywordRow } from './keywordRows'
import { KeywordMatchSummary } from './KeywordMatchSummary'
import { AttachmentStorage } from './AttachmentStorage'
import { EmailsSection } from './EmailsSection'
import { useDiscussionOn } from '../../hooks/useDiscussionOn'
import { rowsFromTaxonomy, rowsToTaxonomy, type TaxonomyRow } from './taxonomyRows'

type ChangedBy = { id: string; name: string | null; email: string } | null
// Who last changed each AI setting and when (#602), from the admin config and a save's response.
type AiSettingRecords = Record<`${AiSettingField}_changed_at`, string | null> & Record<`${AiSettingField}_changed_by`, ChangedBy>
type AiSettingField = 'ai_context' | 'relevance_question' | 'tag_taxonomy'

type ConfigData = {
  keywords?: string[]
  association_name?: string
  org_noun?: string
  ai_context?: string
  relevance_question?: string
  tag_taxonomy?: { name: string; description?: string }[]
  matched_bills_count?: number
  prioritized_bills_count?: number
  new_match_min_relevance?: number
  claim_links_enabled?: boolean
  notification_emails_enabled?: boolean
  week_ahead_day?: number
} & Partial<AiSettingRecords>

type CustomFieldDef = {
  id: string
  name: string
  slug: string | null
  type: 'binary' | 'dropdown' | 'text' | 'date'
  options: string[] | null
  multiple?: boolean
  displayOrder: number
  pinned: boolean
}

const AI_SETTING_FIELDS: AiSettingField[] = ['ai_context', 'relevance_question', 'tag_taxonomy']

function pickAiRecords(data: Partial<AiSettingRecords>): Partial<AiSettingRecords> {
  const out: Record<string, unknown> = {}
  for (const f of AI_SETTING_FIELDS) {
    out[`${f}_changed_at`] = data[`${f}_changed_at`] ?? null
    out[`${f}_changed_by`] = data[`${f}_changed_by`] ?? null
  }
  return out as Partial<AiSettingRecords>
}

// "Last changed by Avery on October 20, 2026 at 2:05 PM", or nothing for a
// setting nobody has changed. A removed admin reads as a neutral label, with
// the date still shown.
function ChangedLine({ field, records, testId }: { field: AiSettingField; records: Partial<AiSettingRecords>; testId: string }) {
  const at = records[`${field}_changed_at`]
  if (!at) return null
  const by = records[`${field}_changed_by`]
  const who = by ? (by.name?.trim() || by.email) : 'a removed user'
  return <div data-testid={testId} style={{ ...HELPER_TEXT, marginTop: 4 }}>Last changed by {who} on {absoluteTime(at)}</div>
}

const PRESET_NOUNS = ['team', 'association', 'coalition'] as const

// One typographic treatment for all three AI-instruction editors. They are the
// same kind of field and must read as a set; they previously drifted (the tag
// box was monospace, none set a line-height, so each inherited a different
// family-dependent default). Height is the only thing that varies per field.
const aiTextareaStyle: React.CSSProperties = {
  fontSize: fontSize.sm,
  lineHeight: 1.5,
}

// The add-custom-field form's labels keep its compact, muted look.
const CF_LABEL: React.CSSProperties = { fontWeight: fontWeight.normal, color: color.textSecondary, marginBottom: 2 }

// The scope dialog's text when summary citations (claim links inside) are turned on, rather than AI instructions saved.
const CLAIM_LINKS_SCOPE_COPY = {
  title: 'Summary citations turned on',
  intro: 'New bill summaries will include citations. Existing summaries get them only when the AI is re-run on them. Do you want to re-run it on existing bills?',
}

/** How many saved keywords the collapsed keyword card lists before "+N more". */
const KEYWORD_PREVIEW_COUNT = 12

/** The open keyword table's height cap, about eight rows, past which it scrolls. */
const KEYWORD_TABLE_MAX_HEIGHT = 320

const keywordChipStyle: React.CSSProperties = {
  fontSize: fontSize.sm, color: color.textSlate, background: color.surfaceSubtle,
  border: `1px solid ${color.borderDefault}`, borderRadius: radius.sm, padding: '2px 8px',
  maxWidth: '100%', overflowWrap: 'anywhere', listStyle: 'none',
}

export function Config() {
  // Comments and member votes, unless the operator turned them off (#1172): the export leaves them out then.
  const discussionOn = useDiscussionOn()
  usePageTitle('Settings')
  const later = useDelayedReset()
  const { user } = useAuth()
  const { demoLocked } = useDemo()
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)

  type ResettableField = 'aiContext' | 'relevanceQuestion' | 'tagTaxonomy' | 'keywords'
  // Captures the pre-reset value for each field so a "Reset to default"/"Clear"
  // click can be undone. Cleared for a field when: the field is edited manually
  // (resurrecting stale text would be worse than no undo), Undo is clicked, or a
  // save that covers that field succeeds.
  // undoValues[field] is a string for the three text fields and TaxonomyRow[]
  // for the taxonomy, because a row with a description and no name has no
  // string form — round-tripping it through one would delete what is being typed.
  const [undoValues, setUndoValues] =
    useState<Partial<Record<ResettableField, string | TaxonomyRow[] | KeywordRow[]>>>({})

  // Rows are the editor's state; the string is their projection, which the
  // snapshot, the match summary, and the save all read.
  const [keywordRows, setKeywordRows] = useState<KeywordRow[]>([])
  const keywords = rowsToKeywords(keywordRows).join('\n')
  // The keywords as last loaded or saved. State rather than the snapshot ref,
  // because the match summary re-renders on it.
  const [savedKeywordsText, setSavedKeywordsText] = useState('')
  const [associationName, setAssociationName] = useState('')
  const [orgNoun, setOrgNoun] = useState<string>('team')
  const [nounChoice, setNounChoice] = useState<string>('team')
  const [customNoun, setCustomNoun] = useState<string>('')
  const [aiContext, setAiContext] = useState('')
  const [relevanceQuestion, setRelevanceQuestion] = useState('')
  const [taxonomyRows, setTaxonomyRows] = useState<TaxonomyRow[]>([])
  // The snapshot and the reprocess check both take strings. The rows are
  // canonical; this is their projection, and it is order-preserving on
  // purpose — see aiConfig.ts on why configChanged stays order-sensitive
  // while aiInstructionsChanged deliberately is not.
  const tagTaxonomy = serializeTaxonomy(rowsToTaxonomy(taxonomyRows))

  const savedKeywordList = useMemo(() => (savedKeywordsText ? savedKeywordsText.split('\n') : []), [savedKeywordsText])
  // The keyword card is a set-and-forget setting, so once keywords are saved it
  // shows them as a short list and opens the table only on Edit. With none
  // saved it stays open, since there is nothing to show and something to do.
  const [editingKeywords, setEditingKeywords] = useState(false)
  const editKeywordsBtnRef = useRef<HTMLButtonElement>(null)
  const keywordGroupRef = useRef<HTMLDivElement>(null)
  const keywordCardRef = useRef<HTMLDivElement>(null)
  // Where focus goes once the card has opened or closed: the first keyword
  // when it opens from Edit, the Edit button when it closes, so a keyboard
  // user is never dropped on the page body when their button disappears.
  const keywordFocusAfterToggle = useRef<'table' | 'edit' | null>(null)
  useEffect(() => {
    const target = keywordFocusAfterToggle.current
    keywordFocusAfterToggle.current = null
    if (target === 'edit') editKeywordsBtnRef.current?.focus()
    if (target === 'table') keywordGroupRef.current?.querySelector<HTMLElement>('input, textarea')?.focus()
  }, [editingKeywords])
  const [savingKeywords, setSavingKeywords] = useState(false)
  const [savedKeywords, setSavedKeywords] = useState(false)
  const [saveKeywordsError, setSaveKeywordsError] = useState<string | null>(null)
  const [syncKeywordsResult, setSyncKeywordsResult] = useState<KeywordResyncResult | null>(null)

  const [matchedBillsCount, setMatchedBillsCount] = useState<number | null>(null)
  const [prioritizedBillsCount, setPrioritizedBillsCount] = useState<number | null>(null)
  const [savingAi, setSavingAi] = useState(false)
  const [savedAi, setSavedAi] = useState(false)
  const [saveAiError, setSaveAiError] = useState<string | null>(null)
  const [saveAiResult, setSaveAiResult] = useState<{ queued: number } | null>(null)
  const [showScopeModal, setShowScopeModal] = useState(false)
  // What the scope dialog is for: saved AI instructions, or claim links turned on.
  const [scopeModalReason, setScopeModalReason] = useState<'instructions' | 'claimLinks'>('instructions')
  // Snapshot of every savable field, as last loaded or successfully saved.
  // Backs both the "did AI instructions change" reprocess-modal decision (via
  // aiInstructionsChanged, ai-fields subset) and the page's unsaved-changes
  // dirty check (all fields) below.
  const configSnapshot = useRef<ConfigSnapshot | null>(null)
  // The rows as last loaded or saved. The snapshot's string cannot stand in
  // for this: reverting the unsaved-changes guard through it would flatten a
  // multi-line description and drop a row that has one but no name yet.
  const savedTaxonomyRows = useRef<TaxonomyRow[]>([])

  // The claim links setting (#570). It saves the moment it's toggled, apart from
  // the AI instructions above it, so it never rides along with unsaved edits.
  const [claimLinks, setClaimLinks] = useState(true)
  // The Emails box: both come from the same load, and the box keeps its own copy once it has them.
  const [emailsEnabled, setEmailsEnabled] = useState<boolean | undefined>(undefined)
  const [weekAheadDay, setWeekAheadDay] = useState<number | undefined>(undefined)
  // Who last changed each AI setting (#602). Empty for a setting nobody has changed.
  const [aiRecords, setAiRecords] = useState<Partial<AiSettingRecords>>({})
  const [savingClaimLinks, setSavingClaimLinks] = useState(false)
  const [saveClaimLinksError, setSaveClaimLinksError] = useState<string | null>(null)
  // What the polite live region says after a save, so a screen reader user hears
  // the result. Empty until the first toggle.
  const [claimLinksAnnouncement, setClaimLinksAnnouncement] = useState('')

  const [newMatchMinRelevance, setNewMatchMinRelevance] = useState(0)
  const [savingNewMatch, setSavingNewMatch] = useState(false)
  const [savedNewMatch, setSavedNewMatch] = useState(false)
  const [saveNewMatchError, setSaveNewMatchError] = useState<string | null>(null)

  const [savingLabels, setSavingLabels] = useState(false)
  const [savedLabels, setSavedLabels] = useState(false)
  const [saveLabelsError, setSaveLabelsError] = useState<string | null>(null)

  const [refreshingAll, setRefreshingAll] = useState(false)
  const [refreshAllResult, setRefreshAllResult] = useState<string | null>(null)

  const [rotatingCalSlug, setRotatingCalSlug] = useState(false)
  const [rotateCalResult, setRotateCalResult] = useState<string | null>(null)

  const [clearingInteractions, setClearingInteractions] = useState(false)
  const [clearResult, setClearResult] = useState<string | null>(null)

  const [exportFormat, setExportFormat] = useState<'json' | 'csv'>('csv')
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const appConfig = useConfig().config
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const [customFields, setCustomFields] = useState<CustomFieldDef[]>([])
  const [cfName, setCfName] = useState('')
  const [cfType, setCfType] = useState<'binary' | 'dropdown' | 'text' | 'date'>('text')
  const [cfOptions, setCfOptions] = useState('')
  const [cfMultiple, setCfMultiple] = useState(false)
  const [cfAdding, setCfAdding] = useState(false)
  const [cfEditing, setCfEditing] = useState<string | null>(null)
  const [cfEditName, setCfEditName] = useState('')
  const [cfEditOptions, setCfEditOptions] = useState<OptionRow[]>([])
  const [cfEditMultiple, setCfEditMultiple] = useState(false)
  // Where focus goes once the option rows next render: a row's id, or the Add option button.
  const [cfOptionFocus, setCfOptionFocus] = useState<number | 'add' | null>(null)
  const cfOptionInputs = useRef(new Map<number, HTMLInputElement>())
  const cfAddOptionButton = useRef<HTMLButtonElement | null>(null)
  const [cfEditError, setCfEditError] = useState<string | null>(null)
  useEffect(() => {
    if (cfOptionFocus === null) return
    if (cfOptionFocus === 'add') cfAddOptionButton.current?.focus()
    else cfOptionInputs.current.get(cfOptionFocus)?.focus()
    setCfOptionFocus(null)
  }, [cfOptionFocus, cfEditOptions])
  // Drag- and keyboard-reorder, shared with the tag table
  // (TagTaxonomyTable.tsx) and saved views (BillList/ViewSwitcher.tsx) — see
  // components/dragReorder.tsx. Persistence stays here, because it is this
  // list's own: a fire-and-forget PUT on the move. `to` arrives already
  // adjusted for the splice-out shift, so this is a plain remove-then-insert
  // with no arithmetic of its own — the downward-drag off-by-one that used to
  // live here is now unrepresentable.
  //
  // A pointer was the only way into this list before: dragging cannot be done
  // without one, so the grip is where the keyboard route has to live. It is
  // the ONLY keyboard route here (unlike the tag table, whose fields carry the
  // shortcut too), so the grip is a Tab stop — which the primitive makes it by
  // default. On a demo tenant the whole interaction is disabled, and a
  // disabled grip is neither focusable nor labelled with a shortcut it has
  // not got. A row being edited renders no grip at all (below), so it is no
  // more a keyboard target than it is a drag source.
  const cfDnd = useDragReorder({
    count: customFields.length,
    disabled: demoLocked,
    label: i => customFields[i].name,
    onReorder: (from, to) => {
      const reordered = [...customFields]
      const [moved] = reordered.splice(from, 1)
      reordered.splice(to, 0, moved)
      setCustomFields(reordered)
      apiFetch('/admin/custom-fields/reorder', {
        method: 'PUT',
        body: JSON.stringify({ order: reordered.map(f => f.id) }),
      }).catch(() => {})
    },
  })
  const [cfTooltip, setCfTooltip] = useState<{ key: string; x: number; y: number } | null>(null)

  useEffect(() => {
    apiFetch<CustomFieldDef[]>('/admin/custom-fields').then(setCustomFields).catch(() => {})
  }, [])

  useEffect(() => {
    apiFetch<ConfigData>('/admin/config')
      .then((data) => {
        const loadedKeywordRows = rowsFromKeywords(Array.isArray(data.keywords) ? data.keywords : [])
        const keywordsString = rowsToKeywords(loadedKeywordRows).join('\n')
        setKeywordRows(loadedKeywordRows)
        setSavedKeywordsText(keywordsString)
        setEditingKeywords(keywordsString === '')
        const associationNameValue = data.association_name ?? ''
        setAssociationName(associationNameValue)
        const noun = data.org_noun ?? 'team'
        setOrgNoun(noun)
        if ((PRESET_NOUNS as readonly string[]).includes(noun)) { setNounChoice(noun); setCustomNoun('') }
        else { setNounChoice('custom'); setCustomNoun(noun) }
        const aiContextValue = data.ai_context ?? ''
        setAiContext(aiContextValue)
        const relevanceQuestionValue = data.relevance_question ?? ''
        setRelevanceQuestion(relevanceQuestionValue)
        const newMatchMinRelevanceValue = typeof data.new_match_min_relevance === 'number' ? data.new_match_min_relevance : 0
        setNewMatchMinRelevance(newMatchMinRelevanceValue)
        // On unless an admin turned it off, as the server reads it.
        setClaimLinks(data.claim_links_enabled !== false)
        setEmailsEnabled(data.notification_emails_enabled)
        setWeekAheadDay(data.week_ahead_day)
        setAiRecords(pickAiRecords(data))
        const loadedRows = rowsFromTaxonomy(
          Array.isArray(data.tag_taxonomy) ? data.tag_taxonomy as TaxonomyItem[] : [],
        )
        // Built from the same expression the page derives (rows -> rowsToTaxonomy
        // -> serializeTaxonomy), so the snapshot is definitionally equal to what
        // it will be compared against. Building this from the raw API array
        // instead would make configChanged permanently true whenever a stored
        // row has untrimmed data (an empty name, or whitespace-only fields) —
        // reachable via a direct API write even though not through this UI.
        const taxonomyString = serializeTaxonomy(rowsToTaxonomy(loadedRows))
        setTaxonomyRows(loadedRows)
        savedTaxonomyRows.current = loadedRows
        setMatchedBillsCount(data.matched_bills_count ?? null)
        setPrioritizedBillsCount(data.prioritized_bills_count ?? null)
        configSnapshot.current = {
          keywords: keywordsString,
          aiContext: aiContextValue,
          relevanceQuestion: relevanceQuestionValue,
          tagTaxonomy: taxonomyString,
          associationName: associationNameValue,
          orgNoun: noun,
          newMatchMinRelevance: newMatchMinRelevanceValue,
        }
      })
      .catch(() => setFetchError('Failed to load configuration.'))
      .finally(() => setLoading(false))
  }, [])

  // Merges a patch of newly-saved field(s) into the snapshot, leaving any
  // other (still-unsaved) fields' snapshot values untouched. current* falls
  // back to the live field values only in the not-yet-loaded edge case.
  function updateSnapshot(patch: Partial<ConfigSnapshot>) {
    configSnapshot.current = {
      keywords, aiContext, relevanceQuestion, tagTaxonomy, associationName, orgNoun, newMatchMinRelevance,
      ...configSnapshot.current,
      ...patch,
    }
  }

  function clearUndoValue(field: ResettableField) {
    setUndoValues(prev => {
      if (!(field in prev)) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  function resetToDefault(field: ResettableField) {
    // The taxonomy captures its rows rather than the derived string, so Undo
    // restores exactly what was on screen.
    const current: string | TaxonomyRow[] | KeywordRow[] = field === 'tagTaxonomy'
      ? taxonomyRows
      : field === 'keywords' ? keywordRows
      : { aiContext, relevanceQuestion }[field]
    setUndoValues(prev => ({ ...prev, [field]: current }))
    if (field === 'aiContext') setAiContext('')
    if (field === 'relevanceQuestion') setRelevanceQuestion('')
    if (field === 'tagTaxonomy') setTaxonomyRows([])
    if (field === 'keywords') setKeywordRows([])
  }

  function undoReset(field: ResettableField) {
    const previous = undoValues[field]
    if (previous === undefined) return
    if (field === 'aiContext') setAiContext(previous as string)
    if (field === 'relevanceQuestion') setRelevanceQuestion(previous as string)
    if (field === 'tagTaxonomy') setTaxonomyRows(previous as TaxonomyRow[])
    if (field === 'keywords') setKeywordRows(previous as KeywordRow[])
    clearUndoValue(field)
  }

  // The outbound half of resetToDefault: puts the resolved default text INTO
  // the editor so a tenant can edit it, rather than retyping it from the
  // placeholder — which, being a placeholder, cannot even be selected. This is
  // an ordinary unsaved edit; nothing is stored until the tenant saves, and a
  // tenant who never clicks this keeps the blank-means-default behavior, so a
  // later association rename still flows through untouched.
  function seedFromDefault(field: ResettableField) {
    if (field === 'aiContext') setAiContext(buildDefaultAiContext(associationName))
    if (field === 'relevanceQuestion') setRelevanceQuestion(buildDefaultRelevanceQuestion(associationName))
    if (field === 'tagTaxonomy') {
      // Capture before overwriting, exactly as resetToDefault does. The seed
      // control shows whenever no row has a NAME, but a row can hold a typed
      // description with no name yet — the state the table is at that moment
      // flagging in red — and overwriting it with the default list would
      // destroy that text with nothing to get it back.
      setUndoValues(prev => ({ ...prev, tagTaxonomy: taxonomyRows }))
      setTaxonomyRows(rowsFromTaxonomy(DEFAULT_TAXONOMY))
      return
    }
    // Unreachable through the current UI for the two text fields:
    // renderResetControl only renders the seed button when undoValues[field]
    // is already undefined, so this call never has anything to clear today.
    // Kept anyway so that seeding can never strand a stale undo value if that
    // render ordering ever changes.
    clearUndoValue(field)
  }

  // Wraps a field's onChange so any manual edit (as opposed to the undoReset
  // restore above) drops that field's undo affordance.
  function editField(field: ResettableField, setter: (v: string) => void) {
    return (value: string) => {
      setter(value)
      clearUndoValue(field)
    }
  }

  async function handleSaveKeywords() {
    const newKeywords = rowsToKeywords(keywordRows)

    const isMatchAll = newKeywords.length === 1 && isWildcardKeyword(newKeywords[0])

    // Fetch preview counts before asking the user to confirm
    let confirmMsg = 'Save and sync keywords?'
    if (newKeywords.length === 0) {
      // An empty list can only ever preview as all-zeros (see
      // /admin/keyword-resync-preview's early return), so skip the network
      // call and go straight to copy that describes what actually happens.
      // This is the most consequential action on the page — it turns off
      // future bill capture entirely — so it must not read as a no-op.
      confirmMsg = 'Save an empty keyword list?\n\nNo new bills will be captured for analysis from now on. Bills already analyzed keep their summaries and stay in the tracker. Nothing will be downgraded.'
    } else {
      try {
        const preview = await apiFetch<{ wouldAdd: number; wouldDemote: number; wouldProtect: number }>(
          '/admin/keyword-resync-preview',
          { method: 'POST', body: JSON.stringify({ keywords: newKeywords }) }
        )
        const parts: string[] = []
        if (isMatchAll && preview.wouldAdd > 0) {
          // The match-all list queues every unanalyzed bill, so wouldAdd is the count.
          parts.push(`Every bill in your tracked sessions will be queued for AI analysis (~${preview.wouldAdd.toLocaleString()} ${preview.wouldAdd === 1 ? 'bill' : 'bills'}).`)
        } else if (preview.wouldAdd > 0) {
          const b = preview.wouldAdd === 1 ? '1 additional bill' : `${preview.wouldAdd} additional bills`
          parts.push(`${b} will be analyzed`)
        }
        if (preview.wouldDemote > 0) {
          const b = preview.wouldDemote === 1 ? '1 bill' : `${preview.wouldDemote} bills`
          parts.push(`${b} will be downgraded to status monitoring`)
        }
        if (preview.wouldProtect > 0) {
          const b = preview.wouldProtect === 1 ? '1 matched bill has' : `${preview.wouldProtect} matched bills have`
          parts.push(`${b} existing engagement and will be kept as manual`)
        }
        if (parts.length > 0) {
          confirmMsg = `Save and sync keywords?\n\n${parts.map(p => '• ' + p).join('\n')}`
        } else {
          confirmMsg = 'Save keywords? No bills will be added or downgraded.'
        }
      } catch {
        // Preview failure is non-fatal — fall back to generic confirm
      }
    }

    if (!confirm(confirmMsg)) return
    setSavingKeywords(true)
    setSavedKeywords(false)
    setSaveKeywordsError(null)
    setSyncKeywordsResult(null)
    try {
      await apiFetch('/admin/config', {
        method: 'PUT',
        body: JSON.stringify({ keywords: newKeywords }),
      })
      try {
        const result = await apiFetch<KeywordResyncResult>('/admin/keyword-resync', { method: 'POST' })
        setSyncKeywordsResult(result)
        // Refresh the matched bill count shown in the AI rerun confirmation
        apiFetch<ConfigData>('/admin/config').then(d => { setMatchedBillsCount(d.matched_bills_count ?? null); setPrioritizedBillsCount(d.prioritized_bills_count ?? null) }).catch(() => {})
      } catch {
        // Resync failure is non-fatal — keywords were saved successfully
      }
      clearUndoValue('keywords')
      updateSnapshot({ keywords })
      setSavedKeywordsText(keywords)
      setSavedKeywords(true)
      // Saving an empty list leaves the card open: there is nothing to collapse to.
      if (newKeywords.length > 0) {
        // The save awaits several requests; if the admin has moved on to
        // another field meanwhile, leave their focus where it is.
        const active = document.activeElement
        if (!active || active === document.body || keywordCardRef.current?.contains(active)) {
          keywordFocusAfterToggle.current = 'edit'
        }
        setEditingKeywords(false)
      }
      later('savedKeywords', () => { setSavedKeywords(false); setSyncKeywordsResult(null) }, 4000)
    } catch (err) {
      setSaveKeywordsError(err instanceof ApiError ? err.message : 'Failed to save.')
    } finally {
      setSavingKeywords(false)
    }
  }

  async function handleSaveAi() {
    setSaveAiError(null)
    setSaveAiResult(null)

    // Blank means default: a table with no named rows saves null, so a tenant
    // who empties it goes back to inheriting DEFAULT_TAXONOMY rather than
    // storing an empty list.
    const taxonomy = rowsToTaxonomy(taxonomyRows)

    const current = { aiContext, relevanceQuestion, tagTaxonomy }
    // Resolve both sides against the snapshot's association name (the last
    // saved name), not the live associationName state: an unsaved edit to the
    // Labels field is not yet in force, so it must not affect this comparison.
    const changed = configSnapshot.current == null
      || aiInstructionsChanged(configSnapshot.current, current, configSnapshot.current.associationName)

    setSavingAi(true)
    setSavedAi(false)
    try {
      const saved = await apiFetch<Partial<AiSettingRecords> | undefined>('/admin/config', {
        method: 'PUT',
        body: JSON.stringify({
          ai_context: aiContext.trim() || null,
          relevance_question: relevanceQuestion.trim() || null,
          tag_taxonomy: taxonomy.length > 0 ? taxonomy : null,
        }),
      })
      if (saved && typeof saved === 'object' && 'ai_context_changed_at' in saved) setAiRecords(pickAiRecords(saved))
      updateSnapshot({ aiContext, relevanceQuestion, tagTaxonomy })
      savedTaxonomyRows.current = taxonomyRows
      setUndoValues(prev => {
        const next = { ...prev }
        delete next.aiContext
        delete next.relevanceQuestion
        delete next.tagTaxonomy
        return next
      })
      setSavedAi(true)
      later('savedAi', () => setSavedAi(false), 5000)
      if (changed && (matchedBillsCount ?? 0) > 0) { setScopeModalReason('instructions'); setShowScopeModal(true) }
    } catch (err) {
      setSaveAiError(err instanceof ApiError ? err.message : 'Failed to save.')
    } finally {
      setSavingAi(false)
    }
  }

  async function handleToggleClaimLinks(next: boolean) {
    // The box stays focusable while saving (aria-disabled, not disabled, which
    // would drop a keyboard user's focus), so a toggle during a save is ignored here.
    if (savingClaimLinks) return
    setSaveClaimLinksError(null)
    setClaimLinksAnnouncement('')
    setClaimLinks(next)
    setSavingClaimLinks(true)
    try {
      await apiFetch<{ enabled: boolean }>(
        '/admin/claim-links',
        { method: 'PUT', body: JSON.stringify({ enabled: next }) },
      )
      setClaimLinksAnnouncement(next ? 'Summary citations turned on.' : 'Summary citations turned off.')
      // Existing summaries get citations only when re-run, so offer that on
      // turning on, once the save has succeeded and there are bills to re-run.
      if (next && (matchedBillsCount ?? 0) > 0) { setScopeModalReason('claimLinks'); setShowScopeModal(true) }
    } catch (err) {
      setClaimLinks(!next)
      const message = err instanceof ApiError ? err.message : 'Failed to save.'
      setSaveClaimLinksError(message)
      setClaimLinksAnnouncement(message)
    } finally {
      setSavingClaimLinks(false)
    }
  }

  async function handleSaveNewMatch() {
    setSaveNewMatchError(null)
    const n = Number.isFinite(newMatchMinRelevance) && newMatchMinRelevance > 0 ? Math.min(10, Math.floor(newMatchMinRelevance)) : 0
    setSavingNewMatch(true)
    setSavedNewMatch(false)
    try {
      await apiFetch('/admin/config', { method: 'PUT', body: JSON.stringify({ new_match_min_relevance: n }) })
      setNewMatchMinRelevance(n)
      updateSnapshot({ newMatchMinRelevance: n })
      setSavedNewMatch(true)
      later('savedNewMatch', () => setSavedNewMatch(false), 5000)
    } catch (err) {
      setSaveNewMatchError(err instanceof ApiError ? err.message : 'Failed to save.')
    } finally {
      setSavingNewMatch(false)
    }
  }

  async function runReprocess(scope: ReprocessScope) {
    setShowScopeModal(false)
    setSaveAiResult(null)
    try {
      const result = await apiFetch<{ queued: number }>(`/admin/reprocess-llm-all?scope=${scope}`, { method: 'POST' })
      setSaveAiResult(result)
      later('saveAiResult', () => setSaveAiResult(null), 5000)
    } catch {
      // Non-fatal: instructions were already saved.
    }
  }

  async function handleSaveLabels() {
    setSavingLabels(true)
    setSavedLabels(false)
    setSaveLabelsError(null)
    try {
      await apiFetch('/admin/config', {
        method: 'PUT',
        body: JSON.stringify({
          association_name: associationName.trim() || null,
          org_noun: normalizeOrgNoun(nounChoice === 'custom' ? customNoun : nounChoice),
        }),
      })
      updateSnapshot({ associationName, orgNoun })
      setSavedLabels(true)
      later('savedLabels', () => setSavedLabels(false), 2000)
    } catch (err) {
      setSaveLabelsError(err instanceof ApiError ? err.message : 'Failed to save.')
    } finally {
      setSavingLabels(false)
    }
  }

  async function handleRefreshMetadata() {
    if (!confirm('Refresh every bill\'s metadata (sponsors, history, status) from the central LegiScan cache? AI summaries will be left untouched.')) return
    setRefreshingAll(true)
    setRefreshAllResult(null)
    try {
      const result = await apiFetch<{ queued: number }>('/admin/refresh-metadata', { method: 'POST' })
      setRefreshAllResult(`Queued ${result.queued} bill${result.queued === 1 ? '' : 's'} for metadata refresh.`)
    } catch {
      setRefreshAllResult('Failed to start.')
    } finally {
      setRefreshingAll(false)
    }
  }

  async function handleRotateCalendarSlug() {
    if (!confirm('This will generate a new calendar subscription link and immediately disable the old one. Anyone currently subscribed will need to resubscribe. Continue?')) return
    setRotatingCalSlug(true)
    setRotateCalResult(null)
    try {
      await apiFetch('/calendar/regenerate-slug', { method: 'POST' })
      setRotateCalResult('Calendar link reset. Share the new link from the Subscribe button.')
      later('rotateCalResult', () => setRotateCalResult(null), 3000)
    } catch {
      setRotateCalResult('Failed to reset calendar link.')
    } finally {
      setRotatingCalSlug(false)
    }
  }

  async function handleClearInteractions() {
    if (demoLocked || user?.role !== 'owner') return
    const input = prompt('This will permanently delete all votes, comments, notes, official positions, bill priorities, and feed history. Type RESET to confirm.')
    if (input !== 'RESET') return
    setClearingInteractions(true)
    setClearResult(null)
    try {
      await apiFetch('/admin/clear-interactions', { method: 'POST' })
      setClearResult('Cleared.')
      later('clearResult', () => setClearResult(null), 3000)
    } catch {
      setClearResult('Failed to clear.')
    } finally {
      setClearingInteractions(false)
    }
  }

  async function handleExport() {
    setExporting(true)
    setExportProgress('Starting…')
    setExportError(null)
    setExportNotice(null)
    try {
      const outcome = await exportAllData(exportFormat, (table, index, total, waitingSeconds, detail) => {
        if (table === 'done') {
          setExportProgress('Building zip…')
        } else if (waitingSeconds) {
          setExportProgress(`Database busy, retrying in ${waitingSeconds}s… (${index + 1}/${total})`)
        } else if (detail) {
          setExportProgress(detail)
        } else {
          setExportProgress(`Exporting ${table}… (${index + 1}/${total})`)
        }
      }, { attachmentsEnabled: appConfig ? !!appConfig.attachments : 'unknown' })
      setExportProgress(null)
      if (outcome?.attachments === 'too-large') setExportNotice(ATTACHMENTS_TOO_LARGE_MESSAGE)
      else if (outcome?.attachments === 'unchecked') setExportNotice(ATTACHMENTS_UNCHECKED_MESSAGE)
      else if (outcome && outcome.missing.length > 0) setExportNotice(missingFilesMessage(outcome.missing.length))
    } catch (err) {
      // The export gave up retrying an overloaded database: say so plainly, not with the API's code.
      setExportError(err instanceof Error
        ? (err.message === 'database_overloaded' ? 'The database is busy. Try the export again in a minute.' : err.message)
        : 'Export failed.')
      setExportProgress(null)
    } finally {
      setExporting(false)
    }
  }

  // Name is required, and a dropdown also needs at least one option. The
  // server rejects an option-less dropdown too; that check stays as the
  // backstop, but the button is blocked here first so it never gets that far.
  const cfParsedOptions = cfOptions.split(',').map(s => s.trim()).filter(Boolean)
  const cfMissingRequired = !cfName.trim() || (cfType === 'dropdown' && cfParsedOptions.length === 0)
  const cfGate = useRequiredSubmit({ missingRequired: cfMissingRequired, blocked: cfAdding || demoLocked })

  async function handleAddCustomField() {
    const name = cfName.trim()
    if (cfGate.disabled) return
    setCfAdding(true)
    try {
      const options = cfType === 'dropdown' ? cfParsedOptions : undefined
      const created = await apiFetch<CustomFieldDef>('/admin/custom-fields', {
        method: 'POST',
        body: JSON.stringify({ name, type: cfType, options, multiple: cfType === 'dropdown' ? cfMultiple : undefined }),
      })
      setCustomFields(prev => [...prev, created])
      setCfName('')
      setCfOptions('')
      setCfType('text')
      setCfMultiple(false)
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to create field.')
    } finally {
      setCfAdding(false)
    }
  }

  async function handleDeleteCustomField(id: string) {
    if (!window.confirm('Delete this custom field? All values on all bills will be removed.')) return
    try {
      await apiFetch(`/admin/custom-fields/${id}`, { method: 'DELETE' })
      setCustomFields(prev => prev.filter(f => f.id !== id))
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'Failed to delete field.')
    }
  }

  async function handleSaveCustomFieldEdit(id: string) {
    const field = customFields.find(f => f.id === id)
    if (!field) return
    setCfEditError(null)
    try {
      const body: Record<string, unknown> = {}
      let edited: ReturnType<typeof optionsFromRows> | null = null
      const newName = cfEditName.trim()
      if (newName && newName !== field.name) body.name = newName
      if (field.type === 'dropdown') {
        edited = optionsFromRows(cfEditOptions)
        body.options = edited.options
        if (edited.renames.length > 0) body.renames = edited.renames
        if (cfEditMultiple !== (field.multiple ?? false)) body.multiple = cfEditMultiple
      }
      const newOpts = edited ? edited.options : field.options
      await apiFetch(`/admin/custom-fields/${id}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      })
      setCustomFields(prev => prev.map(f => {
        if (f.id !== id) return f
        return {
          ...f,
          name: newName || f.name,
          options: newOpts,
          multiple: field.type === 'dropdown' ? cfEditMultiple : f.multiple,
        }
      }))
      setCfEditing(null)
    } catch (err) {
      if (err instanceof ApiError && err.message.toLowerCase().includes('multi_to_single_conflict')) {
        setCfEditError('Cannot switch to single-select: some bills have multiple values for this field. Clean them up first.')
      } else {
        const body = err instanceof ApiError ? (err as ApiError & { body?: { error?: string; billIds?: string[] } }).body : undefined
        if (body?.error === 'multi_to_single_conflict' && Array.isArray(body.billIds)) {
          setCfEditError(`Cannot switch to single-select: ${body.billIds.length} bill${body.billIds.length === 1 ? '' : 's'} have multiple values for this field. Clean them up first.`)
        } else {
          alert(err instanceof ApiError ? err.message : 'Failed to update field.')
        }
      }
    }
  }

  // Registers the page's savable fields with the app-wide unsaved-changes
  // guard (UnsavedTextProvider, mounted in AppLayout — Config renders as a
  // descendant route of it). Excludes custom fields (separate CRUD that saves
  // immediately) and transient UI state (export format, modals, tooltips).
  useUnsavedRegistration({
    isDirty: () => {
      const snap = configSnapshot.current
      if (!snap) return false
      return configChanged(snap, {
        keywords, aiContext, relevanceQuestion, tagTaxonomy, associationName, orgNoun, newMatchMinRelevance,
      })
    },
    reset: () => {
      const snap = configSnapshot.current
      if (!snap) return
      setKeywordRows(rowsFromKeywords(snap.keywords ? snap.keywords.split('\n') : []))
      setEditingKeywords(!snap.keywords)
      setAiContext(snap.aiContext)
      setRelevanceQuestion(snap.relevanceQuestion)
      setTaxonomyRows(savedTaxonomyRows.current)
      setAssociationName(snap.associationName)
      setOrgNoun(snap.orgNoun)
      if ((PRESET_NOUNS as readonly string[]).includes(snap.orgNoun)) { setNounChoice(snap.orgNoun); setCustomNoun('') }
      else { setNounChoice('custom'); setCustomNoun(snap.orgNoun) }
      setNewMatchMinRelevance(snap.newMatchMinRelevance)
      // Fields are being force-reverted to their last-saved values, so any
      // pending "Undo a reset" affordance no longer applies to what's on screen.
      setUndoValues({})
    },
  })

  function openKeywordEditor() {
    keywordFocusAfterToggle.current = 'table'
    setEditingKeywords(true)
  }

  // Drops unsaved keyword edits (a pending Clear's Undo included) and collapses.
  function cancelKeywordEdit() {
    setKeywordRows(rowsFromKeywords(savedKeywordList))
    clearUndoValue('keywords')
    setSaveKeywordsError(null)
    keywordFocusAfterToggle.current = 'edit'
    setEditingKeywords(false)
  }

  // The save result beside the button, in both the open card and the
  // collapsed one, since a successful save collapses the card.
  const keywordSaveStatus = (
    <>
      {savedKeywords && (
        <span style={{ fontSize: fontSize.sm, color: color.textSuccess, flexShrink: 0 }}>
          {syncKeywordsResult && (syncKeywordsResult.queued > 0 || syncKeywordsResult.demoted > 0)
            ? `Saved — ${[
                syncKeywordsResult.queued > 0 ? `${syncKeywordsResult.queued} bill${syncKeywordsResult.queued !== 1 ? 's' : ''} queued for analysis` : '',
                syncKeywordsResult.demoted > 0 ? `${syncKeywordsResult.demoted} downgraded to status monitoring` : '',
              ].filter(Boolean).join(', ')}`
            : 'Saved'}
        </span>
      )}
      {savedKeywords && syncKeywordsResult && centralSyncWarning(syncKeywordsResult) && (
        <span style={{ fontSize: fontSize.sm, color: color.textErrorRed, flexShrink: 1 }}>
          {centralSyncWarning(syncKeywordsResult)}
        </span>
      )}
      {saveKeywordsError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{saveKeywordsError}</span>}
    </>
  )

  const labelStyle: React.CSSProperties = FORM_LABEL
  const hintStyle: React.CSSProperties = { ...HELPER_TEXT, marginTop: 4 }
  const inputStyle: React.CSSProperties = { width: '100%', fontSize: fontSize.sm, padding: '8px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, boxSizing: 'border-box', fontFamily: 'inherit' }
  const selectStyle: React.CSSProperties = { fontSize: fontSize.sm, padding: '8px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, boxSizing: 'border-box', fontFamily: 'inherit', color: color.textSlate, background: color.white }
  const resetBtnStyle: React.CSSProperties = { fontSize: fontSize.sm, color: color.textMuted, background: 'none', border: 'none', cursor: demoLocked ? 'not-allowed' : 'pointer', padding: 0, textDecoration: 'underline' }

  // Renders either "Undo" (if this field was just reset/cleared) or the
  // reset/clear trigger itself — mutually exclusive, same slot, same style.
  function renderResetControl(field: ResettableField, hasValue: boolean, label: string) {
    if (undoValues[field] !== undefined) {
      return (
        <button type='button' onClick={() => undoReset(field)} disabled={demoLocked} style={resetBtnStyle}>
          Undo
        </button>
      )
    }
    if (!hasValue) {
      // Allowlist rather than exclude: only these three fields have a seeder
      // wired up in seedFromDefault. A future ResettableField member falls
      // through to the disabled branch below instead of silently rendering a
      // seed button that does nothing when clicked.
      const seedable: ResettableField[] = ['aiContext', 'relevanceQuestion', 'tagTaxonomy']
      if (!seedable.includes(field)) return null
      return (
        <button type='button' onClick={() => seedFromDefault(field)} disabled={demoLocked} style={resetBtnStyle}>
          Start from default
        </button>
      )
    }
    return (
      <button type='button' onClick={() => resetToDefault(field)} disabled={demoLocked} style={resetBtnStyle}>
        {label}
      </button>
    )
  }

  if (fetchError) return <div style={{ padding: '24px 32px', maxWidth: 900, margin: '0 auto' }}><SettingsNav /><div style={{ color: color.textErrorRed, fontSize: fontSize.sm, marginTop: 24 }}>{fetchError}</div></div>

  const sectionCard: React.CSSProperties = { ...CARD, padding: 24, marginBottom: 20 }
  const sectionTitle: React.CSSProperties = CARD_TITLE
  const sectionIntro: React.CSSProperties = { fontSize: fontSize.sm, color: color.textSecondary, lineHeight: 1.6, marginBottom: 20 }

  return (
    <div style={{ padding: '24px 32px', maxWidth: 900, margin: '0 auto' }}>
      <SettingsNav />
      {/* No single visible title represents this page as a whole (the sections below —
          Bill keywords, AI instructions, etc. — are co-equal, not a page title), so name
          it for screen readers with a visually-hidden <h1> instead. */}
      <h1 style={SR_ONLY}>Settings</h1>

      {demoLocked && (
        <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginBottom: 16, padding: '8px 12px', background: color.surfaceSubtle, borderRadius: radius.md, border: `1px solid ${color.borderDefault}` }}>
          This is a demo — settings are read-only.
        </div>
      )}

      <>

      {/* Bill keywords */}
      <div ref={keywordCardRef} style={sectionCard}>
        <h2 style={sectionTitle}>Bill keywords</h2>
        <div style={sectionIntro}>
          All bills from the sessions you follow are monitored and searchable, with their status and latest action kept current. Bills that match the keywords below are analyzed: they have full bill text available — processed through AI for a summary, tags, and relevance score. (Admins can also manually select bills to be analyzed even if those bills don't match keywords.)
        </div>

        {loading ? (
          <div style={hintStyle}>Loading…</div>
        ) : (
          <>
            {!keywords.trim() && (
              <div style={{ background: color.bgAmberPriority, border: `1px solid ${color.borderYellow}`, borderRadius: radius.md, padding: '10px 14px', fontSize: fontSize.sm, color: color.textAmberWarning, marginBottom: 16 }}>
                No keywords configured — bills won't be automatically captured. Add at least one keyword to start receiving bills.
              </div>
            )}

            {!editingKeywords ? (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                  <span id="config-keywords-label" style={{ ...labelStyle, marginBottom: 0 }}>Keywords</span>
                  <span style={{ fontSize: fontSize.sm, color: color.textMuted }}>
                    {savedKeywordList.length === 1 ? '1 keyword' : `${savedKeywordList.length.toLocaleString('en-US')} keywords`}
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {/* display: contents lets "+N more" sit right after the last chip; the
                      explicit role keeps it a list where Safari would drop that. */}
                  {/* eslint-disable-next-line jsx-a11y/no-redundant-roles -- not redundant under display: contents in Safari */}
                  <ul role="list" aria-labelledby="config-keywords-label" style={{ display: 'contents' }}>
                    {savedKeywordList.slice(0, KEYWORD_PREVIEW_COUNT).map((k, i) => (
                      <li key={i} style={keywordChipStyle}>{k}</li>
                    ))}
                  </ul>
                  {savedKeywordList.length > KEYWORD_PREVIEW_COUNT && (
                    <span style={{ fontSize: fontSize.sm, color: color.textMuted }}>+{savedKeywordList.length - KEYWORD_PREVIEW_COUNT} more</span>
                  )}
                </div>
                <KeywordMatchSummary keywords={keywords} savedKeywords={savedKeywordsText} />
                <div style={actionRowStyle}>
                  {/* Not disabled in demo mode: there it opens the read-only table, and says so. */}
                  <button ref={editKeywordsBtnRef} type="button" onClick={openKeywordEditor} style={{ ...inlineEditCancelStyle(), padding: '8px 14px' }}>
                    {demoLocked ? 'Show all keywords' : 'Edit keywords'}
                  </button>
                  {keywordSaveStatus}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                    <span id="config-keywords-label" style={{ ...labelStyle, marginBottom: 0 }}>Keywords</span>
                    {renderResetControl('keywords', !!keywords.trim(), 'Clear')}
                  </div>
                  <div ref={keywordGroupRef} role="group" aria-labelledby="config-keywords-label">
                    <KeywordTable
                      rows={keywordRows}
                      saved={savedKeywordList}
                      idPrefix="config-keywords"
                      disabled={demoLocked}
                      maxHeight={KEYWORD_TABLE_MAX_HEIGHT}
                      onChange={rows => { setKeywordRows(rows); clearUndoValue('keywords') }}
                      onSort={rows => {
                        // Same capture-once rule as the tag table's sort: Undo
                        // returns to the order before sorting began.
                        setUndoValues(prev => 'keywords' in prev ? prev : { ...prev, keywords: keywordRows })
                        setKeywordRows(rows)
                      }}
                    />
                  </div>
                  <KeywordMatchSummary keywords={keywords} savedKeywords={savedKeywordsText} />
                  <Fold collapsed={{ lines: 2 }} style={HELPER_TEXT} wrapperStyle={{ marginTop: 4 }}>
                    <HintText text={'One keyword or phrase per row. Paste a list, one per line, to add many at once. Matching is case-insensitive and checks bill titles, descriptions, and bill numbers. A keyword on its own matches a whole word: `election` matches "election" but not "elections" or "selection". Add `*` to widen it — `election*` also matches "elections". `*corporat*` matches "corporations" and "incorporated". Multi-word phrases work the same way: `board of canvassers` matches that exact phrase. Use `#` for a single digit: `5.#*` matches "5.02" and "5.35" but not "115.385" — useful when a keyword is a number, like a statute section. A new keyword can be at most 60 characters with at most 3 wildcards (`*` or `#`). Keywords already saved keep working.'} />
                  </Fold>
                </div>

                <div style={actionRowStyle}>
                  <button onClick={handleSaveKeywords} disabled={savingKeywords || demoLocked} style={actionBtnRed(savingKeywords || demoLocked)}>
                    {savingKeywords ? 'Saving…' : 'Save keywords and sync'}
                  </button>
                  {/* In demo mode nothing can be edited, so there is nothing to cancel. */}
                  {savedKeywordList.length > 0 && (
                    <button type="button" onClick={cancelKeywordEdit} disabled={savingKeywords} style={{ ...inlineEditCancelStyle(), padding: '8px 14px' }}>
                      {demoLocked ? 'Hide keywords' : 'Cancel'}
                    </button>
                  )}
                  {keywordSaveStatus}
                  <span style={{ fontSize: fontSize.sm, color: color.textMuted, flexBasis: '100%' }}>
                    Saves keywords, queues new matches for <em>analysis</em>, and downgrades bills that no longer match to <em>monitoring</em>. (Bills with existing interactions, positions, or that admins have manually selected for analysis are not downgraded.)
                  </span>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* AI instructions */}
      <div style={sectionCard}>
        <h2 style={sectionTitle}>AI instructions</h2>
        <div style={sectionIntro}>
          When a bill is analyzed, the AI reads its full text and assigns it a summary, a relevance score, and a set of tags. The instructions below control how it does that.
        </div>

        {loading ? (
          <div style={hintStyle}>Loading…</div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                  <label htmlFor="config-ai-context" style={{ ...labelStyle, marginBottom: 0 }}>Bill summary</label>
                  {renderResetControl('aiContext', !!aiContext.trim(), 'Reset to default')}
                </div>
                <ResizableTextarea
                  id="config-ai-context"
                  value={aiContext}
                  onChange={(e) => editField('aiContext', setAiContext)(e.target.value)}
                  initialHeight={200}
                  minHeight={60}
                  style={aiTextareaStyle}
                  placeholder={buildDefaultAiContext(associationName)}
                />
                <div style={hintStyle}>System instructions sent to the AI for every bill. Controls the summary style and framing.</div>
                <ChangedLine field="ai_context" records={aiRecords} testId="ai-context-changed" />
                {isAiConfigDefault(aiContext) && (
                  <div style={hintStyle}>
                    Leaving this blank uses the generic instructions shown above. Personalizing them improves summaries and relevance scores.
                  </div>
                )}
                <div style={{ marginTop: 14 }}>
                  <div data-testid="claim-links-box" style={settingBox(demoLocked)}>
                    <div data-testid="claim-links-header" style={SETTING_BOX_HEADER}>
                      <div>
                        <div data-testid="claim-links-label" style={SETTING_BOX_TITLE}>Summary citations</div>
                        <div data-testid="claim-links-copy" style={SETTING_BOX_DESC}>
                          Each statement in a bill summary cites and links to the associated passage in the bill. This will increase AI costs slightly.
                        </div>
                      </div>
                      <IosToggle
                        checked={claimLinks}
                        disabled={demoLocked}
                        busy={savingClaimLinks}
                        onChange={(n) => void handleToggleClaimLinks(n)}
                        ariaLabel="Summary citations"
                      />
                    </div>
                    {/* One polite live region for the result and any error. It's seen only when it's an error. */}
                    <div data-testid="claim-links-status" role="status" aria-live="polite" style={saveClaimLinksError ? { ...hintStyle, color: color.textErrorRed } : SR_ONLY}>{claimLinksAnnouncement}</div>
                  </div>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                  <label htmlFor="config-relevance-question" style={{ ...labelStyle, marginBottom: 0 }}>Relevance score</label>
                  {renderResetControl('relevanceQuestion', !!relevanceQuestion.trim(), 'Reset to default')}
                </div>
                <ResizableTextarea
                  id="config-relevance-question"
                  value={relevanceQuestion}
                  onChange={(e) => editField('relevanceQuestion', setRelevanceQuestion)(e.target.value)}
                  initialHeight={120}
                  minHeight={60}
                  style={aiTextareaStyle}
                  placeholder={buildDefaultRelevanceQuestion(associationName)}
                />
                <div style={hintStyle}>Prompt sent to guide the AI in scoring each bill's relevance from 1–10.</div>
                <ChangedLine field="relevance_question" records={aiRecords} testId="relevance-question-changed" />
                {isAiConfigDefault(relevanceQuestion) && (
                  <div style={hintStyle}>
                    Leaving this blank uses the generic instructions shown above. Personalizing them improves summaries and relevance scores.
                  </div>
                )}
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                  <span id="config-tags-label" style={{ ...labelStyle, marginBottom: 0 }}>
                    Tags
                    <span data-testid="tag-count" style={{ ...COUNT_BADGE, marginLeft: 6 }}>
                      {rowsToTaxonomy(taxonomyRows).length}
                    </span>
                  </span>
                  {renderResetControl('tagTaxonomy', rowsToTaxonomy(taxonomyRows).length > 0, 'Clear all')}
                </div>
                {/* The tag table's grip is not a Tab stop, so unlike custom
                    fields nothing focusable advertises the shortcut on screen
                    — and at narrow widths mobile.css hides the grip outright.
                    Same sentence as custom fields, from the same constant, so
                    the two cannot come to describe the shortcut differently. */}
                <div role="group" aria-labelledby="config-tags-label">
                  <TagTaxonomyTable
                    rows={taxonomyRows}
                    idPrefix="config-tags"
                    onChange={rows => { setTaxonomyRows(rows); clearUndoValue('tagTaxonomy') }}
                    onSort={rows => {
                      // A sort discards a hand-curated order, so it must be
                      // undoable through the Tags field's existing Undo
                      // affordance — the same capture-before-overwrite
                      // resetToDefault and seedFromDefault already use.
                      //
                      // Unlike those two, the sort trigger stays on screen
                      // after it fires, so nothing stops a second click.
                      // Capturing unconditionally would let that second
                      // click overwrite the captured value with the
                      // already-sorted rows, silently replacing "undo back
                      // to my hand-curated order" with "undo back to my
                      // first sort." Capturing only when nothing is captured
                      // yet keeps Undo meaning "back to before I started
                      // sorting" no matter how many times the header is
                      // clicked in a row. handleSaveAi deletes
                      // undoValues.tagTaxonomy on a successful save, and
                      // undoReset clears it too, so this guard can never
                      // strand a stale value.
                      setUndoValues(prev => 'tagTaxonomy' in prev ? prev : { ...prev, tagTaxonomy: taxonomyRows })
                      setTaxonomyRows(rows)
                    }}
                  />
                </div>
                <div style={hintStyle}>
                  List of tags for the AI to assign to bills. It will only assign
                  tags from this list.
                </div>
                <ChangedLine field="tag_taxonomy" records={aiRecords} testId="tag-taxonomy-changed" />
                {isAiConfigDefault(tagTaxonomy) && (
                  <div style={hintStyle}>
                    Leaving this blank uses the generic tag list. Personalizing it keeps tags
                    meaningful to your {orgNoun}'s own priorities and issue areas.
                  </div>
                )}
              </div>
            </div>

            <div style={actionRowStyle}>
              <button onClick={handleSaveAi} disabled={savingAi || demoLocked} style={actionBtnBlue(savingAi || demoLocked)}>
                {savingAi ? 'Saving…' : 'Save AI instructions'}
              </button>
              {savedAi && (
                <span style={{ fontSize: fontSize.sm, color: color.textSuccess, flexShrink: 0 }}>
                  {saveAiResult ? `Saved — ${saveAiResult.queued} bill${saveAiResult.queued !== 1 ? 's' : ''} queued` : 'Saved'}
                </span>
              )}
              {saveAiError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{saveAiError}</span>}
            </div>
          </>
        )}
      </div>

      {/* New matches */}
      <div style={sectionCard}>
        <h2 style={sectionTitle}>New matches</h2>
        <div style={sectionIntro}>
          New matches include newly filed bills and older bills found after a keyword change or a newly added state. They wait in the “New matches” list on the Bills page for a priority decision. Raise the minimum relevance score to hide low-relevance matches from that list.
        </div>
        {loading ? (
          <div style={hintStyle}>Loading…</div>
        ) : (
          <>
            <style>{`
              input[type=range].config-relevance-slider { -webkit-appearance: none; appearance: none; background: transparent; height: 14px; }
              input[type=range].config-relevance-slider::-webkit-slider-runnable-track {
                background: linear-gradient(to right, ${color.accentAmber} 0%, ${color.accentAmber} ${(newMatchMinRelevance / 10) * 100}%, ${color.borderDefault} ${(newMatchMinRelevance / 10) * 100}%, ${color.borderDefault} 100%);
                height: 4px; border-radius: 4px;
              }
              input[type=range].config-relevance-slider::-webkit-slider-thumb {
                -webkit-appearance: none; width: 14px; height: 14px; background: ${color.accentAmber};
                border-radius: 50%; margin-top: -5px; cursor: pointer; box-shadow: 0 1px 3px rgba(0,0,0,0.2);
              }
              input[type=range].config-relevance-slider::-moz-range-track { background: ${color.borderDefault}; height: 4px; border-radius: 4px; }
              input[type=range].config-relevance-slider::-moz-range-progress { background: ${color.accentAmber}; height: 4px; border-radius: 4px 0 0 4px; }
              input[type=range].config-relevance-slider::-moz-range-thumb { background: ${color.accentAmber}; border-radius: 50%; width: 14px; height: 14px; border: none; cursor: pointer; }
            `}</style>
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 8,
              background: newMatchMinRelevance > 0 ? color.bgInfo : color.white,
              border: `1px solid ${newMatchMinRelevance > 0 ? color.tagBorderBlue : color.borderDefault}`,
              borderRadius: radius.md, padding: '6px 10px',
            }}>
              <label style={{ fontSize: fontSize.sm, whiteSpace: 'nowrap', color: newMatchMinRelevance > 0 ? color.linkBlue : color.textSlate, fontWeight: newMatchMinRelevance > 0 ? fontWeight.medium : fontWeight.normal }}>
                Minimum relevance: <span style={{ display: 'inline-block', width: 26, textAlign: 'left' }}>{newMatchMinRelevance === 0 ? 'All' : newMatchMinRelevance < 10 ? `${newMatchMinRelevance}+` : '10'}</span>
              </label>
              <input
                type='range'
                className='config-relevance-slider'
                min={0}
                max={10}
                step={1}
                value={newMatchMinRelevance}
                onChange={(e) => setNewMatchMinRelevance(Number(e.target.value))}
                style={{ width: 120, cursor: 'pointer' }}
              />
            </div>
            <div style={{ ...hintStyle, marginTop: 8 }}>Relevance runs 1–10. “All” (0) surfaces every match; higher values hide lower-relevance bills.</div>
            <div style={actionRowStyle}>
              <button onClick={handleSaveNewMatch} disabled={savingNewMatch || demoLocked} style={actionBtnBlue(savingNewMatch || demoLocked)}>
                {savingNewMatch ? 'Saving…' : 'Save'}
              </button>
              {savedNewMatch && <span style={{ fontSize: fontSize.sm, color: color.textSuccess, flexShrink: 0 }}>Saved</span>}
              {saveNewMatchError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{saveNewMatchError}</span>}
            </div>
          </>
        )}
      </div>

      {/* Emails */}
      <EmailsSection loading={loading} emailsEnabled={emailsEnabled} weekAheadDay={weekAheadDay} />

      {/* Custom fields */}
      <div style={sectionCard}>
        <h2 style={sectionTitle}>Custom fields</h2>
        <div style={sectionIntro}>
          Define fields that appear on every bill detail page. Admins and owners can set values per bill.
          Fields are hidden from members until at least one value is set.
        </div>

        {/* Field list */}
        {customFields.length > 0 && (
          <div style={{ border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, overflow: 'hidden', marginBottom: 14, position: 'relative' }}>
            {/* First child, not last: the tail drop zone below has to stay
                the last thing in this container. SR_ONLY is absolutely
                positioned, and this container is the nearest relative one. */}
            <ReorderLiveRegion announcement={cfDnd.announcement} />
            {customFields.map((field, i) => (
              <div key={field.id}>
                {cfDnd.indicatorBefore(i) && <DropIndicator />}
                {/* The drop target is the whole row, but `draggable` is on the
                    grip alone (below). With it on the row the grip was purely
                    decorative and the browser's drag image was the entire row —
                    the "whole row moving" feel neither of the other two lists
                    has. The source row's dimming is state-driven too, rather
                    than a style.opacity mutation on the DOM node, so React is
                    never rendering against a value it does not own. */}
                <div
                  {...cfDnd.dropProps(i)}
                  style={{ display: 'flex', alignItems: 'center', padding: '10px 12px', background: color.white, borderTop: i > 0 ? `1px solid ${color.surfaceMuted}` : 'none', gap: 10, cursor: 'default', ...cfDnd.sourceStyle(i) }}
                >
                  {cfEditing === field.id ? (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {/* Name and the two actions share one line. The dropdown
                          controls below stay stacked — they are further fields,
                          not actions, so they do not belong on the button row. */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="text"
                          value={cfEditName}
                          onChange={e => setCfEditName(e.target.value)}
                          style={{ flex: 1, minWidth: 0, fontSize: fontSize.sm, padding: '5px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, fontFamily: 'inherit' }}
                        />
                        <button onClick={() => handleSaveCustomFieldEdit(field.id)} disabled={demoLocked} style={inlineEditSaveStyle(demoLocked)}>Save</button>
                        <button onClick={() => { setCfEditing(null); setCfEditError(null) }} style={inlineEditCancelStyle()}>Cancel</button>
                      </div>
                      {field.type === 'dropdown' && (
                        <>
                          {cfEditOptions.map((row, n) => (
                            <div key={row.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <input
                                type="text"
                                aria-label={`Option ${n + 1}`}
                                ref={el => { if (el) cfOptionInputs.current.set(row.id, el); else cfOptionInputs.current.delete(row.id) }}
                                value={row.text}
                                onChange={e => setCfEditOptions(prev => prev.map((r, j) => j === n ? { ...r, text: e.target.value } : r))}
                                style={{ flex: 1, minWidth: 0, fontSize: fontSize.sm, padding: '5px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, fontFamily: 'inherit' }}
                              />
                              <button
                                type="button"
                                aria-label={`Remove option ${n + 1}`}
                                onClick={() => {
                                  // Focus the row that takes this one's place, else the one before it, else Add option.
                                  const after = cfEditOptions[n + 1] ?? cfEditOptions[n - 1]
                                  setCfOptionFocus(after ? after.id : 'add')
                                  setCfEditOptions(prev => prev.filter((_, j) => j !== n))
                                }}
                                style={inlineEditCancelStyle()}
                              >Remove</button>
                            </div>
                          ))}
                          <button
                            type="button"
                            ref={cfAddOptionButton}
                            onClick={() => {
                              const row = newOptionRow()
                              setCfOptionFocus(row.id)
                              setCfEditOptions(prev => [...prev, row])
                            }}
                            style={{ ...inlineEditCancelStyle(), alignSelf: 'flex-start' }}
                          >Add option</button>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: fontSize.sm, color: color.textSlate, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={cfEditMultiple}
                              onChange={e => setCfEditMultiple(e.target.checked)}
                              style={{ margin: 0, accentColor: color.accentBlue }}
                            />
                            Allow multiple selections
                          </label>
                        </>
                      )}
                      {cfEditError && (
                        <div style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{cfEditError}</div>
                      )}

                    </div>
                  ) : (
                    <>
                      <span
                        {...cfDnd.gripProps(i)}
                        style={{ fontSize: fontSize.base, color: demoLocked ? color.borderDefault : color.borderStrong, cursor: demoLocked ? 'not-allowed' : 'grab', userSelect: 'none', flexShrink: 0 }}
                      >⠿</span>
                      <span style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium }}>{field.name}</span>
                      {/* Hover handlers sit on the wrapper, not the button. A disabled
                          button fires no pointer events, so on a demo tenant — where
                          every one of these is disabled — the tooltip explaining the
                          control would never appear, which is exactly when a visitor
                          most needs it. */}
                      <span
                        onMouseEnter={e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setCfTooltip({ key: `${field.id}-edit`, x: r.left + r.width / 2, y: r.top }) }}
                        onMouseLeave={() => setCfTooltip(null)}
                        style={{ display: 'inline-flex', alignItems: 'center' }}
                      >
                        <button
                          onClick={demoLocked ? undefined : () => {
                            setCfEditing(field.id)
                            setCfEditName(field.name)
                            setCfEditOptions(field.type === 'dropdown' ? rowsFromOptions(field.options) : [])
                            setCfEditMultiple(field.multiple ?? false)
                            setCfEditError(null)
                          }}
                          disabled={demoLocked}
                          style={{ background: 'none', border: 'none', color: demoLocked ? color.borderDefault : color.textMuted, cursor: demoLocked ? 'not-allowed' : 'pointer', padding: '2px', display: 'inline-flex', alignItems: 'center' }}
                        >
                          <span className="material-symbols-outlined" style={{ fontSize: fontSize.xl }}>edit</span>
                        </button>
                      </span>
                      <span style={{ flex: 1 }} />
                      {field.type === 'text' && (
                        <span
                          onMouseEnter={e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setCfTooltip({ key: `${field.id}-pin`, x: r.left + r.width / 2, y: r.top }) }}
                          onMouseLeave={() => setCfTooltip(null)}
                          style={{ display: 'inline-flex', alignItems: 'center' }}
                        >
                        <button
                          onClick={demoLocked ? undefined : async () => {
                            const newPinned = !field.pinned
                            await apiFetch(`/admin/custom-fields/${field.id}`, {
                              method: 'PUT',
                              body: JSON.stringify({ pinned: newPinned }),
                            })
                            setCustomFields(prev => prev.map(f => f.id === field.id ? { ...f, pinned: newPinned } : f))
                          }}
                          disabled={demoLocked}
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: demoLocked ? 'not-allowed' : 'pointer',
                            padding: 2,
                            display: 'flex',
                            alignItems: 'center',
                            color: field.pinned ? color.accentBlue : color.borderStrong,
                          }}
                        >
                          <span
                            className="material-symbols-outlined"
                            style={{
                              fontSize: fontSize.xl,
                              fontVariationSettings: field.pinned ? "'FILL' 1" : "'FILL' 0",
                              transform: 'rotate(45deg)',
                              display: 'inline-block',
                            }}
                          >
                            keep
                          </span>
                        </button>
                        </span>
                      )}
                      <span
                        onMouseEnter={e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setCfTooltip({ key: `${field.id}-type`, x: r.left + r.width / 2, y: r.top }) }}
                        onMouseLeave={() => setCfTooltip(null)}
                        style={{
                          fontSize: fontSize.sm, padding: '2px 8px', borderRadius: radius.lg, fontWeight: fontWeight.medium,
                          display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'default',
                          ...(field.type === 'binary' ? { background: color.bgAmberPriority, color: color.textAmberDark }
                            : field.type === 'dropdown' ? { background: color.bgBlueChip, color: color.linkBlue }
                            // countChipBg, not surfaceMuted: the near-white surfaceMuted fill
                            // made this chip vanish against the white card while its amber/blue/
                            // violet siblings read as chips.
                            : field.type === 'text' ? { background: color.countChipBg, color: color.textSlate500 }
                            : { background: color.bgVioletChip, color: color.textVioletChip })
                        }}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: fontSize.base }}>
                          {field.type === 'binary' ? 'check_box' : field.type === 'dropdown' ? 'list' : field.type === 'text' ? 'notes' : 'event'}
                        </span>
                        {field.type === 'binary' ? 'Checkbox'
                          : field.type === 'dropdown' ? `${field.multiple ? 'Multi-dropdown' : 'Dropdown'} · ${field.options?.length ?? 0} options`
                          : field.type === 'text' ? 'Text'
                          : 'Date'}
                      </span>
                      <button
                        onClick={demoLocked ? undefined : () => handleDeleteCustomField(field.id)}
                        disabled={demoLocked}
                        style={{ background: 'none', border: 'none', color: demoLocked ? color.borderDefault : color.textErrorRed, cursor: demoLocked ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', padding: 0 }}
                        title={demoLocked ? undefined : `Delete "${field.name}"`}
                      ><span className="material-symbols-outlined" style={{ fontSize: fontSize.base }}>delete</span></button>
                      {cfTooltip && cfTooltip.key.startsWith(field.id) && (() => {
                        const el = cfTooltip.key.slice(field.id.length + 1)
                        const text = el === 'pin'
                          ? (field.pinned
                            ? 'Unpin this field. Pinned fields, when they are filled out, appear above the AI summary on bill detail pages.'
                            : 'Pin this field. Pinned fields, when they are filled out, appear above the AI summary on bill detail pages.')
                          : el === 'edit'
                            ? (demoLocked ? 'Rename this field, or change its dropdown options — locked in the demo' : 'Edit')
                            : (field.type === 'binary' ? 'Yes/no toggle'
                              : field.type === 'dropdown' ? 'Pick from a predefined list'
                              : field.type === 'text' ? 'Free-form text with markdown; URLs auto-linked'
                              : 'Date picker')
                        return (
                          <span style={{ ...tooltipPosition(cfTooltip), ...TOOLTIP_STYLE, maxWidth: 280, whiteSpace: 'normal' }}>
                            {text}
                          </span>
                        )
                      })()}
                    </>
                  )}
                </div>
              </div>
            ))}
            {/* The append-at-end zone, which insert-before semantics cannot
                otherwise reach. It is not a special case in the primitive:
                it is simply slot `count`. */}
            <div {...cfDnd.tailDropProps()} style={{ minHeight: 8 }}>
              {cfDnd.indicatorAtEnd() && <DropIndicator />}
            </div>
          </div>
        )}
        {customFields.length === 0 && (
          <div style={{ fontSize: fontSize.sm, color: color.textMuted, marginBottom: 14 }}>No custom fields defined yet.</div>
        )}

        {/* Add new field form */}
        <div role="group" aria-label="Add custom field">
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <label htmlFor="cf-new-name" style={{ ...FORM_LABEL, ...CF_LABEL }}>Name</label>
            <input
              id="cf-new-name"
              type="text"
              value={cfName}
              onChange={e => setCfName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddCustomField()}
              placeholder="Field name…"
              aria-required="true"
              style={{ fontSize: fontSize.sm, padding: '5px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, width: 180, fontFamily: 'inherit', color: color.textSlate }}
            />
          </div>
          <div>
            <label htmlFor="cf-new-type" style={{ ...FORM_LABEL, ...CF_LABEL }}>Type</label>
            <select
              id="cf-new-type"
              value={cfType}
              onChange={e => setCfType(e.target.value as typeof cfType)}
              style={{ ...selectStyle, width: '100%' }}
            >
              <option value="text">Text</option>
              <option value="binary">Checkbox</option>
              <option value="dropdown">Dropdown</option>
              <option value="date">Date</option>
            </select>
          </div>
          {cfType === 'dropdown' && (
            <>
              <div>
                <label htmlFor="cf-new-options" style={{ ...FORM_LABEL, ...CF_LABEL }}>Options (comma-separated)</label>
                <input
                  id="cf-new-options"
                  type="text"
                  value={cfOptions}
                  onChange={e => setCfOptions(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && handleAddCustomField()}
                  placeholder="Option 1, Option 2, Option 3"
                  aria-required="true"
                  style={{ fontSize: fontSize.sm, padding: '5px 10px', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, width: 260, fontFamily: 'inherit', color: color.textSlate }}
                />
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: fontSize.sm, color: color.textSlate, cursor: 'pointer', paddingBottom: 6 }}>
                <input
                  type="checkbox"
                  checked={cfMultiple}
                  onChange={e => setCfMultiple(e.target.checked)}
                  style={{ margin: 0, accentColor: color.accentBlue }}
                />
                Allow multiple selections
              </label>
            </>
          )}
          <button
            {...cfGate.buttonProps(handleAddCustomField)}
            style={{ ...primaryButtonColors(cfGate.disabled), border: 'none', borderRadius: radius.md, padding: '8px 20px', cursor: !cfGate.disabled ? 'pointer' : 'not-allowed', fontSize: fontSize.sm, fontWeight: fontWeight.medium }}
          >
            {cfAdding ? 'Adding…' : 'Add field'}
          </button>
        </div>
        {/* Below the fields-and-button row, never in it: revealing it must not move Add field. */}
        <MissingRequiredReason {...cfGate.reasonProps} />
        </div>

      </div>

      {/* File attachments: storage against the quota (shown only while attachments are on) */}
      <AttachmentStorage />

      {/* Labels */}
      <div style={sectionCard}>
        <h2 style={sectionTitle}>Labels</h2>
        <div style={sectionIntro}>
          Display labels shown throughout the app. These are cosmetic — changing them doesn't affect any bill data.
        </div>
        {loading ? (
          <div style={hintStyle}>Loading…</div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <label htmlFor="config-association-name" style={labelStyle}>Group name</label>
                <input id="config-association-name" value={associationName} onChange={(e) => setAssociationName(e.target.value)} style={inputStyle} placeholder="e.g. Prairie Policy Alliance" />
                <div style={hintStyle}>Shown in the top-left of the sidebar.</div>
              </div>
              <div>
                <label htmlFor="config-noun-choice" style={labelStyle}>What you call your group</label>
                <select
                  id="config-noun-choice"
                  value={nounChoice}
                  onChange={(e) => {
                    const v = e.target.value
                    setNounChoice(v)
                    if (v === 'custom') { setOrgNoun(normalizeOrgNoun(customNoun)) }
                    else { setOrgNoun(v); setCustomNoun('') }
                  }}
                  style={{ ...selectStyle, width: '100%' }}
                >
                  <option value="team">Team</option>
                  <option value="association">Association</option>
                  <option value="coalition">Coalition</option>
                  <option value="custom">Custom…</option>
                </select>
                {nounChoice === 'custom' && (
                  <input
                    value={customNoun}
                    onChange={(e) => { setCustomNoun(e.target.value); setOrgNoun(normalizeOrgNoun(e.target.value)) }}
                    style={{ ...inputStyle, marginTop: 8 }}
                    placeholder="e.g. league, network, caucus"
                    maxLength={MAX_ORG_NOUN_LENGTH}
                  />
                )}
                <div style={hintStyle}>The word for your group in copy like "your {orgNoun}'s position." Used throughout the app.</div>
              </div>
            </div>

            <div style={actionRowStyle}>
              <button onClick={handleSaveLabels} disabled={savingLabels || demoLocked} style={actionBtnBlue(savingLabels || demoLocked)}>
                {savingLabels ? 'Saving…' : 'Save'}
              </button>
              {savedLabels && <span style={{ fontSize: fontSize.sm, color: color.textSuccess }}>Saved</span>}
              {saveLabelsError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed }}>{saveLabelsError}</span>}
            </div>
          </>
        )}
      </div>

      {showScopeModal && (
        <ReprocessScopeModal
          matchedBillsCount={matchedBillsCount}
          prioritizedBillsCount={prioritizedBillsCount}
          onChoose={runReprocess}
          onDismiss={() => setShowScopeModal(false)}
          {...(scopeModalReason === 'claimLinks' ? CLAIM_LINKS_SCOPE_COPY : {})}
        />
      )}

      {/* Additional operations */}
      <div style={{ ...sectionCard, marginBottom: 0 }}>
        <h2 style={sectionTitle}>Additional operations</h2>

        <div style={actionRowStyleFirst}>
          <div
            className="export-download-button"
            role="button"
            tabIndex={0}
            aria-disabled={exporting || demoLocked}
            onClick={exporting || demoLocked ? undefined : handleExport}
            onKeyDown={(e) => {
              if (exporting || demoLocked) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                handleExport()
              }
            }}
            style={{
              width: 224, flexShrink: 0, borderRadius: radius.md, padding: '8px 14px',
              ...primaryButtonColors(exporting || demoLocked),
              cursor: exporting || demoLocked ? 'not-allowed' : 'pointer',
              fontSize: fontSize.sm, fontWeight: fontWeight.medium, lineHeight: 1.4,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
              userSelect: 'none',
            }}
          >
            {exporting ? (exportProgress ?? 'Exporting…') : (
              <>
                Download all data as
                <select
                  value={exportFormat}
                  onClick={e => e.stopPropagation()}
                  onKeyDown={e => e.stopPropagation()}
                  onChange={e => { e.stopPropagation(); setExportFormat(e.target.value as 'csv' | 'json') }}
                  style={{
                    background: 'transparent', color: color.textOnFill, border: 'none',
                    borderBottom: '1px solid color-mix(in srgb, currentColor 60%, transparent)',
                    fontSize: fontSize.sm, fontWeight: fontWeight.semibold, cursor: 'pointer',
                    padding: 0, outline: 'none', fontFamily: 'inherit',
                  }}
                >
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                </select>
              </>
            )}
          </div>
          <span style={{ fontSize: fontSize.sm, color: color.textMuted, flexShrink: 1 }}>
            {discussionOn
              ? "Downloads a zip of every bill you track, have analyzed with AI, have prioritized, or that has any engagement (votes, positions, comments, or notes). The zip also contains data on members, votes, positions, comments, personal notes, custom fields, calendar events, and bill amendments, supplements, and roll-call votes, plus your team's setup: roles, saved views, settings, and companion groups with their history. Full bill text is not included; access that text via the legislature links in the export."
              : "Downloads a zip of every bill you track, have analyzed with AI, have prioritized, or that has any engagement (positions or notes). The zip also contains data on members, positions, personal notes, custom fields, calendar events, and bill amendments, supplements, and roll-call votes, plus your team's setup: roles, saved views, settings, and companion groups with their history. Comments and member votes are turned off, so they are left out. Full bill text is not included; access that text via the legislature links in the export."}
          </span>
          {exportError && <span style={{ fontSize: fontSize.sm, color: color.textErrorRed, flexShrink: 0 }}>{exportError}</span>}
          <span role="status" data-testid="export-notice" style={{ fontSize: fontSize.sm, color: color.textSecondary, flexShrink: 0 }}>{exportNotice}</span>
        </div>

        <div style={actionRowStyle}>
          <button onClick={handleRefreshMetadata} disabled={refreshingAll || demoLocked} style={actionBtnRed(refreshingAll || demoLocked)}>
            {refreshingAll ? 'Working…' : 'Refresh bill metadata'}
          </button>
          <span style={{ fontSize: fontSize.sm, color: color.textMuted, flexShrink: 1 }}>
            Refreshes every bill's sponsors, committee, history, and status from the central LegiScan cache. AI summaries are not touched. Use if bill details look stale.
          </span>
          {refreshAllResult && <span style={{ fontSize: fontSize.sm, color: color.textSecondary, flexShrink: 0 }}>{refreshAllResult}</span>}
        </div>

        {(user?.role === 'admin' || user?.role === 'owner') && (
          <div style={actionRowStyle}>
            <button onClick={handleRotateCalendarSlug} disabled={rotatingCalSlug || demoLocked} style={actionBtnRed(rotatingCalSlug || demoLocked)}>
              {rotatingCalSlug ? 'Resetting…' : 'Reset calendar link'}
            </button>
            <span style={{ fontSize: fontSize.sm, color: color.textMuted, flexShrink: 1 }}>
              Generates a new calendar subscription link and immediately disables the old one. Use this if the current link may have been shared with someone who should no longer have access.
            </span>
            {rotateCalResult && <span style={{ fontSize: fontSize.sm, color: rotateCalResult.startsWith('Failed') ? color.textErrorRed : color.textSecondary, flexShrink: 0 }}>{rotateCalResult}</span>}
          </div>
        )}

        {(user?.role === 'admin' || user?.role === 'owner') && (
          <div style={actionRowStyle}>
            <button onClick={handleClearInteractions} disabled={clearingInteractions || demoLocked || user?.role !== 'owner'} style={actionBtnRed(clearingInteractions || demoLocked || user?.role !== 'owner')}>
              {clearingInteractions ? 'Clearing…' : 'Clear all member interactions'}
            </button>
            <span style={{ fontSize: fontSize.sm, color: color.textMuted, flexShrink: 1 }}>
              Permanently deletes all votes, comments, notes, official positions, bill priorities, and feed history. Members, bills, and AI summaries are kept. <strong>Only owners can do this. It cannot be undone.</strong>
            </span>
            {clearResult && <span style={{ fontSize: fontSize.sm, color: clearResult === 'Cleared.' ? color.textSuccess : color.textErrorRed, flexShrink: 0 }}>{clearResult}</span>}
          </div>
        )}

      </div>

      </>

    </div>
  )
}
