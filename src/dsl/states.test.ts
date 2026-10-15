import { describe, expect, it } from 'vitest'
import { cloneDoc, removeParticipant, renameParticipant } from './edit'
import { parse } from './parser'
import { serialize } from './serializer'
import {
  choiceReaching,
  deriveLifecycles,
  formatState,
  parseStateBody,
  resolveEntity,
  rowAtStep,
  stateTimeline,
  walkedDetours,
  walkStates,
} from './states'

/**
 * A cut-down ingest-and-analysis flow: one table with a status column, one
 * failure branch, and a trailing `opt` that is a separate journey — which is
 * exactly the shape that tempts a derivation into inventing transitions.
 */
const FLOW = `sequenceDiagram
  participant UI : client
  participant Pre
  participant RDS : aws:rds

  UI->>Pre: (1) Upload @Upload
  alt clean
    Pre->>RDS: (2) Store the applicant @Store
    State applicants: -> processing
    Pre->>RDS: (3) Flag ready @MarkReady
    RDS-->>Pre: Flagged
    State applicants: processing -> ready_for_analysis
    State uploads: ready_for_analysis
  else pii detected (unhappy)
    Pre->>RDS: Record the rejection @Reject
    State uploads: -> rejected_pii
  end
  Pre->>RDS: (4) Claim @Claim
  State applicants: ready_for_analysis -> analysing
  opt export
    UI->>Pre: (5) Export @Export
    State applicants: complete
  end

table uploads @RDS {
  upload_id: int required
  status: enum[processing,ready_for_analysis,rejected_pii,rejected_malware] required
}

table applicants @RDS {
  application_id: string required
  status: enum[processing,ready_for_analysis,analysing,complete,dead_letter] required
}
${['Upload', 'Store', 'MarkReady', 'Reject', 'Claim', 'Export']
  .map((name) => `\ncontract ${name} {\n  transport: generic-async\n}`)
  .join('\n')}
`

describe('state lines', () => {
  it('reads all three forms', () => {
    expect(parseStateBody('a', 'x -> y')).toEqual({ entity: 'a', kind: 'moves', from: 'x', to: 'y' })
    expect(parseStateBody('a', '-> y')).toEqual({ entity: 'a', kind: 'creates', to: 'y' })
    expect(parseStateBody('a', 'y')).toEqual({ entity: 'a', kind: 'holds', to: 'y' })
    expect(parseStateBody('a', 'two words')).toBeUndefined()
    expect(parseStateBody('a', 'x ->')).toBeUndefined()
  })

  it('parses into notes that carry the state, the canonical text and the lane', () => {
    const { doc, errors, warnings } = parse(FLOW)
    expect(errors).toEqual([])
    expect(warnings).toEqual([])
    const states = doc.notes.filter((n) => n.state)
    expect(states).toHaveLength(6)
    expect(states[1]).toMatchObject({
      state: { entity: 'applicants', kind: 'moves', from: 'processing', to: 'ready_for_analysis' },
      text: 'applicants: processing → ready_for_analysis',
      // Drawn on the lane of the table it is about, not where it was written.
      over: ['RDS'],
    })
  })

  it('round-trips', () => {
    const once = serialize(parse(FLOW).doc)
    expect(once).toContain('State applicants: processing -> ready_for_analysis')
    expect(once).toContain('State applicants: -> processing')
    expect(once).toContain('State uploads: ready_for_analysis')
    expect(serialize(parse(once).doc)).toBe(once)
  })

  it('is not confused with a participant called State', () => {
    const { doc, errors } = parse('sequenceDiagram\n  State ->> B: hi\n  State->>B: again')
    expect(errors).toEqual([])
    expect(doc.messages.map((m) => m.from)).toEqual(['State', 'State'])
  })

  it('reports a line it cannot read', () => {
    const { errors } = parse('sequenceDiagram\n  State applicants: one two')
    expect(errors[0].message).toMatch(/Could not parse state/)
  })

  it('warns on a value the column does not declare', () => {
    const { warnings } = parse(`${FLOW}\n`.replace('-> rejected_pii', '-> refused'))
    expect(warnings.map((w) => w.message)).toEqual([
      expect.stringMatching(/"refused" is not a value of uploads\.status/),
    ])
  })

  it('warns on a dotted name the schema contradicts, and not on a free entity', () => {
    const src = `sequenceDiagram
  A->>B: go
  State uploads.phase: started
  State nowhere.status: started
  State workbook: scanned

table uploads @B {
  status: enum[open] required
}`
    const messages = parse(src).warnings.map((w) => w.message)
    expect(messages).toEqual([
      expect.stringMatching(/table "uploads" has no column "phase"/),
      expect.stringMatching(/no table "nowhere"/),
    ])
  })

  it('formats for display', () => {
    expect(formatState({ entity: 'a', kind: 'creates', to: 'x' })).toBe('a: → x')
  })
})

