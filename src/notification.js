const http = require('http');
const https = require('https');
const { URL } = require('url');

/**
 * 通过 wxmsg API 发送微信消息
 * GET /send?openid=xxx&title=xxx&msg=xxx
 *
 * @param {string} openid  用户微信 openid
 * @param {string} title   消息标题
 * @param {string} msg     消息正文
 * @param {string} baseUrl 推送服务地址
 * @returns {Promise<{success, body}>}
 */
function sendWxMessage(openid, title, msg, baseUrl) {
  return new Promise((resolve) => {
    if (!openid) {
      resolve({ success: false, body: '未配置 openid' });
      return;
    }

    const url = new URL(baseUrl);
    url.searchParams.set('openid', openid);
    url.searchParams.set('title', title);
    url.searchParams.set('msg', msg);

    const lib = url.protocol === 'https:' ? https : http;

    const req = lib.get(url.toString(), {
      headers: {
        'User-Agent': 'WorkAssistant/1.0'
      }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        resolve({
          success: res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode,
          body: data
        });
      });
    });

    req.on('error', (err) => {
      resolve({ success: false, body: err.message });
    });

    req.setTimeout(10000, () => {
      req.destroy();
      resolve({ success: false, body: '请求超时' });
    });
  });
}

/**
 * 发送计划提醒
 * @param {object} plan  计划对象 { title, start_at, end_at, plan_date, description }
 * @param {string} openid
 * @param {string} baseUrl
 * @returns {Promise<{success, body}>}
 */
function sendPlanReminder(plan, openid, baseUrl) {
  const title = '⏰ 任务即将结束';

  const timeText = (value) => {
    const s = String(value || '');
    const date = s.slice(0, 10);
    const clock = s.slice(11, 16);
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (date === todayStr) return clock;
    const [, m, d] = date.split('-');
    return `${parseInt(m, 10)}/${parseInt(d, 10)} ${clock}`;
  };

  let msg = `「${plan.title}」`;
  if (plan.start_at) msg += `\n开始: ${timeText(plan.start_at)}`;
  if (plan.end_at)   msg += `\n结束: ${timeText(plan.end_at)}`;
  if (plan.description) msg += `\n${plan.description}`;

  return sendWxMessage(openid, title, msg, baseUrl);
}

module.exports = { sendWxMessage, sendPlanReminder };
