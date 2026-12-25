// Settings → Website's pages, grouped by what an admin is doing. A plain module (not
// 'use client') so the home search index can list them too.
export const WEBSITE_HUB_GROUPS = [
  {
    title: 'Content',
    pages: [
      { path: '/settings/website/published', title: 'Published data', description: 'Which tables and columns the public website may read.', icon: 'database' },
      { path: '/settings/website/localization', title: 'Language & currency', description: 'The default language and currency, and the currencies visitors can pick.', icon: 'coins' },
      { path: '/settings/website/legal', title: 'Legal notice', description: 'The publisher and host details shown on the website and in the ERP.', icon: 'scale-balanced' },
    ],
  },
  {
    title: 'Domain and search engines',
    pages: [
      { path: '/settings/website/routing', title: 'Routing', description: 'Serve the website from a path or its own domain.', icon: 'route' },
      { path: '/settings/website/robots-txt', title: 'robots.txt', description: 'What search engines may crawl.', icon: 'robot' },
      { path: '/settings/website/security-txt', title: 'security.txt', description: 'How security researchers can reach you (RFC 9116).', icon: 'shield-halved' },
    ],
  },
  {
    title: 'Visitors',
    pages: [
      { path: '/settings/website/users', title: 'Website users', description: 'Visitor accounts registered on the website.', icon: 'users' },
      { path: '/settings/website/outbox', title: 'Outgoing emails', description: 'Booking and account emails, their delivery status, and retries.', icon: 'paper-plane' },
    ],
  },
] as const
