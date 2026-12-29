import { test, expect, route, native, chat, baseline } from '../fixtures';

test('SHELL-001 主导航、侧栏切换、命令搜索、键盘导航和会话搜索', async ({ app }) => {
  await route(app, '/');
  await app.getByRole('button', { name: '隐藏左侧边栏', exact: true }).click();
  await expect(app.getByRole('button', { name: '显示左侧边栏', exact: true })).toBeVisible();
  await app.getByRole('button', { name: '显示左侧边栏', exact: true }).click();
  await expect(app.getByRole('button', { name: '隐藏左侧边栏', exact: true })).toBeVisible();
  const mainLinks = [['02 配置', '/models'], ['03 高级', '/health'], ['01 工作台', '/']];
  for (const [name, target] of mainLinks) {
    await app.getByRole('navigation', { name: '主导航' }).getByRole('link', { name, exact: true }).click();
    await expect.poll(() => new URL(app.url()).hash).toBe(`#${target}`);
  }
  await app.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '02 配置', exact: true }).click();
  await app.getByRole('complementary', { name: '配置侧栏' }).getByRole('link', { name: '消息接入', exact: true }).click();
  await expect.poll(() => new URL(app.url()).hash).toBe('#/im/feishu');
  await app.getByRole('complementary', { name: '配置侧栏' }).getByRole('link', { name: '后台服务', exact: true }).click();
  await expect.poll(() => new URL(app.url()).hash).toBe('#/background');
  await app.getByRole('complementary', { name: '配置侧栏' }).getByRole('link', { name: /记忆系统/ }).click();
  await expect.poll(() => new URL(app.url()).hash).toBe('#/memory');
  await app.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '01 工作台', exact: true }).click();
  await expect.poll(() => new URL(app.url()).hash).toBe('#/');
  await app.keyboard.press('Control+k');
  const dialog = app.getByRole('dialog', { name: '全局命令面板', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder('搜索命令、对话、文件、技能或产物…').fill('数据分析');
  await dialog.getByRole('option').filter({ hasText: '数据分析' }).click();
  await expect(app).toHaveURL(/#\/analytics$/);
  await app.keyboard.press('Control+k');
  await dialog.getByPlaceholder('搜索命令、对话、文件、技能或产物…').fill('no-matching-command-unique');
  await expect(dialog.getByText('没有找到匹配的结果', { exact: true })).toBeVisible();
  await app.keyboard.press('Escape');
  await expect(dialog.getByPlaceholder('搜索命令、对话、文件、技能或产物…')).toHaveValue('');
  await app.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const marker = `palette-${Date.now()}`;
  const { evidence } = await chat(app, `请只回复 ${marker}`, marker);
  await route(app, '/health');
  await app.keyboard.press('Control+k');
  await dialog.getByPlaceholder('搜索命令、对话、文件、技能或产物…').fill(marker);
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await app.keyboard.press('Enter');
  await expect(app).toHaveURL(new RegExp(`#/tasks/${evidence.session.id}`));
  await expect(app.getByRole('log')).toContainText(marker);
});

test('ENV-001 原生环境重新检测、分类和诊断来源核对', async ({ app }, testInfo) => {
  await route(app, '/env');
  await app.getByRole('button', { name: '刷新检查', exact: true }).click();
  await expect(app.getByRole('button', { name: '刷新检查', exact: true })).toBeEnabled({ timeout: 60_000 });
  await app.getByRole('button', { name: '复制诊断信息', exact: true }).click();
  const diagnostics = JSON.parse((await native({ action: 'clipboard' })).text);
  const serialized = JSON.stringify(diagnostics);
  expect(serialized).toContain('C:\\\\HermesE2E\\\\runtime');
  expect(serialized).toContain(baseline.runtimeVersion);
  await expect(app.getByRole('heading', { name: '核心环境正常', exact: true })).toBeVisible();
  for (const title of ['核心环境', '本机内核', '本机工具', '浏览器能力', '路径']) await expect(app.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await testInfo.attach('environment-diagnostics', { body: JSON.stringify(diagnostics, null, 2), contentType: 'application/json' });
});

test('ABOUT-001 版本来源、更新检查和联系方式复制', async ({ app }, testInfo) => {
  await route(app, '/about');
  await expect(app.getByRole('main')).toContainText(`v${baseline.desktopVersion}`);
  await app.getByRole('main').getByRole('button', { name: '复制', exact: true }).click();
  expect((await native({ action: 'clipboard' })).text).toBe('hello@wanderminds.ai');
  await app.getByRole('button', { name: '检查更新', exact: true }).click();
  await expect(app.getByRole('button', { name: '检查更新', exact: true })).toBeEnabled({ timeout: 60_000 });
  await expect(app.getByRole('main')).toContainText(/已是最新版本 v[\d.]+。|发现新版本 v[\d.]+/);
  await testInfo.attach('actual-update-check', { body: await app.getByRole('main').ariaSnapshot(), contentType: 'text/plain' });
});
