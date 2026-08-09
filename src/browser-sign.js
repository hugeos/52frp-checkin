// 52frp 签到（Cloudflare Browser Rendering 方案 - puppeteer）
// 52frp 校验 TLS 指纹：纯 API（Node/Worker fetch）的 TLS 指纹不是 Chrome，被服务端拒绝（400 签到失败）
// Browser Rendering 在 Worker 内运行真实 Chromium（Chrome TLS 指纹），可正常签到
// 免费计划每天 10 分钟浏览器时间，单次签到约 30~60 秒，绰绰有余
// 注意：必须用 puppeteer 原生 API（page.$$ / page.$ / elementHandle），不要用 Playwright 风格选择器

import puppeteer from '@cloudflare/puppeteer';

const URL = 'https://www.52frp.com/user/';

// puppeteer 版 sleep
function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 按文本找按钮并点击
async function clickButtonByText(page, text) {
  const btns = await page.$$('button');
  for (const b of btns) {
    const t = await b.evaluate((el) => (el.textContent || '').trim());
    if (t.includes(text)) {
      await b.click({ force: true }).catch(() => {});
      return true;
    }
  }
  return false;
}

// 拖拽滑块（真实轨迹模拟，登录页必过）
async function dragSlider(page) {
  // 用 evaluate 找包含"按住滑块"的容器（不依赖 ::-p-text 伪选择器）
  const box = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const t = node.textContent || '';
      if (t.includes('按住滑块') || t.includes('滑动滑块') || t.includes('拖动滑块') || t.includes('滑动验证')) {
        let p = node.parentElement;
        for (let i = 0; i < 8; i++) {
          if (!p) break;
          const r = p.getBoundingClientRect();
          if (r.width > 200 && r.height < 80) return { x: r.x, y: r.y, width: r.width, height: r.height };
          p = p.parentElement;
        }
      }
    }
    return null;
  });
  if (!box) throw new Error('滑块容器定位失败');
  const sx = box.x + box.width * 0.05;
  const sy = box.y + box.height / 2;
  const tx = box.x + box.width * 0.95;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 40; i++) {
    await page.mouse.move(sx + ((tx - sx) * i) / 40, sy + (Math.random() - 0.5) * 3);
    await wait(40 + Math.random() * 80);
  }
  await page.mouse.up();
  await wait(1500);
}

/**
 * 用真实浏览器完成 52frp 签到
 * @param {*} env - 需含 MYBROWSER binding、FRP_USERNAME、FRP_PASSWORD
 * @returns {Promise<{status:'success'|'already_signed'|'error', message:string}>}
 */
export async function browserSign52(env) {
  const u = env.FRP_USERNAME;
  const p = env.FRP_PASSWORD;
  if (!u || !p) throw new Error('缺少 FRP_USERNAME / FRP_PASSWORD');

  let browser;
  try {
    browser = await puppeteer.launch(env.MYBROWSER);
    const page = await browser.newPage();

    // 1. 打开登录页
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
    await wait(2500);

    // 2. 填账号密码
    await page.waitForSelector('input', { timeout: 10000 });
    const inputs = await page.$$('input');
    if (inputs.length < 2) return { status: 'error', message: '登录表单输入框不足' };
    await inputs[0].type(u);
    await inputs[1].type(p);
    await wait(500);

    // 3. 拖滑块
    await dragSlider(page);

    // 4. 点登录
    const ok = await clickButtonByText(page, '登录');
    if (!ok) return { status: 'error', message: '未找到登录按钮' };
    await wait(6000);
    if (page.url().includes('auth/login')) {
      return { status: 'error', message: '登录失败（可能滑块未过）' };
    }

    // 5. 关公告弹窗（会拦截签到按钮点击）
    await wait(2000);
    await clickButtonByText(page, '知道了').catch(() => {});
    await clickButtonByText(page, '关闭').catch(() => {});
    await wait(1500);

    // 6. 点签到
    const signed = await clickButtonByText(page, '签到');
    if (!signed) {
      return { status: 'error', message: '未找到签到按钮（可能今日已签或页面异常）' };
    }
    await wait(5000);

    // 7. 复查服务端（通过页面内 fetch，带登录 cookie）
    const after = await page.evaluate(async ({ u, p }) => {
      const r = await fetch('https://www.52frp.com/api/user/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }),
      });
      const lj = await r.json();
      const t = lj?.data?.token || lj?.token || '';
      if (!t) return { signed: null, total: null };
      const r2 = await fetch('https://www.52frp.com/api/user/sign/info', {
        headers: { Authorization: `Bearer ${t}` },
      });
      const si = await r2.json();
      return { signed: si?.data?.signed_today, total: si?.data?.total_sign_days };
    }, { u, p });

    if (after.signed === true) {
      return { status: 'success', message: `52frp 签到成功！累计 ${after.total} 天` };
    }
    return { status: 'error', message: '已点击签到但服务端复查未签上，请人工确认' };
  } catch (e) {
    return { status: 'error', message: `浏览器签到异常: ${e.message}` };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
