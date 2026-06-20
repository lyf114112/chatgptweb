// server/modules/projectInspector.js
const fs = require('fs');
const path = require('path');

const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'src', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle'];
const INVALID_FILES = ['nul', 'NUL', 'Thumbs.db', '.DS_Store', 'desktop.ini'];

/**
 * 扫描目录特征，体检项目目录合法性
 * @param {string} dir - 目录路径
 * @returns {InspectionResult}
 */
function inspect(dir) {
  if (!dir || !fs.existsSync(dir)) {
    return {
      dir: dir || '',
      isEmpty: false,
      hasInvalidFiles: false,
      hasProjectMarkers: false,
      markers: [],
      suggestedDirs: [],
      isLikelyProjectRoot: false,
      warnings: ['目录不存在或路径无效'],
    };
  }

  const stat = fs.statSync(dir);
  if (!stat.isDirectory()) {
    return {
      dir,
      isEmpty: false,
      hasInvalidFiles: false,
      hasProjectMarkers: false,
      markers: [],
      suggestedDirs: [],
      isLikelyProjectRoot: false,
      warnings: ['选择的路径不是目录'],
    };
  }

  const entries = fs.readdirSync(dir);
  const files = entries.filter(e => {
    try { return fs.statSync(path.join(dir, e)).isFile(); } catch { return false; }
  });
  const dirs = entries.filter(e => {
    try { return fs.statSync(path.join(dir, e)).isDirectory(); } catch { return false; }
  });

  const warnings = [];

  // 规则 1：空目录
  const isEmpty = entries.length === 0;
  if (isEmpty) {
    warnings.push('这是空目录，ChatGPT 连接后看不到任何代码');
  }

  // 规则 2：仅有无效文件
  const validFiles = files.filter(f => !INVALID_FILES.includes(f));
  const hasInvalidFiles = entries.length > 0 && validFiles.length === 0 && dirs.length === 0;
  if (hasInvalidFiles) {
    warnings.push('目录中无有效项目文件，ChatGPT 连接后看不到任何代码');
  }

  // 规则 3：发现的项目特征标记
  const markers = entries.filter(e => PROJECT_MARKERS.includes(e));
  const hasProjectMarkers = markers.length > 0;

  if (!hasProjectMarkers && !isEmpty && !hasInvalidFiles) {
    warnings.push('未发现 .git、package.json、pyproject.toml、src 等项目特征，可能不是项目根目录');
  }

  // 规则 4：候选子目录建议
  const suggestedDirs = [];
  for (const sub of dirs) {
    const subPath = path.join(dir, sub);
    try {
      const subEntries = fs.readdirSync(subPath);
      const subMarkers = subEntries.filter(e => PROJECT_MARKERS.includes(e));
      if (subMarkers.length > 0) {
        suggestedDirs.push({ name: sub, path: subPath, markers: subMarkers });
      }
    } catch {}
  }

  if (suggestedDirs.length > 0 && !hasProjectMarkers) {
    const names = suggestedDirs.map(s => s.name).join(', ');
    warnings.push(`子目录 ${names} 中发现了项目特征，你可能想选择其中一个`);
  }

  const isLikelyProjectRoot = hasProjectMarkers;

  return {
    dir,
    isEmpty,
    hasInvalidFiles,
    hasProjectMarkers,
    markers,
    suggestedDirs,
    isLikelyProjectRoot,
    warnings,
  };
}

module.exports = {
  inspect,
};
