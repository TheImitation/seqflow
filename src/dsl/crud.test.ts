import { describe, expect, it } from 'vitest'
import { inferArchitecture } from './architecture'
import { dataProse, deriveAccess, opLetters, parseDataBody } from './crud'
import { cloneDoc, removeParticipant } from './edit'
import { parse } from './parser'
import { serialize } from './serializer'
import { toMermaid } from '../export/toMermaid'
import { toPlantUML } from '../export/toPlantUML'
import { ALL_SECTIONS, buildReport, type ReportBlock } from '../export/reportContent'

const DSL = `sequenceDiagram
  participant UI : client
  participant Svc : service
  participant RDS : aws:rds
  UI->>Svc: (1) Create a campaign @CreateCampaign
  Svc->>RDS: Insert the campaign
  RDS-->>Svc: Campaign stored
  Data campaigns: create
  Data configs: read
  Svc-->>UI: The campaignId
  alt 200 found
    UI->>Svc: (2) Open a campaign @OpenCampaign
    Svc->>RDS: Read the campaign
    RDS-->>Svc: Campaign row
    Data campaigns: read
  else 404 missing (unhappy)
    Svc->>RDS: (3) Record the miss @RecordMiss
    Data audit: create
  end

model CampaignCreate {
  title: string required
  reference: string required
}

model Campaign {
  campaignId: string required
}

contract CreateCampaign {
  transport: http
  method: POST
  path: /campaigns
  model: CampaignCreate
  responses:
    201 Created -> Campaign
    409 ReferenceInUse (unhappy)
}

contract OpenCampaign {
  transport: http
  method: GET
  path: /campaigns/{id}
  responses:
    200 OK -> Campaign
}

contract RecordMiss {
  transport: generic-async
  responses:
    200 Recorded
}

table campaigns @RDS {
  campaign_id: int required
  primaryKey: campaign_id
}

table configs @RDS {
  config_id: int required
  primaryKey: config_id
}

table audit @RDS {
  audit_id: int required
  primaryKey: audit_id
}

table archive @RDS {
  archive_id: int required
  primaryKey: archive_id
}
`

describe('Data lines', () => {
  it('parses with no warnings and round-trips', () => {
    const { doc, errors, warnings } = parse(DSL)
    expect({ errors, warnings }).toEqual({ errors: [], warnings: [] })
    const once = serialize(doc)
    expect(once).toContain('  Data campaigns: create\n')
    expect(serialize(parse(once).doc)).toBe(once)
  })

  it('reads any order, aliases and separators, and writes them back canonically', () => {
    expect(parseDataBody('t', 'delete, read  create')).toEqual({
      table: 't',
      ops: ['create', 'read', 'delete'],
    })
    expect(parseDataBody('t', 'upsert')?.ops).toEqual(['create', 'update'])
    expect(parseDataBody('t', 'insert select')?.ops).toEqual(['create', 'read'])
    const doc = parse('sequenceDiagram\n  participant A\n  A->>A: x\n  Data t: update, C\n').doc
    expect(serialize(doc)).toContain('Data t: create, update')
  })

  it('refuses a word that is not an operation, rather than keeping half the line', () => {
    expect(parseDataBody('t', 'create, frobnicate')).toBeUndefined()
    expect(parseDataBody('t', '')).toBeUndefined()
    const { errors } = parse('sequenceDiagram\n  participant A\n  Data t: frobnicate\n')
    expect(errors.map((e) => e.message).join()).toMatch(/Could not parse data access/)
  })

  it('warns about a table the document does not declare', () => {
    const { warnings } = parse(
      'sequenceDiagram\n  participant RDS : aws:rds\n  RDS->>RDS: x\n  Data ghosts: read\n',
    )
    expect(warnings.map((w) => w.message)).toEqual([
      'Data line names "ghosts", but there is no table "ghosts".',
    ])
  })

  it("draws on the lane of the table's owner", () => {
    const doc = parse(DSL).doc
    expect(doc.notes.filter((n) => n.data).every((n) => n.over.join() === 'RDS')).toBe(true)
  })

  it('survives a clone and is not deleted with its lane', () => {
    const doc = cloneDoc(parse(DSL).doc)
    removeParticipant(doc, 'RDS')
    expect(doc.notes.filter((n) => n.data)).toHaveLength(4)
  })

  it('travels to Mermaid and PlantUML as a note in plain words', () => {
    const doc = parse(DSL).doc
    expect(toMermaid(doc)).toContain('Note over RDS: campaigns created')
    expect(toPlantUML(doc)).toContain('rnote over RDS : campaigns created')
    expect(dataProse({ table: 't', ops: ['create', 'read', 'update'] })).toBe(
      't created, read and updated',
    )
  })
})

