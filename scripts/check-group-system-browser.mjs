// Optional browser exercise of the isolated RC host used by check-group-system.mjs.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function authorize(url,propose,{native=false}={}) {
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
    // The initial workspace can render before the preview dialog on a cold start.
    if (await first.isVisible() && await first.isEnabled()) await first.click({ timeout: 5000 }).catch(()=>{});
    for(let i=0;i<5;i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      const pop = page.locator('[role=dialog]:visible,[role=presentation]:visible').last();
      if (!await pop.count()) break;
      const button = pop.getByRole('button',{name:/^(继续|稍后|我知道了|跳过|稍后再说|关闭|完成|暂不|Not now|Skip|Close|Got it)$/u}).first();
      if(await button.isVisible() && await button.isEnabled()) await button.click({timeout:1200}).catch(()=>{});
    }
    const sessionTab = page.getByText('System Trial',{exact:true}).first();
    await sessionTab.waitFor({timeout:20000});
    if (await first.isVisible() && await first.isEnabled()) await first.click({timeout:5000}).catch(()=>{});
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
    if(native) {
      await openTab(/^(特点卡片|Project cards)$/u);
      const files=page.locator('.dpt-transfer:visible').first();
      await files.locator('summary').first().click();
      const markdown='<!-- deep-ptc:project-cards v1 next=R2,F1,Q1 -->\n# Project cards\n\n## 工作区规范\n<!-- card id=guide kind=setting category=workflow rev=1 updated=- -->\n\n- **R1** 项目记录按工作区隔离\n';
      await files.locator('input[type=file]').setInputFiles({name:'PROJECT-CARDS.md',mimeType:'text/markdown',buffer:Buffer.from(markdown)});
      await files.getByRole('button',{name:/^(合并导入|Merge)$/u}).click();
      const exported=page.waitForEvent('download',{timeout:9000});
      await files.getByRole('button',{name:/^(导出 Markdown|Export Markdown)$/u}).click();
      const file=await exported;
      const {readFile}=await import('node:fs/promises');
      assert.equal(await readFile(await file.path(),'utf8'),markdown);
      await page.getByText('项目记录按工作区隔离',{exact:true}).first().waitFor();
      await page.mouse.move(10,10);await page.waitForTimeout(700);
      await picture('project-cards');
      await openTab(/^(对话|Chat)$/u);
      console.log('PASS workspace Markdown preview, import and exact browser export');
    }
    const picker = page.getByText(/^(请选择模型|Select model)$/iu).first();
    await picker.click();
    const nativeOption=page.getByText(process.argv.includes('--opencode') ? 'OpenCode · Offline' : 'Offline Main',{exact:true}).first();
    await nativeOption.waitFor({timeout:16000});
    await picture('official-picker');
    if(native)await nativeOption.click();
    await page.keyboard.press('Escape');
    console.log('PASS native model advertised in the official DSH composer');
    await page.locator('[data-dpt-group-header]:visible').first().getByRole('button').first().click();
    const controls=page.locator('[data-dpt-model-console]:visible').first();
    await controls.waitFor();
    await controls.getByText('Offline Main',{exact:true}).first().waitFor({timeout:15000});
    await controls.scrollIntoViewIfNeeded();
    const openCode=controls.locator('label').filter({hasText:'OpenCode · Offline'}).first().getByRole('checkbox');
    assert.ok(await openCode.isDisabled(), 'OpenCode cannot promise strict read-only access');
    if (process.argv.includes('--opencode')) {
      await controls.getByRole('button',{name:/^(按确认任务执行|Execute confirmed work)$/u}).click();
      await openCode.click();
      await controls.getByText(/已选 1 个|1 selected/u).first().waitFor();
      assert.ok(await openCode.isChecked());
      await openCode.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.mouse.move(10,10);
      await page.waitForTimeout(500);
      await picture('opencode');
      await openCode.click();
      await controls.getByText(/已选 0 个|0 selected/u).first().waitFor();
      await controls.getByRole('button',{name:/^(只读咨询|Read-only)$/u}).click();
      await controls.getByRole('button',{name:/^(恢复 DSH 默认|Restore DSH defaults)$/u}).click();
      await controls.getByText(/当前使用 DSH 默认|DSH defaults apply/u).waitFor();
      console.log('PASS OpenCode official picker and confirmed-task grant only');
    }
    const option=controls.locator('label').filter({hasText:'Offline Review'}).first().getByRole('checkbox');
    const apiOption=controls.locator('label').filter({hasText:'Offline API'}).first().getByRole('checkbox');
    assert.ok(await apiOption.isEnabled());
    await apiOption.click(); // controlled checkbox changes only after server acknowledgment
    await controls.getByText(/仅允许已选模型|Only checked models/u).waitFor();
    assert.ok(await apiOption.isChecked());
    assert.equal(await option.isChecked(),false);
    await controls.locator('label').filter({hasText:'Offline Review'}).first().locator('input:enabled').waitFor();
    assert.ok(await option.isEnabled(),'configured model can be delegated to');
    await option.click();
    await controls.getByText(/已选 2 个|2 selected/u).first().waitFor();
    assert.ok(await option.isChecked());
    assert.ok(await apiOption.isChecked());
    console.log('PASS grant both a DSH API and a CLI outside the global list');
    await page.mouse.move(20,20);
    await page.waitForTimeout(300);
    await picture('models');
    if(native){
      const editor=page.locator('[contenteditable=true]:visible').last();
      await editor.click();
      await page.keyboard.insertText('验证项目卡隔离');
      await page.keyboard.press('Enter');
      const grant=page.getByText('只发送新消息',{exact:true}).first();
      await grant.waitFor({timeout:9000});
      await picture('handoff');
      await grant.click();
      const done=page.getByRole('button',{name:/^(提交|发送|确认|Submit|Send|Confirm)$/u}).last();
      if(await done.isVisible() && await done.isEnabled()) await done.click();
      await page.getByText('请先确认任务范围。',{exact:true}).first().waitFor({timeout:9000});
      await page.waitForTimeout(500);await picture('task');
      await page.getByRole('button',{name:/^(确认任务卡|确认任务|确认执行|确认|Confirm task card|Confirm task|Confirm)$/iu}).last().click();
      const active=controls.locator('article').filter({hasText:'检查工作区边界'}).first();
      await active.getByText(/已核对模型目录/u).waitFor({timeout:16000});
      await active.scrollIntoViewIfNeeded();
      await active.locator('summary').click();
      await picture('child-work');
      await page.getByText('已完成离线工作区隔离检查。',{exact:true}).first().waitFor({timeout:16000});
      await page.waitForTimeout(500);await picture('native-done');
      const history=controls.locator('summary').filter({hasText:/已处理的工作项|Reviewed and cancelled/u}).first();
      await history.click();
      const item=controls.locator('article').filter({hasText:'检查工作区边界'}).first();
      await item.getByText(/^(已通过|Accepted)$/u).waitFor();
      await item.locator('summary').click();
      await item.getByText(/两份独立的工作区快照/u).waitFor();
      await item.scrollIntoViewIfNeeded();
      await page.mouse.move(10,10);await page.waitForTimeout(800);await picture('accepted-work');
      await item.getByRole('button',{name:/查看子会话|Open chat/u}).click();
      await page.getByText('复核结果已提交给主代理。',{exact:true}).first().waitFor({timeout:10000});
      await page.mouse.move(10,10);await page.waitForTimeout(800);await picture('official-child');
      assert.equal(await page.locator('[data-dpt-group-chat]').count(),0);
      assert.deepEqual(errors,[]);return;
    }
    await controls.getByRole('button',{name:/^(恢复 DSH 默认|Restore DSH defaults)$/u}).click();
    await controls.getByText(/当前使用 DSH 默认|DSH defaults apply/u).waitFor();
    console.log('PASS scoped model grant and restore host defaults');
    assert.ok(await controls.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await controls.getByRole('searchbox').fill('fixture-review');
    assert.equal(await controls.getByText('Offline Main',{exact:true}).count(),0);
    await controls.getByRole('searchbox').fill('');
    await controls.getByText(/^(连接与高级协作|Connections & advanced)$/u).click();
    await controls.getByRole('button',{name:/^(使用旧版团队入口|Show legacy controls)$/u}).click();
    await page.keyboard.press('Escape');
    console.log('PASS real model console, official session panel or header, filter and optional legacy controls');
    await page.setViewportSize({width:375,height:870});
    await page.waitForTimeout(500);
    const compactHeader=page.locator('[data-dpt-group-header]:visible').first();
    await compactHeader.getByRole('button').first().click();
    await controls.waitFor();
    await controls.getByRole('searchbox').fill('fixture-review');
    await page.waitForTimeout(450);
    await picture('models-mobile');
    const modelBounds=await controls.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,right:el.getBoundingClientRect().right}));
    assert.ok(modelBounds.width>0 && modelBounds.scroll<=modelBounds.width+1 && modelBounds.right<=375,JSON.stringify(modelBounds));
    const frame=await controls.evaluate(el=>{
      const r=(el.closest('[data-dpt-model-dialog]')||el).getBoundingClientRect();
      return {left:r.left,right:r.right};
    });
    assert.ok(frame.left>=0 && frame.right<=375,JSON.stringify(frame));
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:1360,height:940});await page.waitForTimeout(450);
    console.log('PASS 375px Deep Group controls');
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
