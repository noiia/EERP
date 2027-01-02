'use client'
import GlobalStyles from '@mui/material/GlobalStyles'
import type { Theme } from '@mui/material/styles'
import { motion, useUiStore } from '@eerp/core-front'

// The ERP's pretty/performance switch (Settings → Global settings). Mounted only by
// the ERP layout, so these global rules exist only while an /app page is open — the
// public site, the editor canvas's SiteTheme and /print never see them. Global
// (not a wrapper's sx) on purpose: menus, dialogs and popovers portal to <body>,
// outside any ERP wrapper element. Every selector is therefore scoped to the ERP
// page (.erp-page) or to an overlay portal root, so portal styling cannot leak
// into SiteTheme or report CSS that shares the document.

// ERP roots whose surfaces these rules own: the page, the top bar and the
// overlay portal roots (menus, dialogs, popovers portal to <body>). Wrapped in
// :is(...) so descendant combinators bind to every root, never just the last.
const ERP_SCOPE =
  ':is(.erp-page, .MuiAppBar-root, .MuiDialog-root, .MuiDrawer-root, .MuiPopover-root, .MuiMenu-root, .MuiModal-root, .MuiSnackbar-root)'

// Pretty (DESIGN.md Motion): 120 ms foreground/fill state transitions plus
// GPU-composited tactile press, subtle tile/icon hover growth, smooth accordion
// chevron rotation, and a single-shot bell nudge. Transform and keyframe rules
// live under prefers-reduced-motion: no-preference; no entrance keyframes,
// stagger, infinite pulse, hover displacement or shadows.
const pretty = {
  '@keyframes erp-bell-nudge': {
    '0%': { transform: 'rotate(0deg)' },
    '25%': { transform: 'rotate(10deg)' },
    '55%': { transform: 'rotate(-8deg)' },
    '80%': { transform: 'rotate(4deg)' },
    '100%': { transform: 'rotate(0deg)' },
  },
  [`${ERP_SCOPE} :is(.MuiButton-root, .MuiTableRow-root, .MuiListItemButton-root, .MuiMenuItem-root, .MuiChip-root, .MuiTab-root)`]: {
    transition: `background-color ${motion.duration.state}ms ${motion.easing}, color ${motion.duration.state}ms ${motion.easing}, border-color ${motion.duration.state}ms ${motion.easing}`,
  },
  '@media (prefers-reduced-motion: no-preference)': {
    [`${ERP_SCOPE} :is(.MuiButton-root, .MuiIconButton-root, .MuiChip-root, .erp-launcher-tile, .erp-hub-tile)`]: {
      transition: `background-color ${motion.duration.state}ms ${motion.easing}, color ${motion.duration.state}ms ${motion.easing}, border-color ${motion.duration.state}ms ${motion.easing}, transform ${motion.duration.press}ms ${motion.easingSnappy}`,
    },
    [`${ERP_SCOPE} :is(.MuiButton-root, .MuiIconButton-root, .MuiChip-root, .erp-launcher-tile, .erp-hub-tile):active:not(:disabled):not(.Mui-disabled)`]: {
      transform: 'scale(0.97)',
    },
    [`${ERP_SCOPE} :is(.erp-launcher-tile, .erp-hub-tile) .erp-tile-icon`]: {
      transition: `transform ${motion.duration.enter}ms ${motion.easingSnappy}`,
    },
    [`${ERP_SCOPE} .erp-launcher-tile:hover .erp-tile-icon, ${ERP_SCOPE} .erp-hub-tile:hover .erp-tile-icon`]: {
      transform: 'scale(1.08)',
    },
    [`${ERP_SCOPE} .MuiIconButton-root svg`]: {
      transition: `transform ${motion.duration.enter}ms ${motion.easingSnappy}`,
    },
    [`${ERP_SCOPE} .MuiIconButton-root:hover:not(:disabled):not(.Mui-disabled) svg`]: {
      transform: 'scale(1.06)',
    },
    [`${ERP_SCOPE} .MuiAccordionSummary-expandIconWrapper`]: {
      transition: `transform 200ms ${motion.easingSnappy}`,
    },
    [`${ERP_SCOPE} .erp-bell-has-new`]: {
      animationName: 'erp-bell-nudge',
      animationDuration: '360ms',
      animationTimingFunction: motion.easingSnappy,
      animationIterationCount: '1',
      transformOrigin: 'top center',
    },
  },
}

const performance = (theme: Theme) => ({
  // Same collapse as the theme's prefers-reduced-motion rule (0.01ms, not none, so
  // anything waiting on transitionend/animationend still gets it), scoped to ERP
  // surfaces and overlay portals rather than the whole document.
  [`${ERP_SCOPE} *, ${ERP_SCOPE} *::before, ${ERP_SCOPE} *::after`]: {
    animationDuration: '0.01ms !important',
    animationIterationCount: '1 !important',
    transitionDuration: '0.01ms !important',
    transitionDelay: '0ms !important',
    scrollBehavior: 'auto !important',
  },
  // Focused buttons keep their focus-ring shadow (WCAG 2.4.7).
  [`${ERP_SCOPE} .MuiPaper-root, .MuiAppBar-root, ${ERP_SCOPE} .MuiButton-root:not(.Mui-focusVisible), ${ERP_SCOPE} .MuiFab-root:not(.Mui-focusVisible)`]: {
    boxShadow: 'none !important',
  },
  // Without shadows, floating surfaces need an edge to stand off the page.
  [`${ERP_SCOPE} :is(.MuiPopover-paper, .MuiMenu-paper, .MuiDialog-paper, .MuiDrawer-paper, .MuiSnackbarContent-root)`]: {
    border: `1px solid ${theme.palette.divider}`,
  },
  [`${ERP_SCOPE} .MuiTouchRipple-root`]: { display: 'none' },
})

export function ErpUiStyle() {
  const uiStyle = useUiStore((s) => s.uiStyle)
  return <GlobalStyles styles={uiStyle === 'performance' ? performance : pretty} />
}
