/** Clerk `appearance` prop that follows the app tokens (Clerk accepts CSS variables as colours).
 *  `--auth-accent` aliases `--accent` in auth-card.css: Clerk defines its own `--accent` inside its markup, which hides ours. */
export const authAppearance = {
  variables: {
    colorPrimary: 'var(--auth-accent)',
    colorBackground: 'var(--surface)',
    colorText: 'var(--text)',
    colorTextSecondary: 'var(--text-muted)',
    colorInputBackground: 'var(--surface-raised)',
    colorInputText: 'var(--text)',
    colorDanger: 'var(--bad)',
    colorSuccess: 'var(--ok)',
  },
  elements: {
    // Clerk paints the card footer (sign-up link, dev-mode badge) with its own opaque colour; keep it on the card.
    footer: { background: 'transparent', backgroundImage: 'none', marginTop: 0, paddingTop: 0 },
    footerAction: { background: 'transparent', padding: 'var(--space-3) 0', borderTop: '1px solid var(--surface-raised)' },
    footerActionText: { color: 'var(--text-muted)' },
    footerActionLink: { color: 'var(--auth-accent)' },
    footerPages: { background: 'transparent', padding: 'var(--space-3) 0' },
    // Roomier card: more padding, a gap between every block, a clear gap above the primary button.
    card: { padding: 'var(--space-6) var(--space-5)', gap: 'var(--space-5)', marginBottom: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
    cardBox: { gap: 0 },
    header: { gap: 'var(--space-2)' },
    main: { gap: 'var(--space-4)' },
    form: { gap: 'var(--space-4)' },
    // Email only: no Google / Apple buttons and no "or" divider (also switch them off in the Clerk dashboard).
    socialButtons: { display: 'none' },
    dividerRow: { display: 'none' },
    // Solid accent button (Clerk's own gradient faded out at the bottom edge).
    formButtonPrimary: { marginTop: 'var(--space-2)', backgroundImage: 'none', backgroundColor: 'var(--auth-accent)', color: 'var(--on-accent)', boxShadow: 'none' },
    // No "Last used" badge on the sign-in buttons.
    lastAuthenticationStrategyBadge: { display: 'none' },
  },
} as const