describe('entities', () => {
  it('reads a bare table name as its status column', () => {
    const { doc } = parse(FLOW)
    const entity = resolveEntity(doc, 'applicants')
    expect(entity.key).toBe('applicants.status')
    expect(entity.domain).toContain('dead_letter')
    expect(entity.participantId).toBe('RDS')
    expect(resolveEntity(doc, 'applicants.status').key).toBe('applicants.status')
  })

  it('keeps a free entity as written', () => {
    const { doc } = parse(FLOW)
    expect(resolveEntity(doc, 'workbook')).toEqual({ key: 'workbook' })
  })
})

describe('lifecycles', () => {
  const lifecycles = () => deriveLifecycles(parse(FLOW).doc)
  const of = (key: string) => lifecycles().find((l) => l.entity.key === key)!

  it('draws an edge only where a line says one exists', () => {
    const edges = of('applicants.status').edges.map((e) => [e.from, e.to])
    expect(edges).toEqual([
      [null, 'processing'],
      ['processing', 'ready_for_analysis'],
      ['ready_for_analysis', 'analysing'],
    ])
  })

  it('does not infer a transition across a separate journey', () => {
    // The export opt "holds" complete after the claim set analysing. Reading
    // document order as time would invent analysing → complete.
    const applicants = of('applicants.status')
    expect(applicants.edges.some((e) => e.to === 'complete')).toBe(false)
    expect(applicants.unmet).toEqual(['complete'])
  })

  it('labels an edge by the contract it follows, not the reply before it', () => {
    const edge = of('applicants.status').edges.find((e) => e.to === 'ready_for_analysis')!
    expect(edge.lines[0].trigger?.label).toBe('Flagged')
    expect(edge.label).toBe('MarkReady')
  })

  it('marks failure states and the declared values nothing reaches', () => {
    const uploads = of('uploads.status')
    const pii = uploads.states.find((s) => s.name === 'rejected_pii')!
    expect(pii).toMatchObject({ entered: true, initial: true, final: true, failure: true })
    expect(uploads.edges[0].isUnhappy).toBe(true)
    expect(uploads.unreached).toEqual(['processing', 'ready_for_analysis', 'rejected_malware'])
    // `holds` is a dependency, not an arrival.
    expect(uploads.unmet).toEqual(['ready_for_analysis'])
  })

  it('records which lines depend on a state', () => {
    const ready = of('applicants.status').states.find((s) => s.name === 'ready_for_analysis')!
    expect(ready.requiredBy.map((l) => l.cause?.contractRef)).toEqual(['Claim'])
    expect(ready.final).toBe(false)
  })

  it('credits a reply to the request it answers, not the nearest contract', () => {
    const src = `sequenceDiagram
  UI->>Pre: (1) Upload @Upload
  Pre->>Pre: (2) Scan @Scan
  Pre-->>UI: Open the stream
  State workbook: -> streaming
  Pre->>RDS: Insert the row
  RDS-->>Pre: Inserted
  State workbook: streaming -> stored

contract Upload {
  transport: http
}

contract Scan {
  transport: generic-async
}`
    const [lifecycle] = deriveLifecycles(parse(src).doc)
    expect(lifecycle.edges.map((e) => e.label)).toEqual([
      'Upload',
      // The request it answers has no contract, so the nearest one stands in.
      'Scan',
    ])
  })

  it('finds the trigger of a line on a branch playback is not walking', () => {
    const uploads = of('uploads.status')
    const edge = uploads.edges.find((e) => e.to === 'rejected_pii')!
    expect(edge.label).toBe('Reject')
  })
})

