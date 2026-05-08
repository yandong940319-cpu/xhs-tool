const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const STATE_FILE = path.join(__dirname, 'xhs_state.json');
const CREATOR_URL = 'https://creator.xiaohongshu.com';
const DEBUG_DIR = path.join(__dirname, 'debug');
const COVER_IMAGE = path.join(__dirname, 'cover.png');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
  } catch (e) {}
  return null;
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function hasValidState() {
  const state = loadState();
  if (!state || !state.cookies || !state.cookies.length) return false;
  const now = Math.floor(Date.now() / 1000);
  return state.cookies.some(c =>
    c.expires === undefined || c.expires === null || c.expires === -1 || c.expires > now
  );
}

async function takeDebugScreenshot(page, name) {
  try {
    if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG_DIR, `${name}.png`), fullPage: false });
  } catch (e) {}
}

async function generateCoverImage(title, keywords) {
  const kw = Array.isArray(keywords) && keywords.length ? keywords.join(' · ') : title.substring(0, 20).replace(/[<>&]/g, '');
  const gradients = [
    ['#ff6b6b','#ee5a24'],['#667eea','#764ba2'],['#f093fb','#f5576c'],
    ['#4facfe','#00f2fe'],['#43e97b','#38f9d7'],['#fa709a','#fee140'],
    ['#a18cd1','#fbc2eb'],['#fccb90','#d57eeb'],
  ];
  let idx = 0;
  for (let i = 0; i < kw.length; i++) idx = (idx + kw.charCodeAt(i) * 7) % gradients.length;
  const [c1, c2] = gradients[idx];
  const svg = `
    <svg width="400" height="400" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" style="stop-color:${c1}"/>
          <stop offset="100%" style="stop-color:${c2}"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#g)"/>
      <text x="200" y="200" text-anchor="middle" font-size="28" fill="rgba(255,255,255,.9)" font-family="sans-serif" font-weight="700">
        ${kw.substring(0, 15).replace(/[<>&]/g, '')}
      </text>
      <text x="200" y="240" text-anchor="middle" font-size="16" fill="rgba(255,255,255,.6)" font-family="sans-serif">
        小红书笔记
      </text>
    </svg>
  `;
  await sharp(Buffer.from(svg)).png().toFile(COVER_IMAGE);
  return COVER_IMAGE;
}

async function login(onLog) {
  const log = (msg) => { console.log('[Publish] ' + msg); if (onLog) onLog(msg); };
  log('正在启动浏览器...');
  const browser = await chromium.launch({ headless: false, args: ['--disable-blink-features=AutomationControlled'] });
  const state = loadState();
  const context = state ? await browser.newContext({ storageState: STATE_FILE }) : await browser.newContext();
  const page = await context.newPage();
  log('正在打开小红书创作者平台...');
  await page.goto(CREATOR_URL + '/login', { waitUntil: 'networkidle' });
  log('请在打开的浏览器窗口中扫码登录...');
  try {
    await page.waitForURL((url) => url.hostname === 'creator.xiaohongshu.com' && !url.pathname.includes('/login'), { timeout: 120000 });
    log('✅ 登录成功！正在保存状态...');
  } catch (e) {
    log('⏱️ 登录超时');
    await browser.close();
    return { success: false, error: 'LOGIN_TIMEOUT' };
  }
  const newState = await context.storageState();
  saveState(newState);
  await browser.close();
  log('✅ 登录状态已保存');
  return { success: true };
}

