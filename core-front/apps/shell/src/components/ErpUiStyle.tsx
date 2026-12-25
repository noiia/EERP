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

// Pretty (DESIGN.md Motion): only foreground/fill state changes, 120 ms
// ease-out. No entrance keyframes, stagger, pulse, hover displacement,
// zoom or shadows; focus, typing, selection and validation respond at once.
const pretty = {
  [`${ERP_SCOPE} :is(.MuiButton-root, .MuiTableRow-root, .MuiListItemButton-root, .MuiMenuItem-root, .MuiChip-root, .MuiTab-root)`]: {
    transition: `background-color ${motion.duration.state}ms ${motion.easing}, color ${motion.duration.state}ms ${motion.easing}, border-color ${motion.duration.state}ms ${motion.easing}`,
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
