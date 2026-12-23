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
// overlay portal roots (menus, dialogs, popovers portal to <body>).
const ERP_SCOPE =
  '.erp-page, .MuiAppBar-root, .MuiDialog-root, .MuiDrawer-root, .MuiPopover-root, .MuiMenu-root, .MuiModal-root, .MuiSnackbar-root'
const OVERLAY_ROOTS =
  '.MuiDialog-root, .MuiDrawer-root, .MuiPopover-root, .MuiMenu-root, .MuiModal-root, .MuiSnackbar-root'

// Pretty (DESIGN.md Motion): only foreground/fill state changes, 120 ms
// ease-out. No entrance keyframes, stagger, pulse, hover displacement,
// zoom or shadows; focus, typing, selection and validation respond at once.
const pretty = {
  [`${ERP_SCOPE} .MuiButton-root, ${ERP_SCOPE} .MuiTableRow-root, ${ERP_SCOPE} .MuiListItemButton-root, ${ERP_SCOPE} .MuiMenuItem-root, ${ERP_SCOPE} .MuiChip-root, ${ERP_SCOPE} .MuiTab-root`]: {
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
  [`.erp-page .MuiPaper-root, .erp-page .MuiAppBar-root, .erp-page .MuiButton-root:not(.Mui-focusVisible), .erp-page .MuiFab-root:not(.Mui-focusVisible), ${OVERLAY_ROOTS} .MuiPaper-root, ${OVERLAY_ROOTS} .MuiButton-root:not(.Mui-focusVisible), ${OVERLAY_ROOTS} .MuiFab-root:not(.Mui-focusVisible)`]: {
    boxShadow: 'none !important',
  },
  // Without shadows, floating surfaces need an edge to stand off the page.
  [`.erp-page .MuiPopover-paper, .erp-page .MuiMenu-paper, .erp-page .MuiDialog-paper, .erp-page .MuiDrawer-paper, .erp-page .MuiSnackbarContent-root, ${OVERLAY_ROOTS} .MuiPopover-paper, ${OVERLAY_ROOTS} .MuiMenu-paper, ${OVERLAY_ROOTS} .MuiDialog-paper, ${OVERLAY_ROOTS} .MuiDrawer-paper, ${OVERLAY_ROOTS} .MuiSnackbarContent-root`]: {
    border: `1px solid ${theme.palette.divider}`,
  },
  [`${ERP_SCOPE} .MuiTouchRipple-root`]: { display: 'none' },
})

export function ErpUiStyle() {
  const uiStyle = useUiStore((s) => s.uiStyle)
  return <GlobalStyles styles={uiStyle === 'performance' ? performance : pretty} />
}
