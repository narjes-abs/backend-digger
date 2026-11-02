/** All words of the intro page, shared by layouts A and B. */

export const HERO = {
  tag: 'For backend APIs',
  title: 'Find the right backend API. Just ask.',
  hook: 'You know an endpoint exists. You just do not know which service has it.',
  text: 'Backend Digger is a RAG project (retrieval-augmented generation) for backend APIs. Describe a problem or the feature you need, even vaguely, and it finds the matching endpoints and answers with the sources.',
} as const

export const TILES = [
  { key: 'ask', tone: 1, title: 'Ask', text: 'Type a question in plain words. The answer comes back as short, structured parts, not a wall of text.' },
  { key: 'check', tone: 3, title: 'Check', text: 'Every answer lists the passages it used. Weak matches are dropped before the model sees them.' },
  { key: 'tune', tone: 2, title: 'Tune', text: 'Pick the model for each step, keep a backup model ready, and change how your APIs are searched.' },
  { key: 'measure', tone: 4, title: 'Measure', text: 'Run a test set, compare runs side by side, and see which setup wins and how it trends.' },
] as const

export const CHAT = {
  tag: 'For users',
  title: 'Ask what you would ask a colleague.',
  text: 'Whether you write code or never have: ask in plain words, from a vague question to an API that does not exist yet.',
  rows: [
    { label: 'Look up an endpoint', text: 'What does POST /v2/checkout/orders do?' },
    { label: 'Ask a vague question', text: 'How do we fetch cards?' },
    { label: 'Find the owner', text: 'Which team owns the PayPal Orders API?' },
    { label: 'Fill an API gap', text: 'Is there an endpoint to freeze a card? If not, what should it look like?' },
    { label: 'Plan a feature', text: 'We want customers to pay in instalments. Which APIs could we use, and what is missing?' },
  ],
} as const

export const TRUST = {
  tag: 'Trust',
  title: 'Built to be checked, not just believed',
  items: [
    { key: 'crag', tone: 3, title: 'Corrective RAG (CRAG)', text: 'Missed the first time? It does not guess. It changes how it searches, tries again, and shows only results based on facts.' },
    { key: 'scan', tone: 4, title: 'Security: every input is checked', text: 'Anything that goes into the system, from your questions to uploaded files, is checked first. Suspicious content is held back in quarantine, so it cannot steer an answer.' },
    { key: 'backup', tone: 1, title: 'Backup model', text: 'If one model or server stops working, a backup plan takes over on its own, so you still get your answer.' },
  ],
} as const

export const DEV = {
  tag: 'For developers',
  title: 'Tune it. Measure it. Prove it.',
  text: 'The developer console shows what each change did to quality, speed and cost.',
  rows: [
    { label: 'Evaluation', text: 'Test sets, side by side runs, trends.' },
    { label: 'Playground', text: 'Read the trace of every step.' },
    { label: 'Maps', text: 'See how sources and chunks sit.' },
    { label: 'Cost', text: 'Calls, tokens and spend per day.' },
    { label: 'Models', text: 'A model and a backup per job.' },
  ],
  winner: { label: 'Winner', lines: ['Top scorer: wins most metrics. Best peak.', 'Balanced: no weak spot. Nothing falls short.'] },
} as const


export const CLOSING = {
  title: 'Ready to ask your first question?',
  text: 'Sign in if you have an account, or request access and the owner will let you in.',
} as const

export const FOOTER = 'Backend Digger is a RAG project for backend APIs: it finds the right endpoint and shows its sources.'

export const BUTTONS = { signIn: 'Sign in', request: 'Request access', openChat: 'Open chat' } as const

/** Product name, shown in the top bar. */
export const BRAND = 'Backend Digger'
