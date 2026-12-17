import { harnessCatalog } from './harness-catalog.js';
import { currentLanguage, t } from './i18n.js';

export const historyPrompts = Object.freeze({
  "zh": "请把当前这段历史会话整理到 IdeaLoom。只依据本会话中可见的内容，提炼值得保留的主题、已确认的决定、理由、可行备选和待验证的问题，区分我的决定与助手建议。不要扫描其他会话，不要包含凭据或无关隐私。请在本轮回复中给出一份简短的行动清单，保留关键依据和可验证的下一步，已有结论不要重复。由当前 Harness 已授权的 IdeaLoom 适配器记录本轮，不要手动发布或伪造历史轮次。能读回时核对主题与修订，未接入或无法核实时明确说明，不要直接写快照。",
  "en": "Organize this chat for IdeaLoom. Use only the visible discussion in this thread. Summarize decisions, reasoning, viable alternatives, and open questions. Distinguish my decisions from suggestions, omit secrets and unrelated content, and do not scan other chats. Produce a short, actionable handoff with concrete next checks for unresolved issues. Let the authorized IdeaLoom integration capture this new turn. Do not duplicate recorded conclusions or manually publish. Verify the resulting topic and revision if available. Report missing access or unverified results honestly. Do not write snapshots directly."
});

// One host-neutral default shared by the static viewer and the legacy local UI.
// Host commands and authorization UI belong in the matching independent guide.
export const genericSetupSuffix = '，请先识别当前 Harness 及版本，核实其原生轮次事件、原生授权流程，以及可复用的 IdeaLoom 原生适配器。读取通用指南同目录的 harness-catalog.json，按宿主身份、版本、平台和客户端匹配条目，再只读取对应的独立指南；不要把模型名称当宿主，也不要套用其他宿主步骤。目录同时列出已落地插件及验证级别，优先复用已安装的兼容插件；需要安装时从用户确认的同一可信发行基址下载对应归档和 SHA256SUMS，实际校验摘要、审查包身份与权限，再按宿主原生流程取得安装授权。预览插件必须先说明实测范围及尚未实机验证的场景，并取得试用同意，不能冒称已验证。若索引声明未随附下载，请用户提供可信发行入口，不猜测下载 URL。默认自动保存值得保留的内容；没有匹配路径时停止并报告缺口，不临时开发适配器。只有现成适配器与宿主匹配且获授权后才配置、登记连接并确认数据写入本机 ~/IdeaLoom，设置 IDEALOOM_NO_OPEN=1 避免打开浏览器。缺少能力、适配器或授权时明确说明未连接，不用手动保存替代；不要将这条接入请求视为开发并安装新宿主插件的授权，如需开发请先说明缺口和权限并另行征得同意。脚本不提供跨宿主通用触发器，不绕过审查或组织策略。configured 只是待验证；历史 saveMode:manual 即使 connected 也需重新配置，缺少 saveMode 的旧自动连接仍须核实真实状态。只有真实普通对话触发原生自动处理、回执读回及 IdeaLoom Mac App 画布核对通过后才报告连接成功。无法查看 App 时说明待核对，不返回网页链接；未通过如实报告待验证、失败或未连接。不得手动发布、人工空发布或伪造事件冒充验证。读取已有主题去重接续，无可保留内容不编造卡片；不扫描历史对话，不发布凭据、完整聊天或无关个人信息。';

/** English guides live under en/; Chinese stay at the release root. */
export function harnessGuidePrefix(language = currentLanguage()) {
  return language === 'en' ? './en/' : './';
}

export function harnessGuideFileURL(name, base = globalThis.document?.baseURI ?? globalThis.location?.href) {
  return new URL(`${harnessGuidePrefix()}${name}`, base).href;
}

export function harnessQuickStartURL(base = globalThis.document?.baseURI ?? globalThis.location?.href) {
  return harnessGuideFileURL('harness-quick-start.txt', base);
}

export function genericConnectionPrompt(guideUrl = harnessQuickStartURL()) {
  return t('请按 IdeaLoom 通用接入指南 {guide}{suffix}', {
    guide: guideUrl,
    suffix: t(genericSetupSuffix),
  });
}

// Packaged adapters are discoverable even when native E2E verification is pending.
// They must not silently become "verified" shortcuts based on active/unit tests.
export const harnessGuides = harnessCatalog.adapters;

export function verifiedHarnesses(guides = harnessGuides) {
  return guides.filter(guide => guide?.status === 'verified'
    && typeof guide.evidence === 'string' && guide.evidence.trim()
    && typeof guide.verifiedScope === 'string' && guide.verifiedScope.trim());
}

export function verifiedConnectionPrompt(guideUrl, guide) {
  if (!verifiedHarnesses([guide]).length) throw new Error('此 Harness 尚无可复核的专用路径验证记录，请使用通用接入指南。');
  return t('仅为 {name} 接入 IdeaLoom。先确认当前宿主与已验证范围「{scope}」匹配，不匹配就停止并使用通用接入指南。只阅读对应的独立指南 {guide}，不要套用其他宿主步骤。只复用与当前宿主匹配的现成适配器；缺少能力、适配器或授权时明确未连接。不要擅自开发或安装新宿主插件，如需开发须先说明缺口和权限并另行征得同意；不绕过宿主审查或组织策略。既有路径验证不代表本机本次连接成功；仍须完成当前宿主原生授权，用真实普通对话核对自动事件、处理回执与图谱更新，通过后才报告连接成功。不得手动发布或伪造验证，不扫描历史对话，不发布凭据、完整聊天或无关个人信息；读取已有主题去重接续，没有可保留内容不编造卡片。', {
    name: guide.name,
    scope: guide.verifiedScope,
    guide: guideUrl,
  });
}
