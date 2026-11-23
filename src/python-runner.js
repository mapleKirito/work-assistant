const { spawn } = require('child_process');
const path = require('path');

/**
 * 执行 Python 脚本
 * @param {string} scriptPath 脚本绝对路径
 * @param {string} args 参数字符串
 * @param {function} onOutput 输出回调 (data, type) => {}
 * @returns {Promise<{success, output, error, code}>}
 */
function runPythonScript(scriptPath, args = '', onOutput = null) {
  return new Promise((resolve) => {
    if (!scriptPath) {
      resolve({ success: false, error: '未指定脚本路径', output: '', code: -1 });
      return;
    }

    const fs = require('fs');
    if (!fs.existsSync(scriptPath)) {
      resolve({ success: false, error: `脚本不存在: ${scriptPath}`, output: '', code: -1 });
      return;
    }

    const argsArray = args ? args.split(/\s+/).filter(Boolean) : [];
    let pythonCmd = 'python';

    // Windows 下尝试 python3 -> python
    if (process.platform === 'win32') {
      pythonCmd = 'python';
    }

    const proc = spawn(pythonCmd, [scriptPath, ...argsArray], {
      cwd: path.dirname(scriptPath),
      env: { ...process.env },
      shell: true
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;
      if (onOutput) onOutput(text, 'stdout');
    });

    proc.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;
      if (onOutput) onOutput(text, 'stderr');
    });

    proc.on('close', (code) => {
      resolve({
        success: code === 0,
        output: stdout,
        error: stderr,
        code: code
      });
    });

    proc.on('error', (err) => {
      const msg = `启动失败: ${err.message}\n请确认已安装 Python 并添加到 PATH`;
      if (onOutput) onOutput(msg, 'stderr');
      resolve({ success: false, output: stdout, error: msg, code: -1 });
    });

    // 超时保护 5 分钟
    setTimeout(() => {
      if (!proc.killed) {
        proc.kill();
        const msg = '脚本执行超时 (5分钟)，已终止';
        if (onOutput) onOutput(msg, 'stderr');
        resolve({ success: false, output: stdout, error: msg, code: -1 });
      }
    }, 5 * 60 * 1000);
  });
}

module.exports = { runPythonScript };
