'use client'
import type { ReactNode } from 'react'
import Box from '@mui/material/Box'
import Checkbox from '@mui/material/Checkbox'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useT } from '@eerp/core-front'

// The subset the composer's formatting panel writes: never raw HTML, so a message can't inject markup.
// A bare http(s) URL is a link too, its trailing punctuation left out.
const INLINE = /`([^`\n]+)`|\*\*(.+?)\*\*|~~(.+?)~~|\*([^*\s](?:[^*\n]*?[^*\s])?)\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]])/i
const SAFE_URL = /^(https?:\/\/|mailto:)/i

const codeSx = { fontFamily: 'monospace', bgcolor: 'action.hover', borderRadius: 0.5, px: 0.5, overflowWrap: 'anywhere' as const }

/** A URL typed in a message: Ctrl/Cmd+click opens it, so a plain click can still select its text. */
function BareLink({ url }: { url: string }) {
  const t = useT()
  return (
    <Link href={url} target="_blank" rel="noopener noreferrer" title={t('Ctrl+click to open')} sx={{ overflowWrap: 'anywhere' }}
      onClick={(e) => { if (!e.ctrlKey && !e.metaKey) e.preventDefault() }}>
      {url}
    </Link>
  )
}

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let rest = text
  for (let k = 0; rest; k++) {
    const m = INLINE.exec(rest)
    if (!m) {
      out.push(rest)
      break
    }
    if (m.index > 0) out.push(rest.slice(0, m.index))
    const [all, code, bold, strike, italic, label, url, bare] = m
    if (code !== undefined) out.push(<Box component="code" key={k} sx={codeSx}>{code}</Box>)
    else if (bold !== undefined) out.push(<strong key={k}>{renderInline(bold)}</strong>)
    else if (strike !== undefined) out.push(<s key={k}>{renderInline(strike)}</s>)
    else if (italic !== undefined) out.push(<em key={k}>{renderInline(italic)}</em>)
    else if (bare !== undefined) out.push(<BareLink key={k} url={bare} />)
    else if (SAFE_URL.test(url)) out.push(<Link key={k} href={url} target="_blank" rel="noopener noreferrer">{label}</Link>)
    else out.push(all)
    rest = rest.slice(m.index + all.length)
  }
  return out
}

const LINE_KINDS: [RegExp, string][] = [
  [/^(#{1,3}) (.*)$/, 'heading'],
  [/^> ?(.*)$/, 'quote'],
  // A checkbox: Go's teams/checks.go matches the same lines, in the same order, to tick one.
  [/^[-*] \[([ xX])\] (.*)$/, 'task'],
  [/^[-*] (.*)$/, 'ul'],
  [/^\d+[.)] (.*)$/, 'ol'],
]

function kindOf(line: string): [string, RegExpExecArray | null] {
  for (const [re, kind] of LINE_KINDS) {
    const m = re.exec(line)
    if (m) return [kind, m]
  }
  return ['text', null]
}

/** A chat message body rendered from its Markdown subset (titles, bold, italic, strikethrough, code, quotes, lists,
 * checkboxes, links). `onToggle` (the box's 0-based index among the message's checkboxes) makes the boxes clickable. */
export function Markdown({ text, onToggle }: { text: string; onToggle?: (index: number, checked: boolean) => void }) {
  const t = useT()
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  let boxes = 0
  for (let i = 0; i < lines.length; ) {
    const k = blocks.length
    if (lines[i].startsWith('```')) {
      const end = lines.indexOf('```', i + 1)
      const stop = end === -1 ? lines.length : end
      blocks.push(
        <Box component="pre" key={k} sx={{ ...codeSx, p: 1, my: 0.5, maxWidth: '100%', overflowX: 'auto', whiteSpace: 'pre' }}>
          {lines.slice(i + 1, stop).join('\n')}
        </Box>,
      )
      i = stop + 1
      continue
    }
    const [kind, m] = kindOf(lines[i])
    if (kind === 'heading') {
      blocks.push(
        <Typography key={k} variant={(['h6', 'subtitle1', 'subtitle2'] as const)[m![1].length - 1]} component="p" sx={{ fontWeight: 700 }}>
          {renderInline(m![2])}
        </Typography>,
      )
      i++
      continue
    }
    // Consecutive lines of the same kind form one block.
    const group: string[] = []
    while (i < lines.length && !lines[i].startsWith('```') && kindOf(lines[i])[0] === kind) {
      const mm = kindOf(lines[i])[1]
      group.push(kind === 'task' ? lines[i] : mm ? mm[1] : lines[i])
      i++
    }
    if (kind === 'task') {
      blocks.push(
        <Box key={k} component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {group.map((g) => {
            const [, mark, label] = kindOf(g)[1]!
            const index = boxes++
            const checked = mark !== ' '
            return (
              <Box component="li" key={index} sx={{ display: 'flex', alignItems: 'flex-start' }}>
                <Checkbox
                  size="small"
                  checked={checked}
                  disabled={!onToggle}
                  onChange={() => onToggle?.(index, !checked)}
                  slotProps={{ input: { 'aria-label': `${checked ? t('Uncheck') : t('Check')} ${label}` } }}
                  sx={{ p: 0.25, mr: 0.5 }}
                />
                <Box component="span" sx={{ pt: 0.25, ...(checked && { textDecoration: 'line-through', color: 'text.secondary' }) }}>{renderInline(label)}</Box>
              </Box>
            )
          })}
        </Box>,
      )
    } else if (kind === 'quote') {
      blocks.push(
        <Box key={k} component="blockquote" sx={{ m: 0, my: 0.5, pl: 1.5, borderLeft: 3, borderColor: 'divider', color: 'text.secondary', whiteSpace: 'pre-wrap' }}>
          {renderInline(group.join('\n'))}
        </Box>,
      )
    } else if (kind === 'ul' || kind === 'ol') {
      blocks.push(
        <Box key={k} component={kind} sx={{ m: 0, pl: 3 }}>
          {group.map((g, j) => <li key={j}>{renderInline(g)}</li>)}
        </Box>,
      )
    } else {
      blocks.push(<span key={k}>{renderInline(group.join('\n'))}</span>)
    }
  }
  // Reading text: DESIGN.md touch scale, 16/24, in both modes.
  return (
    <Typography variant="body1" component="div" sx={{ fontSize: '1rem', lineHeight: '1.5rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>
      {blocks}
    </Typography>
  )
}