async function publishNote({ title, content, tags, keywords, coverStyle, onLog } = {}) {
  const log = (msg) => { console.log('[Publish] ' + msg); if (onLog) onLog(msg); };
  log('开始发布流程...');

  if (!hasValidState()) {
    log('❌ 未登录');
    return { success: false, error: 'NOT_LOGGED_IN' };
  }

  // 生成封面图
  log('正在生成封面图...');
  try {
    await generateCoverImage(title, keywords);
    log('✅ 封面图已生成: ' + COVER_IMAGE);
  } catch (e) {
    log('⚠️ 封面图生成失败: ' + e.message);
    return { success: false, error: 'COVER_GEN_FAILED' };
  }

  log('正在启动浏览器...');
  const browser = await chromium.launch({ headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  const context = await browser.newContext({ storageState: STATE_FILE });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  try {
    // 进入发布页（图文模式），失败则重试
    log('正在进入发布页面...');
    let loaded = false;
    for (let retryPage = 0; retryPage < 3; retryPage++) {
      try {
        await page.goto(CREATOR_URL + '/publish/publish?from=homepage&target=image', { waitUntil: 'domcontentloaded', timeout: 20000 });
        loaded = true;
        break;
      } catch (e) {
        log(`  ⚠️ 第${retryPage+1}次加载失败: ${e.message.substring(0, 40)}`);
        if (retryPage < 2) await page.waitForTimeout(2000);
      }
    }
    if (!loaded) throw new Error('页面加载失败(3次重试)');
    
    // 每 1 秒记录一次 URL，持续 5 秒
    for (let u = 0; u < 5; u++) {
      await page.waitForTimeout(1000);
      log('⏳ URL[' + (u+1) + 's]: ' + page.url());
    }

    if (page.url().includes('/login')) {
      log('❌ 登录已过期');
      if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
      await browser.close();
      return { success: false, error: 'SESSION_EXPIRED' };
    }
    
    // 记录最终 URL（看是否被重定向）
    const finalUrl = page.url();
    log('✅ 已进入页面');
    log('📋 URL: ' + finalUrl);
    if (finalUrl.includes('target=video')) log('⚠️ 页面被重定向到视频模式!');
    else if (finalUrl.includes('target=image')) log('ℹ️ 保持在图文模式');
    
    // 等待内容渲染
    for (let wait = 0; wait < 15; wait++) {
      const hasContent = await page.evaluate(() => {
        const text = document.body ? document.body.innerText.trim() : '';
        const htmlLen = document.body ? document.body.innerHTML.length : 0;
        return { hasText: text.length > 0, text: text.substring(0, 200), htmlLen };
      });
      if (hasContent.hasText) {
        log('✅ 页面已渲染 (body=' + hasContent.htmlLen + 'b): ' + hasContent.text.replace(/\n/g, ' | '));
        break;
      }
      await page.waitForTimeout(1000);
      if (wait === 9) log('⚠️ 页面渲染超时(10s)，文字: ' + hasContent.text.replace(/\n/g, ' '));
    }

    // ── 上传封面图：轮询找文件输入框 ──
    log('正在上传封面图...');
    
    // 延时试几次，给 Vue 切换模式的时间
    let uploaded = false;
    for (let retry = 0; retry < 10; retry++) {
      // 尝试多种选择器找文件输入框
      const selectors = [
        'input.upload-input[type="file"]',
        'input[type="file"][accept*="jpg"]',
        'input[type="file"][accept*="png"]',
        'input.upload-input',
      ];
      
      for (const sel of selectors) {
        const el = page.locator(sel).first();
        const count = await el.count();
        if (count > 0) {
          log('✅ 找到文件输入框: ' + sel);
          try {
            await el.setInputFiles(COVER_IMAGE);
            log('✅ 图片已选择');
            uploaded = true;
            break;
          } catch (e) {
            log('⚠️ 设置文件失败: ' + e.message.substring(0, 60));
          }
        }
      }
      if (uploaded) break;
      
      // 没找到，试试直接点上传图片按钮
      const btn = page.locator('button.upload-button').first();
      if (await btn.count() > 0) {
        log('🔍 找到上传按钮，点击触发...');
        const fcp = page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null);
        await btn.click({ timeout: 5000 });
        const fc = await fcp;
        if (fc) {
          await fc.setFiles(COVER_IMAGE);
          log('✅ 通过 filechooser 上传');
          uploaded = true;
          break;
        }
      }
      
      await page.waitForTimeout(2000);
      log(`  ⏳ 重试 ${retry+1}/10...`);
    }
    
    if (uploaded) {
      log('等待上传完成...');
      await page.waitForTimeout(5000);
      // 检查编辑器是否出现，确认上传成功
      const editorCheck = await page.locator('input.d-text[placeholder*="标题"]').count();
      if (editorCheck > 0) log('✅ 图片上传完成');
      else log('⚠️ 图片可能还在上传中');
    } else {
      log('⚠️ 所有方式上传失败');
    }

    // 等待编辑器出现（最多等 30 秒）
    log('等待编辑器渲染...');
    for (let w = 0; w < 15; w++) {
      const titleCount = await page.locator('input.d-text[placeholder*="标题"]').count();
      if (titleCount > 0) {
        log(`✅ 编辑器已渲染 (${w*2}s)`);
        break;
      }
      await page.waitForTimeout(2000);
      if (w > 0 && w % 3 === 0) log(`  ⏳ 等待编辑器... (${w*2}s)`);
    }

    await takeDebugScreenshot(page, '01_after_upload');

    // 等待编辑器出现
    log('等待编辑器加载...');
    await page.waitForTimeout(3000);

    // 检查页面文本
    const pageText = await page.evaluate(() => document.body.innerText.substring(0, 600));
    log('📋 页面文本: ' + pageText.replace(/\n/g, ' | ').substring(0, 300));

    // 探索所有可编辑元素
    const editorElements = await page.evaluate(() => {
      const results = [];
      // 所有 contenteditable
      document.querySelectorAll('[contenteditable]').forEach(el => {
        results.push({
          type: 'contenteditable',
          id: el.id,
          className: el.className.substring(0, 80),
          placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '',
          textLength: (el.textContent || '').length,
          rect: JSON.stringify({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }),
        });
      });
      // 所有 input（排除 file/hidden）
      document.querySelectorAll('input:not([type="file"]):not([type="hidden"])').forEach(el => {
        results.push({
          type: 'input:' + (el.type || 'text'),
          id: el.id,
          placeholder: el.placeholder || '',
          className: el.className.substring(0, 80),
          rect: JSON.stringify({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }),
        });
      });
      // 所有 textarea
      document.querySelectorAll('textarea').forEach(el => {
        results.push({
          type: 'textarea',
          id: el.id,
          placeholder: el.placeholder || '',
          className: el.className.substring(0, 80),
          rect: JSON.stringify({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }),
        });
      });
      // 所有带 class*="editor" 或 class*="text" 的 div
      document.querySelectorAll('div[class*="editor"], div[class*="text"], div[class*="content"]').forEach(el => {
        if (el.querySelector('[contenteditable], input, textarea')) return; // 跳过已包含的
        results.push({
          type: 'div',
          className: el.className.substring(0, 80),
          text: (el.textContent || '').substring(0, 30),
          rect: JSON.stringify({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }),
        });
      });
      return results;
    });
    log('📋 编辑器元素 (' + editorElements.length + '):');
    // 保存到文件
    fs.writeFileSync(path.join(DEBUG_DIR, 'editor_dump.json'), JSON.stringify(editorElements, null, 2));
    log('📋 编辑器结构已保存到 debug/editor_dump.json');
    editorElements.forEach(e => log('  ' + JSON.stringify(e)));

    // 查找标题输入框和正文编辑器
    log('正在填写标题和正文...');
    let titleFilled = false;
    let contentFilled = false;

    // 标题：input.d-text 带 placeholder "填写标题会有更多赞哦"
    const titleInput = page.locator('input.d-text[placeholder*="标题"]').first();
    const titleCount = await titleInput.count();
    log('标题input count: ' + titleCount);
    if (titleCount > 0) {
      await titleInput.fill(title);
      titleFilled = true;
      log('✅ 标题已填写');
    }

    // 正文：contenteditable.tiptap.ProseMirror
    const contentEditor = page.locator('.tiptap.ProseMirror').first();
    const contentCount = await contentEditor.count();
    log('正文contenteditable count: ' + contentCount);
    if (contentCount > 0) {
      await contentEditor.fill(content);
      contentFilled = true;
      log('✅ 正文已填写');
    }

    if (!titleFilled) log('⚠️ 标题未填写');
    if (!contentFilled) log('⚠️ 正文未填写');

    await takeDebugScreenshot(page, '02_content_filled');

    // 查找「下一步」按钮
    log('正在查找「下一步」...');
    const nextSelectors = [
      'button:has-text("下一步")',
      'span:has-text("下一步")',
      'div:has-text("下一步")',
      '[class*="next"]:has-text("下一步")',
    ];
    let nextClicked = false;
    for (const sel of nextSelectors) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 1500 })) {
          log('  🔍 找到: ' + sel);
          await el.click({ timeout: 5000 });
          nextClicked = true;
          log('✅ 已点击「下一步」');
          await page.waitForTimeout(3000);
          break;
        }
      } catch (_) {}
    }
    if (!nextClicked) log('⚠️ 未找到「下一步」');

    await takeDebugScreenshot(page, '03_after_next');

    // 查找「发布」按钮
    log('正在查找「发布」...');
    const publishSelectors = [
      'button:has-text("发布")',
      'span:has-text("发布")',
      'div:has-text("发布")',
      '[class*="submit"] button',
      'button[class*="publish"]',
      '.d-button-content:has-text("发布")',
    ];
    let publishClicked = false;
    for (const sel of publishSelectors) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 1500 })) {
          log('  🔍 找到: ' + sel);
          await el.click({ timeout: 5000 });
          publishClicked = true;
          log('✅ 已点击「发布」');
          break;
        }
      } catch (_) {}
    }
    if (!publishClicked) {
      // 兜底：JS 原生点击
      log('尝试 JS 原生点击发布...');
      publishClicked = await page.evaluate(() => {
        const all = document.querySelectorAll('*');
        for (const el of all) {
          if (el.textContent && el.textContent.trim() === '发布' && el.offsetParent !== null) {
            el.click();
            return true;
          }
        }
        return false;
      });
      if (publishClicked) log('✅ JS 点击发布');
    }
    if (!publishClicked) log('⚠️ 未找到「发布」');

    // 发布后等待并检查结果
    if (publishClicked) {
      log('等待发布结果...');
      await page.waitForTimeout(5000);
      
      // 检查页面是否有错误提示
      const errorText = await page.evaluate(() => {
        const text = document.body ? document.body.innerText : '';
        // 常见的发布错误提示
        const errors = ['发布失败', '请重试', '错误', '网络异常', '请检查', '不能为空', '需上传'];
        for (const e of errors) {
          if (text.includes(e)) return e + ': ' + text.substring(Math.max(0, text.indexOf(e)), Math.min(text.length, text.indexOf(e) + 100));
        }
        return '';
      });
      if (errorText) log('⚠️ 页面有错误提示: ' + errorText);
      
      // 检查是否有确认弹窗
      const confirmBtn = page.locator('button:has-text("确认"), button:has-text("确定"), button:has-text("继续")').first();
      if (await confirmBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        log('检测到确认弹窗，点击确认...');
        await confirmBtn.click({ timeout: 5000 });
        await page.waitForTimeout(3000);
      }
    }

    await takeDebugScreenshot(page, '04_final_state');

    // 捕获笔记链接
    let noteUrl = '';
    if (publishClicked) {
      log('正在获取笔记链接...');
      // 等待页面跳转或成功弹窗
      await page.waitForTimeout(3000);

      // 尝试获取当前 URL（发布后可能跳转到笔记页）
      const currentUrl = page.url();
      log('📋 当前URL: ' + currentUrl);

      // 判断是否跳转到笔记页
      if (currentUrl.includes('/explore/') || currentUrl.includes('/note/')) {
        noteUrl = currentUrl;
        log('✅ 笔记链接: ' + noteUrl);
      } else {
        // 没有跳转，检查页面上的成功提示和链接
        const noteLink = await page.evaluate(() => {
          // 查找页面上的笔记链接
          const links = document.querySelectorAll('a[href*="explore"], a[href*="note"], a[href*="xhscdn"]');
          for (const link of links) {
            const href = link.href || '';
            if (href.includes('/explore/') || href.includes('/note/')) return href;
          }
          // 查找页面上所有可能包含链接的文本
          const text = document.body ? document.body.innerText : '';
          const urlMatch = text.match(/xiaohongshu\.com\/explore\/[a-zA-Z0-9]+/);
          return urlMatch ? 'https://www.' + urlMatch[0] : '';
        });
        if (noteLink) {
          noteUrl = noteLink;
          log('✅ 页面找到笔记链接: ' + noteUrl);
        } else {
          log('⚠️ 未找到笔记链接');
        }
      }
    }

    // 刷新状态
    saveState(await context.storageState());
    await browser.close();

    return {
      success: publishClicked,
      message: publishClicked ? '发布成功！' : '未完成发布，请查看日志',
      noteUrl: noteUrl || undefined,
    };

  } catch (e) {
    log('❌ 发布失败: ' + e.message);
    // 保存错误详情到文件
    const errorDetail = await page.evaluate(() => {
      return {
        url: window.location.href,
        bodyLen: document.body ? document.body.innerHTML.length : 0,
        text: document.body ? document.body.innerText.substring(0, 500) : '',
      };
    }).catch(() => ({ url: 'UNKNOWN', bodyLen: 0, text: 'page.evaluate failed' }));
    const errMsg = `Error: ${e.message}\nURL: ${errorDetail.url}\nBodyLen: ${errorDetail.bodyLen}\nText: ${errorDetail.text}`;
    fs.writeFileSync(path.join(DEBUG_DIR, 'last_error.txt'), errMsg);
    log('📋 错误详情已保存: ' + errMsg.substring(0, 200));
    await takeDebugScreenshot(page, '99_error');
    await browser.close();
    return { success: false, error: 'PUBLISH_FAILED', message: e.message };
  }
}

module.exports = { login, publishNote, hasValidState };
