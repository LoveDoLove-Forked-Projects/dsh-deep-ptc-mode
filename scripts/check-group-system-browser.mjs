// Optional browser exercise of the isolated RC host used by check-group-system.mjs.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function authorize(url,propose) {
  const { chromium } = await import(pathToFileURL(path.resolve(process.env.GS_BROWSER_MODULE)).href);
  const browser = await chromium.launch({ executablePath:process.env.GS_CHROME, headless:true,
    args:['--disable-background-networking','--disable-extensions'] });
  const page = await browser.newPage({viewport:{width:1360,height:940},locale:'zh-CN'});
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror',e => errors.push(e.message));
  const picture = async name => {
    if (process.env.GS_IMAGES) await page.screenshot({path:path.join(process.env.GS_IMAGES, name + '.png')});
  };
  try {
    await page.route('**/*',r=>r.request().url().startsWith(new URL(url).origin + '/') ? r.continue() : r.abort());
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
    const first = page.getByRole('button',{name:/^(继续|Continue)$/u}).first();
    await Promise.race([first.waitFor({timeout:9000}),page.getByText('System Trial',{exact:true}).first().waitFor({timeout:9000})]).catch(()=>{});
    if (await first.isVisible() && await first.isEnabled()) await first.click({timeout:1500}).catch(()=>{});
    await page.waitForTimeout(800);
    for(let i=0;i<5;i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      const pop = page.locator('[role=dialog]:visible,[role=presentation]:visible').last();
      if (!await pop.count()) break;
      const button = pop.getByRole('button',{name:/^(继续|稍后|我知道了|跳过|稍后再说|关闭|完成|暂不|Not now|Skip|Close|Got it)$/u}).first();
      if(await button.isVisible() && await button.isEnabled()) await button.click({timeout:1200}).catch(()=>{});
    }
    const sessionTab = page.getByText('System Trial',{exact:true}).first();
    await sessionTab.click({timeout:15000});
    await page.waitForTimeout(1200);
    const openTab = async pattern => {
      const tab = page.getByText(pattern).first();
      if (!await tab.isVisible()) {
        const more = page.locator('[data-conversation-tabs]').first().locator('..').locator('button[aria-haspopup="menu"]').first();
        await more.click();
      }
      await tab.click();
    };
    const card = page.locator('[data-dpt-authorization="plan"]:visible');
    assert.equal(await card.count(),0);
    await propose();
    await card.waitFor({timeout:12000});
    assert.match(await card.innerText(),/Codex/u);
    await page.waitForTimeout(350);
    await picture('approval-chat');
    await card.getByRole('button',{name:/^(稍后处理|Later)$/u}).click();
    await openTab(/^Codex (对话|chat)$/iu);
    await page.locator('[data-dpt-group-chat="codex"]').waitFor();
    await card.getByRole('button',{name:/^(查看请求|Review request)$/u}).click();
    await page.mouse.move(5,5);
    await page.waitForTimeout(450);
    await picture('approval-leader');
    await card.getByRole('button',{name:/^(拒绝|Decline)$/u}).click();
    await card.waitFor({state:'hidden'});
    // Simulate a new proposal after the tester explicitly asks the Leader to replan.
    await propose();
    await card.waitFor();
    assert.match(await card.innerText(), /v2/u);
    assert.equal(await card.getByRole('button',{name:/^(授权此计划|Authorize plan)$/u}).count(),1);
    console.log('PASS rejecting in the Leader tab does not dispatch; a new revision reopens automatically');
    await openTab(/^(对话|Chat)$/u);
    await page.setViewportSize({width:375,height:870});
    await page.waitForTimeout(650);
    await card.waitFor();
    await picture('approval-mobile');
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await card.getByRole('button',{name:/^(授权此计划|Authorize plan)$/u}).click();
    await card.waitFor({state:'hidden'});
    console.log('PASS inline approval in chat, later on Leader tab, 375px authorization without visiting team progress');
    await page.setViewportSize({width:1360,height:940});
    await page.waitForTimeout(400);
    await openTab(/^(团队进度|Team progress)$/u);
    const panel = page.locator('[data-dpt-team] .dpt-gs').first();
    await panel.waitFor();
    await panel.scrollIntoViewIfNeeded();
    await page.mouse.move(8,8);
    await page.waitForTimeout(550);
    const width = await panel.evaluate(el=> el.scrollWidth - el.clientWidth);
    assert.ok(width <= 1);
    await panel.getByText(/^(撤销自动执行|Revoke automation)$/u).waitFor();
    await panel.getByText(/^(回合结束|Turn ended)$/u).first().waitFor();
    await panel.getByText(/^(回合结束|Turn ended)$/u).nth(2).waitFor({timeout:12000});
    await page.waitForTimeout(500);
    await picture('running');
    await page.setViewportSize({width:375,height:870});
    await page.waitForTimeout(500);
    await panel.evaluate(el => el.scrollIntoView({block:'start'}));
    await page.waitForTimeout(250);
    await picture('mobile');
    const narrow = await panel.evaluate(el=>({diff:el.scrollWidth-el.clientWidth,width:el.clientWidth}));
    assert.ok(narrow.width > 0 && narrow.diff <= 1,JSON.stringify(narrow));
    assert.deepEqual(errors,[]);
    console.log('PASS real Web UI authorization, status updates, desktop and 375px layout');
  } catch (e) {
    await picture('browser-failure');
    console.log('Browser checks failed',errors.map(x=>x.slice(0,140)), (await page.locator('body').innerText()).slice(-420));
    throw e;
  } finally { await browser.close(); }
}
