// One reviewed inventory feeds the browser, Agent JSON index and release checks.
// Availability, implementation tests and native end-to-end verification are separate.
export const downloadsAvailable = true;
export const harnessCatalog = Object.freeze({
  schemaVersion: 1,
  checksums: 'SHA256SUMS',
  verificationGuide: 'harness-verification.txt',
  adapters: Object.freeze([
    Object.freeze({
      id: 'codex', name: 'Codex', aliases: ['OpenAI Codex', 'Codex desktop', 'Codex CLI'],
      guide: 'harness-codex.txt', artifact: 'idealoom-codex-plugin.tar.gz',
      packageName: 'idealoom', packageVersion: '0.1.9', status: 'preview',
      compatibility: { node: '>=24', platforms: ['darwin', 'linux'],
        surface: '手动安装且支持 bundled lifecycle hooks 的 Codex desktop；须核对当前版本。' },
      delivery: 'local-marketplace', requiresPreviewConsent: true,
      fallback: '专属指南中的 legacy 用户 Hook 路径；不能双重采集。',
      verification: { level: 'local-e2e',
        evidence: 'harness-verification.txt#codex',
        scope: 'macOS 27.3，桌面端 26.1209.22210 自带 CLI 0.177.1 已实测 0.1.6 自动保存与网页读回。手动发送后续消息已在 0.1.5 验证。',
        pending: '0.1.9 采集进度、失败回执及灵感建议仍需新会话验证。0.1.6 未复测桌面手动输入，断流重试仅隔离验证。工具代建首轮未观察到入队，首次 CLI 整理失败。Linux、跨目录及无项目会话未验证。新连接需独立授权及验证。' },
    }),
    Object.freeze({
      id: 'claude-code', name: 'Claude Code',
      aliases: ['Claude', 'Claude Code CLI', 'Claude Desktop', 'Anthropic Claude Code'],
      guide: 'harness-claude-code.txt', artifact: 'idealoom-claude-code.tgz',
      packageName: '@local/idealoom-claude-code', packageVersion: '0.1.1', status: 'preview',
      compatibility: { node: '>=24', platforms: ['darwin', 'linux'],
        surface: '本机 Claude Code CLI 或 Claude 桌面端中的 Claude Code 会话；写入用户级 settings Hook。' },
      delivery: 'settings-hooks', requiresPreviewConsent: true,
      verification: { level: 'isolated-tests', evidence: 'harness-verification.txt#claude-code',
        scope: '本地安装 Hook、模拟轮次配对与整理入口。', pending: '原生新会话、桌面端、跨项目与 Linux 仍需分别验证。' },
    }),
    Object.freeze({
      id: 'deepseek-harness', name: 'DeepSeek Harness', aliases: ['DSH', 'DeepSeek Harness Desktop'],
      guide: 'harness-deepseek.txt', artifact: 'idealoom-deepseek-plugin.tgz',
      packageName: '@local/idealoom-dsh-native', packageVersion: '1.0.11', status: 'available',
      compatibility: { dsh: '0.2.2-rc.5 || 0.3.0-rc.1 || 0.3.0-rc.2', node: '>=24', platforms: ['darwin', 'linux'] },
      delivery: 'native-bundle',
      verification: { level: 'user-reported',
        evidence: 'harness-verification.txt#deepseek-harness',
        scope: '本机管理器曾确认 active。macOS 0.3.0-rc.2 已实测插件页安装、启用和登记，等待新对话验证。',
        pending: '本次新会话、模型整理、网页变化与跨目录覆盖仍须分别验证。' },
    }),
    Object.freeze({
      id: 'grok-build', name: 'Grok Build (Cursor)',
      aliases: ['Cursor', 'Cursor IDE', 'Cursor Desktop', 'Grok Build', 'Grok Build Desktop', 'Grok Build TUI', 'Grok Build CLI'],
      guide: 'harness-grok-build.txt', artifact: 'idealoom-grok-build.tgz',
      packageName: '@local/idealoom-grok-build', packageVersion: '0.2.1', status: 'preview',
      compatibility: { node: '>=24', platforms: ['darwin', 'linux'],
        surface: '本机 Cursor / Grok Build 桌面 Agent，或提供 promptId 和 lastAssistantMessage 的 Grok Build TUI。整理需已登录且支持结构化输出的 grok CLI。' },
      delivery: 'local-plugin', requiresPreviewConsent: true,
      verification: { level: 'isolated-tests', evidence: 'harness-verification.txt#grok-build',
        scope: '本地插件安装、旧 Hook 迁移、模拟轮次、整理与本机回执测试。', pending: '桌面端和终端版均需在授权后用新会话验证原生事件、模型整理及页面结果。' },
    }),
  ]),
});

export function catalogForDistribution(downloads = downloadsAvailable) {
  return { ...harnessCatalog, distribution: {
    downloadsAvailable: downloads,
    note: downloads ? '归档与 SHA256SUMS 相对本索引 URL 解析；先审查来源并比对摘要，再按专属指南取得安装授权。'
      : '此精简运行时未随附插件归档及摘要。优先复用已安装插件；如需新安装/升级，请用户提供原始可信发行入口，不猜测下载 URL。',
  } };
}

// Only exact, declared host identities match. A model named DeepSeek is not DSH.
export function findHarnessGuide(identity) {
  const normalized = String(identity ?? '').trim().toLowerCase();
  return harnessCatalog.adapters.find(entry => [entry.id, entry.name, ...entry.aliases]
    .some(alias => alias.toLowerCase() === normalized)) ?? null;
}