describe('timeline', () => {
  it('follows the walk playback is on', () => {
    const { doc } = parse(FLOW)
    const happy = stateTimeline(doc)
    expect(happy.entities.map((e) => e.key)).toEqual(['applicants.status', 'uploads.status'])
    expect(happy.rows.map((r) => r.after['applicants.status'])).toEqual([
      'processing',
      'ready_for_analysis',
      'analysing',
      'complete',
    ])

    const alt = doc.blocks.find((b) => b.type === 'alt')!
    const unhappy = stateTimeline(doc, { [alt.id]: 1 })
    expect(unhappy.rows.map((r) => r.after['uploads.status'])).toEqual([
      'rejected_pii',
      'rejected_pii',
      'rejected_pii',
    ])
  })

  it('groups lines that follow the same step into one row', () => {
    const { rows } = stateTimeline(parse(FLOW).doc)
    expect(rows[1].steps.map((s) => s.key)).toEqual(['applicants.status', 'uploads.status'])
    expect(rows[1].cause?.contractRef).toBe('MarkReady')
  })

  it('reports a precondition the walk does not meet, without overriding the line', () => {
    const { doc } = parse(FLOW)
    const steps = walkStates(doc)
    // The guard on uploads is the first anyone hears of it on this walk.
    expect(steps.find((s) => s.key === 'uploads.status')!.drift).toBe('')
    // The export journey expects complete; this walk last left it analysing.
    const exported = steps.at(-1)!
    expect(exported.drift).toBe('analysing')
    expect(exported.after).toBe('complete')

    const alt = doc.blocks.find((b) => b.type === 'alt')!
    // After a rejection nothing was stored, so the claim has nothing to move.
    const claim = walkStates(doc, { [alt.id]: 1 }).find((s) => s.state.kind === 'moves')!
    expect(claim.drift).toBe('')
    expect(stateTimeline(doc, { [alt.id]: 1 }).drift).toBe(2)
  })

  it('places each row at the playback step it follows', () => {
    const timeline = stateTimeline(parse(FLOW).doc)
    expect(timeline.rows.map((r) => r.stepIndex)).toEqual([1, 3, 4, 5])
    expect(rowAtStep(timeline, -1)).toBe(-1)
    expect(rowAtStep(timeline, 0)).toBe(-1)
    expect(rowAtStep(timeline, 3)).toBe(1)
    expect(rowAtStep(timeline, 99)).toBe(3)
  })
})

describe('reaching a line', () => {
  it('picks the branch the line sits in at every enclosing alt', () => {
    const { doc } = parse(FLOW)
    const alt = doc.blocks.find((b) => b.type === 'alt')!
    const rejected = doc.notes.find((n) => n.state?.to === 'rejected_pii')!
    expect(choiceReaching(doc, rejected)).toEqual({ [alt.id]: 1 })
    const claimed = doc.notes.find((n) => n.state?.to === 'analysing')!
    expect(choiceReaching(doc, claimed)).toEqual({})
  })
})

describe('editing around state lines', () => {
  it('keeps a state line when the lane it is drawn on is deleted', () => {
    const draft = cloneDoc(parse(FLOW).doc)
    removeParticipant(draft, 'RDS')
    expect(draft.notes.filter((n) => n.state)).toHaveLength(6)
  })

  it('clones the state rather than sharing it', () => {
    const doc = parse(FLOW).doc
    const draft = cloneDoc(doc)
    draft.notes.find((n) => n.state)!.state!.to = 'changed'
    expect(doc.notes.find((n) => n.state)!.state!.to).toBe('processing')
  })
})

describe('review fixes', () => {
  it('follows a rename of the table owner, so the lines keep their lane', () => {
    const draft = cloneDoc(parse(FLOW).doc)
    renameParticipant(draft, 'RDS', 'DB')
    const reparsed = parse(serialize(draft))
    expect(reparsed.warnings).toEqual([])
    expect(reparsed.doc.notes.find((n) => n.state)!.over).toEqual(['DB'])
  })

  it('names a chosen branch that has nothing in it', () => {
    const { doc } = parse(`sequenceDiagram
  A->>B: go
  alt fine
    B-->>A: ok
  else silent (unhappy)
  end`)
    const alt = doc.blocks[0]
    expect(walkedDetours(doc, { [alt.id]: 1 })).toEqual([{ label: 'silent', isUnhappy: true }])
    expect(walkedDetours(doc, {})).toEqual([])
  })

  it('gives a branch that opens with a state line a row of its own', () => {
    const { doc } = parse(`sequenceDiagram
  A->>B: go
  State thing: -> a
  opt later
    State thing: a -> b
  end`)
    const { rows } = stateTimeline(doc)
    expect(rows).toHaveLength(2)
    expect(rows[1].blockPath.map((p) => p.block.label)).toEqual(['later'])
  })
})
