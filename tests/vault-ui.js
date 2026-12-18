// 私密空间 6 位数字密码 + 桌面端移除触感设置：UI 端到端探针
const { App, sleep, ROOT } = require('./cdp');
const path = require('path');

(async () => {
  const app = new App();
  let failed = 0;
  const check = (name, cond, extra) => {
    console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''));
    if (!cond) failed++;
  };
  const setInput = (val) => app.eval(`(()=>{ const i=document.querySelector('#modal .modal-input'); i.value=${JSON.stringify(val)}; i.dispatchEvent(new Event('input',{bubbles:true})); return i.value; })()`);
  const clickBtn = (text) => app.eval(`(()=>{ const bs=[...document.querySelectorAll('#modalFoot button')]; const b=bs.find(x=>x.textContent===${JSON.stringify(text)}); if(!b) return 'NOBTN:'+bs.map(x=>x.textContent).join('/'); b.click(); return 'ok'; })()`);
  const modalInfo = () => app.eval(`JSON.stringify({ on: document.querySelector('#modal').classList.contains('on'), title: document.querySelector('#modalTitle').textContent, body: document.querySelector('#modalBody').textContent, err: (document.querySelector('#pwErr')||{}).textContent || '', val: (document.querySelector('#modal .modal-input')||{}).value, cls: (document.querySelector('#modal .modal-input')||{}).className || '', ph: (document.querySelector('#modal .modal-input')||{}).placeholder || '', maxlen: (document.querySelector('#modal .modal-input')||{}).maxLength, mode: (document.querySelector('#modal .modal-input')||{}).getAttribute && document.querySelector('#modal .modal-input').getAttribute('inputmode'), btns: [...document.querySelectorAll('#modalFoot button')].map(x=>x.textContent)})`);

  try {
    await app.launch();

    // ---------- A. 首次设置 6 位数字密码 ----------
    await app.eval(`window.__yiyue.vaultGate()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(200);
    let m = JSON.parse(await modalInfo());
    console.log('set modal:', JSON.stringify(m));
    check('首次进入弹出「设置隐私密码」并居中 PIN 输入框', m.title === '设置隐私密码' && /pin/.test(m.cls) && m.maxlen === 6 && m.mode === 'numeric' && m.ph === '6 位数字密码');
    check('说明文案写明 6 位数字', m.body.indexOf('6 位数字') >= 0);

    await setInput('12345');
    await clickBtn('保存');
    await sleep(250);
    m = JSON.parse(await modalInfo());
    console.log('short pin:', JSON.stringify({ on: m.on, err: m.err }));
    check('只输 5 位：拒绝并提示「请输入 6 位数字」', m.on && m.err === '请输入 6 位数字');

    const filtered = await setInput('12a34b5678');
    console.log('filtered value:', filtered);
    check('输入框只保留数字并截断到 6 位', filtered === '123456');
    await app.screenshot(path.join(ROOT, 'work', 'shot-vault-pin.png'));
    await clickBtn('保存');
    await app.waitFor(`!document.querySelector('#modal').classList.contains('on') && window.__yiyue.state.vault === true`, 3000);
    console.log('saved:', await app.eval(`JSON.stringify({ vault: window.__yiyue.state.vault, ver: localStorage.getItem(window.__yiyue.VAULT_VER_KEY), hasHash: !!localStorage.getItem(window.__yiyue.VAULT_KEY) })`));
    check('6 位数字保存后进入私密空间并记录新版标记', await app.eval(`window.__yiyue.state.vault === true && localStorage.getItem(window.__yiyue.VAULT_VER_KEY) === '2' && !!localStorage.getItem(window.__yiyue.VAULT_KEY)`));

    // ---------- B. 再次进入：验证 ----------
    await app.eval(`window.__yiyue.exitVault(); window.__yiyue.vaultGate()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(200);
    m = JSON.parse(await modalInfo());
    console.log('gate modal:', JSON.stringify(m));
    check('再次进入为 6 位 PIN 输入框', m.title === '私密空间' && /pin/.test(m.cls) && m.maxlen === 6 && m.mode === 'numeric');

    await setInput('000000');
    await clickBtn('进入');
    await sleep(300);
    m = JSON.parse(await modalInfo());
    check('错误密码被拒绝并提示', m.on && m.err === '密码不对，再试一次' && await app.eval(`window.__yiyue.state.vault === false`));

    await setInput('12x3456');
    const f2 = await app.eval(`document.querySelector('#modal .modal-input').value`);
    check('进入时同样过滤非数字', f2 === '123456');
    await clickBtn('进入');
    await app.waitFor(`!document.querySelector('#modal').classList.contains('on') && window.__yiyue.state.vault === true`, 3000);
    check('正确 6 位密码可进入', await app.eval(`window.__yiyue.state.vault === true`));

    // ---------- C. 修改密码：旧 6 位 → 新 6 位 ----------
    await app.eval(`window.__yiyue.changeVaultPw()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(200);
    m = JSON.parse(await modalInfo());
    check('改密码：先验旧密码（6 位 PIN 框）', m.title === '修改密码' && /pin/.test(m.cls) && m.ph === '当前 6 位密码');
    await setInput('111111');
    await clickBtn('下一步');
    await sleep(300);
    m = JSON.parse(await modalInfo());
    check('改密码：旧密码不对被拒绝', m.on && m.title === '修改密码' && m.err === '密码不对');
    await setInput('123456');
    await clickBtn('下一步');
    await sleep(350);
    m = JSON.parse(await modalInfo());
    console.log('new pw modal:', JSON.stringify(m));
    check('改密码：旧密码正确后进入「设置新密码」', m.title === '设置新密码' && /6 位数字/.test(m.body) && m.ph === '新 6 位数字密码');
    await setInput('65432');
    await clickBtn('下一步');
    await sleep(250);
    m = JSON.parse(await modalInfo());
    check('改密码：新密码不足 6 位被拒绝', m.on && m.err === '请输入 6 位数字');
    await setInput('654321');
    await clickBtn('下一步');
    await sleep(350);
    m = JSON.parse(await modalInfo());
    check('改密码：进入「再输一次」确认', m.title === '再输一次' && m.ph === '确认新密码');
    await setInput('111111');
    await clickBtn('保存');
    await sleep(250);
    m = JSON.parse(await modalInfo());
    check('改密码：两次不一致被拒绝', m.on && m.err === '两次输入不一样');
    await setInput('654321');
    await clickBtn('保存');
    await app.waitFor(`!document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(150);
    const chk = await app.eval(`(async()=>{ const y=window.__yiyue; return JSON.stringify({ match: localStorage.getItem(y.VAULT_KEY) === await y.hashPw('654321'), ver: localStorage.getItem(y.VAULT_VER_KEY), toast: document.querySelector('#toast').textContent }); })()`);
    console.log('changed:', chk);
    check('改密码：新 6 位密码生效', JSON.parse(chk).match === true && JSON.parse(chk).ver === '2');

    // 旧密码进不去、新密码进得去
    await app.eval(`window.__yiyue.exitVault(); window.__yiyue.vaultGate()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(150);
    await setInput('123456');
    await clickBtn('进入');
    await sleep(300);
    check('改密码后旧密码失效', await app.eval(`document.querySelector('#modal').classList.contains('on') && window.__yiyue.state.vault === false`));
    await setInput('654321');
    await clickBtn('进入');
    await app.waitFor(`!document.querySelector('#modal').classList.contains('on') && window.__yiyue.state.vault === true`, 3000);
    check('改密码后新密码可进入', await app.eval(`window.__yiyue.state.vault === true`));
    await app.eval(`window.__yiyue.exitVault()`);

    // ---------- D. 旧版本密码（非 6 位数字）仍可进入并提示升级 ----------
    await app.eval(`(async()=>{ const y=window.__yiyue; localStorage.setItem(y.VAULT_KEY, await y.hashPw('1234')); localStorage.removeItem(y.VAULT_VER_KEY); y.vaultGate(); })()`);
    await app.waitFor(`document.querySelector('#modal').classList.contains('on')`, 3000);
    await sleep(200);
    m = JSON.parse(await modalInfo());
    console.log('legacy modal:', JSON.stringify(m));
    check('旧版密码：退回普通密码框并提示可升级', m.title === '私密空间' && !/pin/.test(m.cls) && m.body.indexOf('旧版密码仍可使用') >= 0);
    await app.screenshot(path.join(ROOT, 'work', 'shot-vault-legacy.png'));
    await setInput('1234');
    await clickBtn('进入');
    await app.waitFor(`!document.querySelector('#modal').classList.contains('on') && window.__yiyue.state.vault === true`, 3000);
    await sleep(200);
    const legacy = await app.eval(`JSON.stringify({ vault: window.__yiyue.state.vault, ver: localStorage.getItem(window.__yiyue.VAULT_VER_KEY), toast: document.querySelector('#toast').textContent })`);
    console.log('legacy in:', legacy);
    check('旧版密码可进入并提示升级为 6 位数字', JSON.parse(legacy).vault === true && JSON.parse(legacy).toast.indexOf('升级为 6 位数字') >= 0);
    await app.eval(`window.__yiyue.exitVault()`);

    // ---------- E. 桌面端不再显示「触感」设置，buzz 为空操作 ----------
    await app.eval(`(async()=>{ const y=window.__yiyue; await y.handleFiles([new File(['第一章 开始\\n正文一句话。'], '设置测试.txt')]); const b=y.state.all.find(x=>x.title==='设置测试'); await y.openBook(b.id); y.setUI(true); })()`);
    await sleep(500);
    await app.eval(`window.__yiyue.renderSettings()`);
    await app.waitFor(`document.querySelector('#sheet').classList.contains('on') && !!document.querySelector('#segTheme')`, 3000);
    await sleep(200);
    const st = await app.eval(`JSON.stringify({ haptic: !!document.querySelector('#segHaptic'), text: document.querySelector('#sheetBody').textContent.indexOf('触感'), buzz: window.YiyueNative.buzz(15) })`);
    console.log('settings:', st);
    check('Windows 设置面板不再出现「触感」项', JSON.parse(st).haptic === false && JSON.parse(st).text < 0);
    check('buzz 接口在桌面端为空操作（返回 false 不报错）', JSON.parse(st).buzz === false);
    await app.screenshot(path.join(ROOT, 'work', 'shot-settings-desktop.png'));

    console.log('pageErrors:', JSON.stringify(app.pageErrors));
    console.log(failed ? ('FAILED ' + failed) : 'ALL PASS');
    if (failed || app.pageErrors.length) process.exitCode = 1;
  } catch (e) {
    console.error('VAULT/UI PROBE FAILED', e);
    console.error(app.console.join('').slice(-1500));
    process.exitCode = 1;
  } finally {
    await app.close();
  }
})();
