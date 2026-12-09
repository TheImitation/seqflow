import { describe, expect, it } from 'vitest'
import { parse } from '../dsl/parser'
import { SEQ, layoutSequence, wrapNoteText } from './sequenceLayout'

describe('wrapNoteText', () => {
  it('keeps a short note on one line', () => {
    expect(wrapNoteText('idle tick', 40)).toEqual(['idle tick'])
  })

  it('breaks between words, never past the width', () => {
    const lines = wrapNoteText('the quick brown fox jumps over the lazy dog', 12)
    expect(lines).toEqual(['the quick', 'brown fox', 'jumps over', 'the lazy dog'])
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(12)
  })

  it('splits a word longer than a whole line rather than overflowing', () => {
    expect(wrapNoteText('see data.result[].is_infected now', 10)).toEqual([
      'see',
      'data.resul',
      't[].is_inf',
      'ected now',
    ])
  })

  it('never returns no lines, so an empty note still draws', () => {
    expect(wrapNoteText('', 20)).toEqual([''])
  })
})

describe('layoutSequence notes', () => {
  const long = 'a long note '.repeat(40).trim()
  const doc = (note: string) =>
    parse(
      `sequenceDiagram\n  participant A\n  participant B\n  A->>B: one\n  Note over A,B: ${note}\n  A->>B: two\n`,
    ).doc

  it('caps a long note at the wrap width and makes it taller instead', () => {
    const layout = layoutSequence(doc(long))
    const [note] = layout.notes
    expect(note.w).toBeLessThanOrEqual(SEQ.noteMaxW)
    expect(note.w).toBeLessThanOrEqual(layout.width - 16)
    expect(note.lines.length).toBeGreaterThan(1)
    expect(note.lines.join(' ')).toBe(long)
    expect(note.h).toBe(SEQ.noteH - 12 + (note.lines.length - 1) * SEQ.noteLineH)
  })

  it('pushes the following step down by the extra lines', () => {
    const short = layoutSequence(doc('short'))
    const tall = layoutSequence(doc(long))
    const gap = (l: typeof short) => l.arrows[1].y - l.arrows[0].y
    expect(gap(tall) - gap(short)).toBeCloseTo((tall.notes[0].lines.length - 1) * SEQ.noteLineH)
  })

  it('leaves a one-line note exactly as tall as before', () => {
    expect(layoutSequence(doc('short')).notes[0].h).toBe(SEQ.noteH - 12)
  })
})

describe('layoutSequence with notes switched off', () => {
  const doc = parse(
    `sequenceDiagram\n  participant A\n  participant B\n  A->>B: one\n  Note over A,B: a note\n  A->>B: two\n`,
  ).doc

  it('draws no note boxes', () => {
    expect(layoutSequence(doc, { showNotes: false }).notes).toEqual([])
  })

  it('closes up the space the note would have taken', () => {
    const shown = layoutSequence(doc)
    const hidden = layoutSequence(doc, { showNotes: false })
    const gap = (l: typeof shown) => l.arrows[1].y - l.arrows[0].y
    expect(gap(hidden)).toBeLessThan(gap(shown))
    expect(gap(shown) - gap(hidden)).toBe(SEQ.noteH)
  })
})
