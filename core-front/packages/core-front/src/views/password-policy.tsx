'use client'
import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import { useT } from '../i18n/translate'
import { byPrefixAndName, FontAwesomeIcon } from './icons'
import { createOpsContext } from './ops-context'

/** The workspace password policy (#114), as GET /api/v1/auth/password_policy answers it. */
export interface PasswordPolicy {
  min_length: number
  require_upper: boolean
  require_lower: boolean
  require_digit: boolean
  require_special: boolean
}

/** What the server applies when a workspace saved none. */
export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  min_length: 12,
  require_upper: true,
  require_lower: true,
  require_digit: true,
  require_special: true,
}

const MAX_BYTES = 72 // bcrypt's input limit

/**
 * The failed rule codes, in the server's order (min_length, max_length, upper,
 * lower, digit, special) — kept equal to core/internal/auth's Check by the
 * shared vectors file. Length counts characters, the limit counts bytes.
 */
export function failedPasswordRules(p: PasswordPolicy, pw: string): string[] {
  const failed: string[] = []
  if ([...pw].length < p.min_length) failed.push('min_length')
  if (new TextEncoder().encode(pw).length > MAX_BYTES) failed.push('max_length')
  if (p.require_upper && !/\p{Lu}/u.test(pw)) failed.push('upper')
  if (p.require_lower && !/\p{Ll}/u.test(pw)) failed.push('lower')
  if (p.require_digit && !/\p{Nd}/u.test(pw)) failed.push('digit')
  if (p.require_special && !/[^\p{L}\p{N}]/u.test(pw)) failed.push('special')
  return failed
}

/** The rule codes a policy requires (max_length only once passed). */
function requiredRules(p: PasswordPolicy, pw: string): string[] {
  const rules = ['min_length']
  if (new TextEncoder().encode(pw).length > MAX_BYTES) rules.push('max_length')
  if (p.require_upper) rules.push('upper')
  if (p.require_lower) rules.push('lower')
  if (p.require_digit) rules.push('digit')
  if (p.require_special) rules.push('special')
  return rules
}

/** The label of a rule code — also how a server 422's `fields.password` codes read. */
export function passwordRuleLabel(
  t: (s: string) => string,
  p: PasswordPolicy,
  code: string,
): string {
  switch (code) {
    case 'min_length':
      return t('At least {n} characters').replace('{n}', String(p.min_length))
    case 'max_length':
      return t('At most 72 bytes')
    case 'upper':
      return t('An uppercase letter')
    case 'lower':
      return t('A lowercase letter')
    case 'digit':
      return t('A digit')
    default:
      return t('A special character')
  }
}

/** A live checklist of the policy's rules, each ticked once `password` meets it. */
export function PasswordRules({ policy, password }: { policy: PasswordPolicy; password: string }) {
  const t = useT()
  const failed = new Set(failedPasswordRules(policy, password))
  return (
    <Box
      component="ul"
      aria-label={t('Password rules')}
      sx={{ listStyle: 'none', m: 0, mt: 0.5, p: 0 }}
    >
      {requiredRules(policy, password).map((code) => {
        const met = !failed.has(code)
        return (
          <Box
            component="li"
            key={code}
            data-met={String(met)}
            sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
          >
            <FontAwesomeIcon
              icon={byPrefixAndName.fas[met ? 'check' : 'xmark']}
              size="xs"
              aria-hidden="true"
              color={met ? 'var(--mui-palette-success-main)' : 'var(--mui-palette-text-secondary)'}
            />
            <Typography variant="caption" color={met ? 'success.main' : 'text.secondary'}>
              {passwordRuleLabel(t, policy, code)}
              <Box
                component="span"
                sx={{
                  position: 'absolute',
                  width: 1,
                  height: 1,
                  margin: -1,
                  padding: 0,
                  overflow: 'hidden',
                  clip: 'rect(0, 0, 0, 0)',
                  whiteSpace: 'nowrap',
                  border: 0,
                }}
              >
                {` ${met ? t('Met') : t('Not met')}`}
              </Box>
            </Typography>
          </Box>
        )
      })}
    </Box>
  )
}

/** How the engine's password widget reads the policy. */
export interface PasswordPolicyOps {
  get: () => Promise<PasswordPolicy | null>
}

const passwordPolicyOpsContext = createOpsContext<PasswordPolicyOps>()

/** Host wiring: mount once with a bound Server Action. */
export const PasswordPolicyOpsProvider = passwordPolicyOpsContext.Provider

/** Null when the host mounted no provider. */
export const usePasswordPolicyOps = passwordPolicyOpsContext.useOps

/** Loads the policy once; the default while loading or when the read fails. */
export function usePasswordPolicy(
  get: (() => Promise<PasswordPolicy | null>) | undefined,
): PasswordPolicy {
  const [policy, setPolicy] = useState(DEFAULT_PASSWORD_POLICY)
  useEffect(() => {
    let live = true
    get?.()
      .then((p) => live && p && setPolicy(p))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [get])
  return policy
}

/** A 0..4 strength estimate (0 = empty, 1 weak … 4 strong) from length and
 *  character variety — guidance only; the policy decides what is accepted. */
export function passwordStrength(pw: string): number {
  if (pw === '') return 0
  const n = [...pw].length
  const kinds = [/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[^\p{L}\p{N}]/u].filter((r) => r.test(pw)).length
  const score = Number(n >= 8) + Number(n >= 12) + Number(n >= 16) + Number(kinds >= 3)
  return Math.max(1, kinds < 2 ? Math.min(score, 2) : score)
}

const STRENGTH = [
  null,
  { label: 'Weak', color: 'error' },
  { label: 'Fair', color: 'warning' },
  { label: 'Good', color: 'info' },
  { label: 'Strong', color: 'success' },
] as const

/** A four-segment bar showing passwordStrength, with its level named. */
export function PasswordStrengthBar({ password }: { password: string }) {
  const t = useT()
  const score = passwordStrength(password)
  const level = STRENGTH[score]
  if (!level) return null
  return (
    <Box
      role="meter"
      aria-label={t('Password strength')}
      aria-valuemin={1}
      aria-valuemax={4}
      aria-valuenow={score}
      aria-valuetext={t(level.label)}
      sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
    >
      <Box sx={{ display: 'flex', gap: 0.5, flex: 1 }}>
        {[1, 2, 3, 4].map((i) => (
          <Box
            key={i}
            sx={{
              height: 6,
              flex: 1,
              borderRadius: '3px',
              bgcolor: i <= score ? `${level.color}.main` : 'action.disabledBackground',
              transition: 'background-color 150ms',
            }}
          />
        ))}
      </Box>
      <Typography variant="caption" color={`${level.color}.main`} sx={{ minWidth: 48 }}>
        {t(level.label)}
      </Typography>
    </Box>
  )
}
