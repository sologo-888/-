// UI 截图验证：登录 → 商家端各页 → 骑手取货流程 → 运营端
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const EXE = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:3001';
const DEMO_PW = process.env.UW_DEMO_PASSWORD || '123456';
const OUT = path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, headless: true });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  const shot = async (name, fullPage = true) => {
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(OUT, name + '.png'), fullPage });
    console.log('shot', name);
  };

  // 1. 登录页
  await page.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await shot('01-login');

  // 2. 店主登录 → 工作台
  await page.fill('.login-form input[type="password"]', DEMO_PW);
  await page.click('button.btn.primary.block');
  await page.waitForURL('**/merchant', { timeout: 10000 });
  await page.waitForLoadState('networkidle');
  await shot('02-dashboard');

  // 3. 模拟美团推单，然后接单 → 分配 → 拣货 → 打包 → 上架
  await page.click('text=模拟美团闪购推单');
  await page.waitForTimeout(1200);
  for (const label of ['接单', '分配货位', '开始拣货', '打包完成', '上架货位']) {
    const btn = page.locator('.alert-line button.btn.primary', { hasText: label }).first();
    if (await btn.count()) {
      await btn.click();
      await page.waitForTimeout(900);
    } else {
      console.log('  (跳过按钮)', label);
    }
  }
  await shot('03-dashboard-after-flow');

  // 4. 订单页
  await page.click('a[href="/merchant/orders"]');
  await page.waitForURL('**/merchant/orders');
  await page.waitForLoadState('networkidle');
  await shot('04-orders');

  // 5. 订单详情（第一条）
  await page.locator('table.table tbody tr a').first().click();
  await page.waitForURL('**/merchant/orders/*');
  await page.waitForLoadState('networkidle');
  await shot('05-order-detail');

  // 6. 货位与库存
  await page.click('a[href="/merchant/slots"]');
  await page.waitForURL('**/merchant/slots');
  await page.waitForLoadState('networkidle');
  await shot('06-slots');

  // 6b. 商品管理（新增/编辑/批量导入）
  await page.click('a[href="/merchant/products"]');
  await page.waitForURL('**/merchant/products');
  await page.waitForLoadState('networkidle');
  await shot('06b-products');

  // 7. 钱包与打赏
  await page.click('a[href="/merchant/wallet"]');
  await page.waitForURL('**/merchant/wallet');
  await page.waitForLoadState('networkidle');
  await shot('07-wallet');

  // 8. 设备与告警
  await page.click('a[href="/merchant/devices"]');
  await page.waitForURL('**/merchant/devices');
  await page.waitForLoadState('networkidle');
  await shot('08-devices');

  // 9. 骑手取货（手机视口）：种子待取订单尾号 3721
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  const m = await mctx.newPage();
  m.on('console', (msg) => { if (msg.type() === 'error') errors.push('[rider console] ' + msg.text()); });
  m.on('pageerror', (e) => errors.push('[rider pageerror] ' + e.message));
  await m.goto(BASE + '/rider/DOOR-8F3K2A', { waitUntil: 'networkidle' });
  await m.waitForTimeout(500);
  await m.screenshot({ path: path.join(OUT, '09-rider-tail.png'), fullPage: true });
  await m.fill('input.tail-input', '3721');
  await m.click('button:has-text("核验并开门")');
  await m.waitForTimeout(900);
  await m.screenshot({ path: path.join(OUT, '10-rider-guide.png'), fullPage: true });
  // 逐位确认取货
  for (let i = 0; i < 4; i++) {
    const b = m.locator('button:has-text("确认取货")').first();
    if (await b.count()) { await b.click(); await m.waitForTimeout(800); } else break;
  }
  await m.waitForTimeout(600);
  await m.screenshot({ path: path.join(OUT, '11-rider-done.png'), fullPage: true });
  // 领取打赏
  const claimBtn = m.locator('button:has-text("领取到微信零钱")');
  if (await claimBtn.count()) { await claimBtn.click(); await m.waitForTimeout(800); }
  await m.screenshot({ path: path.join(OUT, '12-rider-claimed.png'), fullPage: true });
  await mctx.close();

  // 10. 运营端
  const octx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const o = await octx.newPage();
  o.on('console', (msg) => { if (msg.type() === 'error') errors.push('[ops console] ' + msg.text()); });
  o.on('pageerror', (e) => errors.push('[ops pageerror] ' + e.message));
  await o.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await o.click('button:has-text("平台运营")');
  await o.fill('.login-form input[type="password"]', DEMO_PW);
  await o.click('button.btn.primary.block');
  await o.waitForURL('**/ops', { timeout: 10000 });
  await o.waitForLoadState('networkidle');
  await o.waitForTimeout(600);
  await o.screenshot({ path: path.join(OUT, '13-ops-overview.png'), fullPage: true });
  await o.click('.tab:has-text("打赏与对账")');
  await o.waitForTimeout(700);
  await o.screenshot({ path: path.join(OUT, '14-ops-finance.png'), fullPage: true });
  await o.click('.tab:has-text("设备与远程开门")');
  await o.waitForTimeout(700);
  await o.screenshot({ path: path.join(OUT, '15-ops-devices.png'), fullPage: true });
  await octx.close();

  console.log('\nERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
  await browser.close();
})().catch((e) => { console.error('E2E FAILED', e); process.exit(1); });
