/**
 * Backstage Dark design tokens (US-00.09): high-contrast, dark-first, readable under stage lights.
 * These will move to packages/ui-tokens and be shared with the web app once the design system lands (S0/S1).
 */
export const colors = {
  bg: '#0B0F17',
  surface: '#121826',
  surfaceElevated: '#1A2233',
  border: '#27324A',
  text: '#F2F5FA',
  textMuted: '#9BA7BD',
  accent: '#6366F1',
  ok: '#34D399',
  warn: '#FBBF24',
  danger: '#FB7185',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { md: 12, lg: 16 } as const;
