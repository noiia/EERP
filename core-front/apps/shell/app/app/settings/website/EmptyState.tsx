import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'

/** The website settings' empty state, following renderers.tsx's
 *  GridNoRowsOverlay pattern (DESIGN.md `empty`): centered, 32 px vertical
 *  padding, an h3 title and, when a filter or query is the cause, a helper
 *  saying how to get more. Headers stay visible around it; callers render
 *  it inside a full-width table row or above a list. */
export default function EmptyState({ title, helper }: { title: string; helper?: string }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, px: 4, py: 4, textAlign: 'center' }}>
      <Typography variant="h3" component="p">{title}</Typography>
      {helper ? <Typography variant="body2" color="text.secondary">{helper}</Typography> : null}
    </Box>
  )
}