describe('deriveAccess', () => {
  const matrix = deriveAccess(parse(DSL).doc)

  it('credits a line under a reply to the request that reply answers', () => {
    // Both lines of step 1 sit under `RDS-->>Svc`, which carries no contract.
    const create = matrix.operations.find((o) => o.message?.contractRef === 'CreateCampaign')!
    expect([...create.tables]).toEqual([
      ['campaigns', ['create']],
      ['configs', ['read']],
    ])
  })

  it('lists operations in sequence order and marks a failure-only one', () => {
    expect(matrix.operations.map((o) => o.message?.contractRef)).toEqual([
      'CreateCampaign',
      'OpenCampaign',
      'RecordMiss',
    ])
    expect(matrix.operations.map((o) => o.isUnhappy)).toEqual([false, false, true])
  })

  it('carries what each operation publishes, field by field', () => {
    const create = matrix.operations[0].published!
    expect(create.request).toEqual({ model: 'CampaignCreate', fields: ['title', 'reference'] })
    expect(create.responses.map((r) => [r.code, r.payload?.model, r.isHappyPath])).toEqual([
      ['201', 'Campaign', true],
      ['409', undefined, false],
    ])
  })

  it('reads the matrix by table, and names the gaps', () => {
    const by = Object.fromEntries(matrix.tables.map((t) => [t.table, t]))
    expect(by.campaigns.by.read.map((o) => o.message?.contractRef)).toEqual(['OpenCampaign'])
    expect(by.configs.gaps).toEqual(['never-created'])
    expect(by.audit.gaps).toEqual(['never-read'])
    expect(by.archive.gaps).toEqual(['untouched'])
    expect(by.campaigns.gaps).toEqual([])
  })

  it('merges two lines about one table under one step', () => {
    const doc = parse(
      'sequenceDiagram\n  participant A\n  A->>A: x @C\n  Data t: read\n  Data t: update\n\ncontract C {\n  transport: http\n  method: GET\n  responses:\n    200 OK\n}\n\ntable t {\n  id: int\n}\n',
    ).doc
    expect(opLetters(deriveAccess(doc).operations[0].tables.get('t')!)).toBe('RU')
  })
})

describe('the Data access report section', () => {
  const doc = parse(DSL).doc
  const blocks = buildReport({
    doc,
    arch: inferArchitecture(doc),
    projectName: 'T',
    generatedAt: new Date('2026-10-15T09:00:00Z'),
    sections: ALL_SECTIONS,
  }).blocks
  const tables = blocks.filter((b): b is Extract<ReportBlock, { kind: 'table' }> => b.kind === 'table')

  it('lists every operation with what it publishes and the tables it impacts', () => {
    const t = tables.find((x) => x.caption?.startsWith('What each operation publishes'))!
    expect(t.head).toEqual(['Step', 'Operation', 'Publishes', 'Tables impacted'])
    expect(t.rows[0]).toEqual([
      '1',
      'CreateCampaign',
      'Sends CampaignCreate {title, reference}; returns 201 Campaign {campaignId}; 1 failure response',
      'campaigns (create); configs (read)',
    ])
    expect(t.rows[2][1]).toBe('RecordMiss (failure path)')
  })

  it('reads the same lines by table', () => {
    const t = tables.find((x) => x.caption?.startsWith('Which operations'))!
    expect(t.rows.find((r) => r[0] === 'campaigns')).toEqual([
      'campaigns',
      'CreateCampaign',
      'OpenCampaign',
      '—',
      '—',
    ])
  })

  it('says so when no step records its data access', () => {
    const bare = parse('sequenceDiagram\n  participant A\n  A->>A: x\n').doc
    const section = buildReport({
      doc: bare,
      arch: inferArchitecture(bare),
      projectName: 'T',
      generatedAt: new Date(),
      sections: ['access'],
    }).blocks
    expect(section.map((b) => b.kind)).toEqual(['heading', 'callout'])
  })
})
