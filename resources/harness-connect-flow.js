import { genericConnectionPrompt } from './connection-prompts.js';
import { t } from './i18n.js';

export function connectionGuidePrompt(adapter, guideURL) {
  if (!adapter?.guide) return genericConnectionPrompt(guideURL);
  const guide = new URL(adapter.guide, guideURL).href;
  if (adapter.id === 'grok-build') {
    return t('请按 {guide} 为当前 Grok Build (Cursor) 接入 IdeaLoom。区分桌面端与 TUI，核对已有接入和 grok 登录，经我同意后安装或迁移本地插件，保留其他 Hook 和原生审查。用新会话真实对话验证自动整理回执与 IdeaLoom Mac App 中的主题修订。无法核实时说明待验证，不打开网页，不扫描历史会话。', { guide });
  }
  if (adapter.id === 'claude-code') {
    return t('请按 {guide} 为当前 Claude Code 接入 IdeaLoom。核对已有 ~/.claude/settings.json Hook 和 claude 登录，经我同意后安装或迁移，保留其他设置。用新会话真实对话验证自动整理回执与 IdeaLoom Mac App 中的主题修订。无法核实时说明待验证，不打开网页，不扫描历史会话。', { guide });
  }
  return t('请按 {guide} 为当前 {name} 接入 IdeaLoom。先核对版本、现有插件和来源，避免重复采集。安装前校验包，说明权限、试用范围和模型用量，征得我同意并保留原生审查。新开会话，用真实对话核验自动整理回执与 IdeaLoom Mac App 中的主题修订。无法核实时说明待验证，不打开网页，不扫描历史会话。不兼容或缺少授权时停止。', { guide, name: adapter.name });
}
