'use client'
import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Typography from '@mui/material/Typography'
import { OfficeFileLink, T } from '@eerp/core-front'
import { listShared, type SharedFile } from './client'
import { formatSize } from './FilesPane'
import { FileIcon } from './FileIcon'

/** Files other people shared with me, across every team. */
export function SharedPane() {
  const [files, setFiles] = useState<SharedFile[] | null>(null)
  useEffect(() => {
    listShared().then(setFiles).catch(() => setFiles([]))
  }, [])
  return (
    <Box data-testid="teams-shared-pane" sx={{ p: 2, height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}><T text="Shared with me" /></Typography>
      {files?.length === 0 && <Typography color="text.secondary"><T text="Nothing has been shared with you yet." /></Typography>}
      {files && files.length > 0 && (
        <Box data-testid="teams-shared-scroll" sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <Table
            size="small"
            sx={{
              '& .MuiTableCell-root': { padding: '0 12px', height: 40 },
              '& .MuiTableHead .MuiTableCell-root': { height: 36 },
            }}
          >
            <TableHead>
              <TableRow>
                <TableCell><T text="Name" /></TableCell>
                <TableCell><T text="Team" /></TableCell>
                <TableCell><T text="Shared by" /></TableCell>
                <TableCell><T text="Size" /></TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {files.map((f) => (
                <TableRow key={f.id}>
                  <TableCell>
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0, overflowWrap: 'anywhere' }}>
                      <FileIcon name={f.name} />
                      <OfficeFileLink name={f.name} url={`/api/teams/files/${f.id}/download`} source={{ kind: 'team-file', id: f.id }} />
                    </Stack>
                  </TableCell>
                  <TableCell>{f.team_name}</TableCell>
                  <TableCell>{f.shared_by_name}</TableCell>
                  <TableCell>{formatSize(f.size)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </Box>
  )
}
