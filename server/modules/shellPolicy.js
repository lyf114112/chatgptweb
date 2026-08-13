// server/modules/shellPolicy.js
// 命令分类、风险评估、路径检查和审批决策
const fs = require('fs');
const path = require('path');

const APPROVAL_MODES = Object.freeze({
  REQUIRE_APPROVAL: 'require-approval',
  AGENT_APPROVED: 'agent-approved',
  FULL_ACCESS: 'full-access',
});

const APPROVAL_MODE_LABELS = Object.freeze({
  [APPROVAL_MODES.REQUIRE_APPROVAL]: '要求核准',
  [APPROVAL_MODES.AGENT_APPROVED]: '代我核准',
  [APPROVAL_MODES.FULL_ACCESS]: '完整存取权',
});

// 敏感目录模式 — 匹配 .devspace 配置/凭据、系统目录、用户主目录敏感区
const SENSITIVE_DIR_PATTERNS = [
  /[\\/]\.devspace[\\/]auth\.json$/i,
  /[\\/]\.devspace[\\/]config\.json$/i,
  /[\\/]\.devspace[\\/]\.pids[\\/]/i,
  /^C:\\Windows[\\/]/i,
  /^C:\\Program Files[\\/]/i,
  /^C:\\Program Files \(x86\)[\\/]/i,
  /^C:\\ProgramData[\\/]/i,
  /^C:\\System32[\\/]/i,
  /[\\/]AppData[\\/]Roaming[\\/]\.devspace/i,
];

