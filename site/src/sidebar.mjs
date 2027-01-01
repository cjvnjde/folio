// The order of the pages. A page that is missing here can't be found in the sidebar.
const page = (label, path) => ({ label, slug: path ? `docs/${path}` : 'docs' })

export const sidebar = [
  {
    label: 'Start',
    items: [
      page('Overview', ''),
      page('Quick start', 'start/quick-start'),
      page('Choose your setup', 'start/choose-your-setup'),
    ],
  },
  {
    label: 'Install',
    items: [
      page('Docker on your computer', 'install/docker'),
      page('Docker on a server', 'install/server'),
      page('Dokploy', 'install/dokploy'),
      page('Without Docker', 'install/without-docker'),
      page('Bring your notes', 'install/import'),
      page('Update', 'install/update'),
    ],
  },
  {
    label: 'Write',
    items: [
      page('Your first note', 'write/first-note'),
      page('Text and formatting', 'write/formatting'),
      page('Spelling', 'write/spelling'),
      page('Suggested words', 'write/suggested-words'),
      page('Links and tags', 'write/links-and-tags'),
      page('Tables', 'write/tables'),
      page('Sheets', 'write/sheets'),
      page('Charts', 'write/charts'),
      page('CSV, text and code files', 'write/text-files'),
      page('Pictures and videos', 'write/pictures'),
      page('Dictation and voice notes', 'write/voice-notes'),
      page('Diagrams', 'write/diagrams'),
      page('Canvases', 'write/canvases'),
      page('Equations', 'write/equations'),
      page('Properties and views', 'write/properties-and-views'),
      page('Templates', 'write/templates'),
      page('Interactive HTML', 'write/interactive-html'),
    ],
  },
  {
    label: 'Organize',
    items: [
      page('Files and search', 'organize/files-and-search'),
      page('Version history', 'organize/version-history'),
      page('Export notes', 'organize/export'),
      page('Keyboard shortcuts', 'organize/shortcuts'),
    ],
  },
  {
    label: 'Phone and offline',
    items: [
      page('Install as an app', 'devices/install-as-an-app'),
      page('Folio on a phone', 'devices/phone'),
      page('Work offline', 'devices/offline'),
    ],
  },
  {
    label: 'AI assistant',
    items: [
      page('What it can do', 'ai/overview'),
      page('Set up a provider', 'ai/set-up'),
      page('Chat', 'ai/chat'),
      page('Comments', 'ai/comments'),
      page('Research and sources', 'ai/research'),
      page('Read and edit files together', 'ai/files'),
      page('Projects', 'ai/projects'),
      page('AI and pictures', 'ai/pictures'),
      page('Skills', 'ai/skills'),
      page('Automations', 'ai/scheduled-tasks'),
      page('Instructions and memory', 'ai/memory'),
      page('Use other MCP servers', 'ai/mcp-servers'),
      page('What the AI can see', 'ai/privacy'),
    ],
  },
  {
    label: 'AI agents (MCP)',
    items: [page('Connect an agent', 'agents/connect'), page('Tools for agents', 'agents/tools')],
  },
  {
    label: 'Maintain',
    items: [
      page('Back up and restore', 'maintain/back-up'),
      page('Sync with Git', 'maintain/git'),
      page('Security and privacy', 'maintain/security'),
      page('Troubleshooting', 'maintain/troubleshooting'),
    ],
  },
  {
    label: 'Reference',
    items: [page('All settings', 'reference/settings'), page('Limits', 'reference/limits')],
  },
]
