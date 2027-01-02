'use client'
import type { ReactNode } from 'react'
import Box from '@mui/material/Box'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import { faChevronDown, faChevronUp } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from './icons'
import { useT } from '../i18n/translate'
import { useAutoHideHeader } from './office-header'

/** The top bar of a full-screen document viewer (Euro-Office, a report PDF;
 *  #115): hidden over the document unless pinned (opening, an error shown —
 *  then it sits in the layout), pointed at through the top edge, holding
 *  keyboard focus, or revealed from the named pull tab, which stays
 *  keyboard-focusable on every pointer type. Its parent must be a
 *  `position: relative` flex column. */
export function AutoHideBar({ pinned = false, children }: { pinned?: boolean; children: ReactNode }) {
  const t = useT()
  const bar = useAutoHideHeader(pinned)
  return (
    <>
      {!pinned && (
        <>
          {/* The document is an iframe: pointer events over it never reach us, so the
            top edge is our own strip. */}
          <Box
            data-testid="office-reveal-strip"
            aria-hidden
            onMouseEnter={bar.reveal}
            onMouseLeave={bar.scheduleHide}
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 8,
              zIndex: 1,
              // Touch screens use the pull tab: a tap here would only pin the bar open.
              '@media (hover: none)': { display: 'none' },
            }}
          />
          <IconButton
            size="medium"
            aria-label={t(bar.shown ? 'Hide the document bar' : 'Show the document bar')}
            aria-expanded={bar.shown}
            onClick={bar.toggle}
            onTouchMove={(e) => {
              const touch = e.touches[0]
              if (touch && touch.clientY > 40 && !bar.shown) bar.toggle()
            }}
            sx={{
              position: 'absolute',
              top: bar.shown ? 64 : 0,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 3,
              minWidth: 44,
              minHeight: 44,
              px: 2,
              borderRadius: '0 0 12px 12px',
              bgcolor: 'background.paper',
              boxShadow: 2,
              transition: 'top 200ms ease',
              // A drag at the very top is pull-to-refresh, which would reload the page.
              touchAction: 'none',
              // Always rendered when unpinned: on hover-capable screens it is
              // the named, keyboard-focusable way to reveal the bar (the edge
              // strip is pointer-only and the hidden bar's controls are
              // off-screen until focus lands on them).
              '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
            }}
          >
            <FontAwesomeIcon icon={bar.shown ? faChevronUp : faChevronDown} size="xs" />
          </IconButton>
        </>
      )}
      <Stack
        direction="row"
        role="region"
        aria-label={t('Document bar')}
        data-shown={String(bar.shown)}
        data-pinned={String(pinned)}
        onMouseEnter={bar.reveal}
        onMouseLeave={bar.scheduleHide}
        {...bar.focusProps}
        sx={{
          height: 64,
          flexShrink: 0,
          px: 2,
          gap: 1.5,
          alignItems: 'center',
          borderBottom: 1,
          borderColor: 'divider',
          bgcolor: 'background.paper',
          ...(pinned
            ? {}
            : {
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                zIndex: 2,
                boxShadow: bar.shown ? 4 : 0,
                transform: bar.shown ? 'none' : 'translateY(-100%)',
                transition: 'transform 200ms ease, box-shadow 200ms ease',
                '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
              }),
        }}
      >
        {children}
      </Stack>
    </>
  )
}
