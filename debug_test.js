const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const STATE_FILE = path.join(__dirname, 'xhs_state.json');
const CREATOR_URL = 'https://creator.xiaohongshu.com';

async function test() {
  // Check state file
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
  console.log('State cookies:', state.cookies.length);
  console.log('First cookie:', state.cookies[0]?.name, state.cookies[0]?.domain);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: STATE_FILE });
  const page = await context.newPage();

  console.log('\n1. Test basic connectivity...');
  const resp = await page.goto('https://creator.xiaohongshu.com/publish/publish?from=homepage&target=image', { 
    waitUntil: 'domcontentloaded', timeout: 15000 
  }).catch(e => ({ status: () => 'ERROR: ' + e.message.substring(0, 50) }));
  console.log('Response status:', resp.status());
  console.log('Final URL:', page.url());

  await browser.close();
}

test().catch(e => console.error('Error:', e));
