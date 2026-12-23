import type { ReactNode } from 'react'
import Container from '@mui/material/Container'

/** The one width owner for settings pages (DESIGN.md: apply page insets once).
 *  The layout's `.erp-page` already insets every page, so this wrapper adds no
 *  `py`/`px` of its own. `column` caps a pure single-column form at 720 px,
 *  centered; `wide` is full width, for any page containing a table, grid or
 *  multi-section layout. Settings components render bare content and let their
 *  route pick the variant once, instead of each re-declaring a 720 px
 *  `Container`. */
export type SettingsPageVariant = 'column' | 'wide'

export default function SettingsPage({
  variant = 'wide',
  children,
}: {
  variant?: SettingsPageVariant
  children: ReactNode
}) {
  return (
    <Container
      maxWidth={false}
      disableGutters
      data-settings-variant={variant}
      sx={variant === 'column' ? { maxWidth: 720, width: '100%', mx: 'auto' } : undefined}
    >
      {children}
    </Container>
  )
}