// shell 控制流符正则 — 用于检测复合命令和 shell 元语法。
// 安全优先：任何管道/控制流/命令替换都不走只读白名单，统一进入写入授权/审批。
const SHELL_META_UNSAFE = /(?:&&|\|\||;|\||\n|\r|\$\(|`|<\(|>\(|&)/i;

// 纯读取/测试命令前缀 — 无需任何写入授权
const READONLY_COMMAND_PATTERNS = [
  /^(pwd|ls|cat|head|tail|less|more|wc|sort|uniq|diff|cmp|which|type|stat|file|du|df|echo|printf|env|printenv|whoami|hostname|date|cal|basename|dirname|realpath|readlink)\b/i,
  // git 只读子命令 — 不包含写操作（branch -D、config user.name、remote add、tag -d 等）
  /^git\s+(status|log|diff|show|describe|shortlog)(?:\s+(?!.*\s(?:rm|mv|clean)\b)[\w./:=@{}~^'"-]+)*\s*$/i,
  /^git\s+branch\s*(?:$|(?:--list|-a|-v|-vv|--merged|--no-merged)(?:\s+[\w./*?'"-]+)?\s*$)/i,
  /^git\s+remote\s*(?:$|-v\s*$)/i,
  /^git\s+config\s+(?:--get\s+[\w.-]+|--list)\s*$/i,
  /^git\s+stash\s+list(?:\s+[\w./:=@{}~^'"-]+)*\s*$/i,
  /^git\s+tag\s+(?:--list|-l)(?:\s+[\w./*?'"-]+)?\s*$/i,
  /^node\s+(--check|--test)\b/i,
  // npm 只读子命令 — npm run 仅放行已知安全的子脚本
  /^npm\s+(test|ls|list|view|search)(?:\s+[\w./:=@~^'"-]+)*\s*$/i,
  /^npm\s+audit(?:\s+(?!.*(?:\bfix\b|--fix)\b)[\w./:=@~^'"-]+)*\s*$/i,
  /^npm\s+run\s+(test|lint|check|typecheck)(?:\s+[\w./:=@~^'"-]+)*\s*$/i,
  /^npx\s+(--yes|-y\s+)?[a-z-]+\s+(--help|-h|--version)\b/i,
  /^(exit|clear|history|help|man|info|whatis|apropos)\b/i,
  /^(rg|grep)\b(?![^-]*-(?:delete|exec|ok))/i,
];

// 写命令分类模式
const WRITE_COMMAND_PATTERNS = [
  {
    patterns: [/^mkdir\b/i, /^mkdir\s+-p\b/i],
    category: 'mkdir',
    risk: 'low',
  },
  {
    patterns: [/^cp\b/i],
    category: 'cp',
    risk: 'medium',
  },
  {
    patterns: [/^mv\b/i],
    category: 'mv',
    risk: 'high',
  },
  {
    patterns: [/^rm\b/i, /^rmdir\b/i],
    category: 'rm',
    risk: 'destructive',
  },
  {
    patterns: [/^sed\s+-\w*i/i],
    category: 'sed-in-place',
    risk: 'high',
  },
  {
    patterns: [/^perl\s+-\w*i/i, /^awk\s+-\w*i/i],
    category: 'sed-in-place',
    risk: 'high',
  },
  {
    patterns: [/^python\b/i, /^python3\b/i, /^node\s+[\w./-]+\b(?!\s*--(?:check|test)\b)/i, /^node\s+(-e\s|--eval\s)/i, /^ruby\b/i, /^perl\b(?!\s+-\w*i)/i],
    category: 'script-write',
    risk: 'high',
  },
];

// shell 重定向/管道写入模式（sed/awk inline 在这些中处理）
const SHELL_WRITE_REGEX = /(?:^|\s)(?:>|>>|2>|1>|&>|tee\b|cat\s+<<[A-Za-z]|<<\s*['"]?[A-Z])/i;

/**
 * 解析命令中的文件路径参数（最佳努力）
 * 对简单命令做路径提取，复杂 shell 展开返回空数组
 */
function extractPaths(command, cwd) {
  const parts = command.trim().split(/\s+/);
  const paths = [];

  // 提取重定向目标
  const redirectMatch = command.match(/[>|]\s*(\S+)/);
  if (redirectMatch && redirectMatch[1] && !redirectMatch[1].startsWith('|') && !redirectMatch[1].startsWith('>')) {
    const target = redirectMatch[1].replace(/['"]/g, '');
    if (!target.startsWith('-')) {
      paths.push(target);
    }
  }

  // 对已知命令提取参数中的路径
  if (parts.length >= 2) {
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1).filter(a => !a.startsWith('-'));

    if (['mkdir', 'cp', 'mv', 'rm', 'rmdir', 'cat', 'sed', 'touch', 'chmod', 'chown'].includes(cmd)) {
      for (const arg of args) {
        const cleaned = arg.replace(/['"]/g, '');
        if (cleaned && !cleaned.startsWith('-') && !cleaned.startsWith('<')) {
          paths.push(cleaned);
        }
      }
    }
  }

  // 解析为绝对路径
  return paths.map(p => {
    const absPath = path.isAbsolute(p) ? p : path.resolve(cwd, p);
    return {
      path: absPath,
      exists: fs.existsSync(absPath),
      isDirectory: fs.existsSync(absPath) ? fs.statSync(absPath).isDirectory() : false,
    };
  });
}

/**
 * 检查路径是否在任一授权根目录内
 */
function isPathInsideAllowedRoots(targetPath, allowedRoots) {
  const absTarget = path.resolve(targetPath);
  return allowedRoots.some(root => {
    const absRoot = path.resolve(root);
    // 确保以路径分隔符结尾，避免 E:\AI 匹配 E:\AI_OTHER
    const rootWithSep = absRoot.endsWith(path.sep) ? absRoot : absRoot + path.sep;
    return absTarget.startsWith(rootWithSep) || absTarget === absRoot;
  });
}

/**
 * 检查路径是否匹配敏感目录模式
 */
function isSensitivePath(targetPath) {
  const absTarget = path.resolve(targetPath);
  return SENSITIVE_DIR_PATTERNS.some(p => p.test(absTarget));
}

/**
 * 检查路径是否越界（不在任一授权根内）
 */
function isOutOfBounds(targetPath, allowedRoots) {
  return !isPathInsideAllowedRoots(targetPath, allowedRoots);
}

/**
 * 对 shell 命令进行分类
 * @param {string} command - 原始命令字符串
 * @param {string} cwd - 当前工作目录
 * @param {string[]} allowedRoots - 授权根目录列表
 * @returns {object}
 */
function classifyShellCommand(command, cwd, allowedRoots) {
  const trimmed = command.trim();
  const result = {
    command: trimmed,
    category: 'unknown',
    risk: 'unknown',
    requiresWriteAuthorization: false,
    requiresApproval: false,
    blocked: false,
    reason: null,
    affectedPaths: [],
    rawCommand: trimmed,
  };

  // Step 1: 检测 shell 写入（重定向/tee/heredoc）— 优先于元语法和只读
  // 重定向本身是写入操作，无论是否含控制流符
  if (SHELL_WRITE_REGEX.test(trimmed)) {
    result.category = 'shell-write';
    result.risk = 'high';
    result.requiresWriteAuthorization = true;
    result.requiresApproval = true;
    // 对重定向做路径提取和越界检查
    const paths = extractPaths(trimmed, cwd);
    result.affectedPaths = paths;
    for (const ap of paths) {
      if (isSensitivePath(ap.path)) {
        result.blocked = true;
        result.reason = `目标路径位于敏感目录：${ap.path}`;
        result.category = 'blocked-sensitive';
        return result;
      }
      if (isOutOfBounds(ap.path, allowedRoots)) {
        result.blocked = true;
        result.reason = `目标路径 ${ap.path} 不在授权根目录内`;
        result.category = 'blocked-outside';
        return result;
      }
    }
    return result;
  }

  // Step 2: 检测 shell 元语法 — 控制流符/命令替换/管道到解释器等
  // 这些说明不是简单只读命令，保守处理为高风险
  if (SHELL_META_UNSAFE.test(trimmed)) {
    // 但仍需做路径提取和越界检查
    const paths = extractPaths(trimmed, cwd);
    for (const ap of paths) {
      if (isSensitivePath(ap.path)) {
        result.blocked = true;
        result.reason = `目标路径位于敏感目录：${ap.path}`;
        result.requiresWriteAuthorization = true;
        result.requiresApproval = true;
        result.risk = 'destructive';
        result.category = 'blocked-sensitive';
        result.affectedPaths = paths;
        return result;
      }
      if (isOutOfBounds(ap.path, allowedRoots)) {
        result.blocked = true;
        result.reason = `目标路径 ${ap.path} 不在授权根目录内`;
        result.requiresWriteAuthorization = true;
        result.requiresApproval = true;
        result.risk = 'destructive';
        result.category = 'blocked-outside';
        result.affectedPaths = paths;
        return result;
      }
    }
    result.affectedPaths = paths;
    result.category = 'compound-shell';
    result.risk = 'high';
    result.requiresWriteAuthorization = true;
    result.requiresApproval = true;
    return result;
  }

  // Step 3: 检查只读命令（纯读取，不含写入标志）
  if (READONLY_COMMAND_PATTERNS.some(p => p.test(trimmed))) {
    result.category = 'readonly';
    result.risk = 'none';
    result.requiresWriteAuthorization = false;
    result.requiresApproval = false;
    return result;
  }

  // Step 4: 检测 find 命令 — 根据标志区分安全/不安全
  const findMatch = trimmed.match(/^find\b/i);
  if (findMatch) {
    if (/-(?:delete|exec|ok|execdir)\b/.test(trimmed)) {
      result.category = 'find-destructive';
      result.risk = 'destructive';
      result.requiresWriteAuthorization = true;
      result.requiresApproval = true;
      return result;
    }
    // 没有破坏性标志的 find 安全放行
    result.category = 'find-safe';
    result.risk = 'none';
    result.requiresWriteAuthorization = false;
    result.requiresApproval = false;
    return result;
  }

  // Step 5: 提取路径
  result.affectedPaths = extractPaths(trimmed, cwd);

  // Step 6: 路径越界检查（只对写命令检查）
  if (result.affectedPaths.length > 0) {
    for (const ap of result.affectedPaths) {
      if (isSensitivePath(ap.path)) {
        result.blocked = true;
        result.reason = `目标路径位于敏感目录：${ap.path}`;
        result.requiresWriteAuthorization = true;
        result.requiresApproval = true;
        result.risk = 'destructive';
        result.category = 'blocked-sensitive';
        return result;
      }
      if (isOutOfBounds(ap.path, allowedRoots)) {
        result.blocked = true;
        result.reason = `目标路径 ${ap.path} 不在授权根目录内`;
        result.requiresWriteAuthorization = true;
        result.requiresApproval = true;
        result.risk = 'destructive';
        result.category = 'blocked-outside';
        return result;
      }
    }
  }

  // Step 7: 检查已知写命令
  for (const entry of WRITE_COMMAND_PATTERNS) {
    if (entry.patterns.some(p => p.test(trimmed))) {
      result.category = entry.category;
      result.risk = entry.risk;
      result.requiresWriteAuthorization = true;
      result.requiresApproval = entry.risk !== 'low';
      return result;
    }
  }

  // Step 8: 无法识别的命令 — 保守处理
  if (/^touch\b/i.test(trimmed)) {
    result.category = 'touch';
    result.risk = 'low';
    result.requiresWriteAuthorization = true;
    result.requiresApproval = false;
    return result;
  }

  // 默认识别为未知 — 保守地标记为需审批
  result.category = 'unknown';
  result.risk = 'unknown';
  result.requiresWriteAuthorization = true;
  result.requiresApproval = true;
  return result;
}

/**
 * 根据分类和策略状态做出决策
 * @param {object} classification - classifyShellCommand 的结果
 * @param {object} policyState - { approvalMode, writeSessionEnabled, approvalTimeoutMs }
 * @returns {object}
 */
function buildShellDecision(classification, policyState) {
  const state = normalizeShellPolicyState(policyState);

  // 直接拒绝
  if (classification.blocked) {
    return { decision: 'deny', reason: classification.reason || '命令被策略阻止', approvalId: null };
  }

  // 只读命令 — 总是放行
  if (!classification.requiresWriteAuthorization) {
    return { decision: 'allow', reason: null, approvalId: null };
  }

  // 要求核准：非只读命令都进入逐次确认，不再直接拒绝。
  // 这样 mkdir/mv/rename 等目录操作会生成审批请求，而不是让 ChatGPT 误判为“工具不支持”。
  if (state.approvalMode === APPROVAL_MODES.REQUIRE_APPROVAL) {
    return { decision: 'approval', reason: '需要用户确认', approvalId: null };
  }

  // 完整存取权：除硬阻断（敏感路径、越界等）外直接放行
  if (state.approvalMode === APPROVAL_MODES.FULL_ACCESS) {
    return { decision: 'allow', reason: null, approvalId: null };
  }

  // 代我核准：低风险写入自动放行，高风险/未知/破坏性操作逐次确认
  if (state.approvalMode === APPROVAL_MODES.AGENT_APPROVED) {
    if (!classification.requiresApproval) {
      return { decision: 'allow', reason: null, approvalId: null };
    }
    return { decision: 'approval', reason: '需要用户确认', approvalId: null };
  }

  return { decision: 'approval', reason: '需要用户确认', approvalId: null };
}

/**
 * 规范化策略状态（保守默认值）
 */
function normalizeShellPolicyState(state) {
  const raw = state || {};
  const approvalMode = normalizeApprovalMode(raw.approvalMode, raw.writeSessionEnabled);
  return {
    approvalMode,
    approvalModeLabel: APPROVAL_MODE_LABELS[approvalMode],
    writeSessionEnabled: approvalMode !== APPROVAL_MODES.REQUIRE_APPROVAL,
    approvalTimeoutMs: Math.max(10000, Math.min(300000, Number(raw.approvalTimeoutMs) || 120000)),
  };
}

function normalizeApprovalMode(mode, legacyWriteSessionEnabled) {
  if (Object.values(APPROVAL_MODES).includes(mode)) {
    return mode;
  }
  if (legacyWriteSessionEnabled === true) {
    return APPROVAL_MODES.AGENT_APPROVED;
  }
  return APPROVAL_MODES.REQUIRE_APPROVAL;
}

module.exports = {
  APPROVAL_MODES,
  APPROVAL_MODE_LABELS,
  classifyShellCommand,
  buildShellDecision,
  normalizeShellPolicyState,
  normalizeApprovalMode,
  isPathInsideAllowedRoots,
  isSensitivePath,
  extractPaths,
};
