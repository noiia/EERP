import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { Banner, T } from '@eerp/core-front'
import { requireAuth } from '@/lib/session'
import { getAuthSettings, getPasswordPolicySettings, listRoles } from '@/lib/auth-settings'
import SettingsPage from '@/components/SettingsPage'
import AuthSettingsForm from './AuthSettingsForm'
import PasswordPolicyForm from './PasswordPolicyForm'

export default async function AuthenticationPage() {
  await requireAuth('/settings/authentication')
  const [loaded, roles, policy] = await Promise.all([
    getAuthSettings(),
    listRoles(),
    getPasswordPolicySettings(),
  ])
  return (
    <SettingsPage variant="column">
      <Stack spacing={3}>
        <Typography variant="h4" component="h1">
          <T text="Authentication" />
        </Typography>
        {loaded.ok ? (
          <AuthSettingsForm initial={loaded.settings} roles={roles} />
        ) : (
          <Banner status="error">
            {loaded.message || <T text="Could not load the authentication settings." />}
          </Banner>
        )}
        {policy.ok ? (
          <PasswordPolicyForm initial={policy.policy} />
        ) : (
          <Banner status="error">
            {policy.message || <T text="Could not load the password policy." />}
          </Banner>
        )}
      </Stack>
    </SettingsPage>
  )
}
