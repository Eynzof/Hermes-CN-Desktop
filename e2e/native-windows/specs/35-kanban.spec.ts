import { test, expect, route, api } from '../fixtures';

// 原生看板（应用内 /kanban，不再跳系统浏览器里的官方 Dashboard）。Windows 上要单独证明的是
// 两条只有打包态才走的路：事件流经 Rust 中继（webview 直连会被内核的 Origin 校验拒掉），
// 附件经 Rust upload_file 转发到看板插件。卡片不分配负责人，不会真的派给执行进程。
test('KANBAN-001 原生看板：建卡、改描述、评论、附件、状态迁移、实时提醒和删除', async ({ app }, testInfo) => {
  await route(app, '/kanban');
  const main = app.getByRole('main');
  await expect(app.getByRole('heading', { level: 1, name: '看板' })).toBeVisible();
  await expect(app.getByRole('button', { name: /^看板：/ })).toBeVisible();
  await expect(app.getByRole('button', { name: '打开官方看板', exact: true })).toHaveCount(0);

  const name = `kanban-${Date.now()}`;
  let id = '';
  const read = () => api(app, `/api/plugins/kanban/tasks/${id}?board=default`);
  const drawer = app.getByTestId('kanban-task-drawer');
  // 抽屉（模态对话框）开着时提醒被 aria-hidden，所以 includeHidden。
  const toast = (title: string) => app.getByRole('region', { name: '看板提醒', includeHidden: true }).getByRole('status', { includeHidden: true }).filter({ hasText: title });
  try {
    await main.getByRole('button', { name: '新建任务', exact: true }).first().click();
    const dialog = app.getByRole('dialog', { name: '在 待整理 新建任务' });
    await dialog.getByRole('textbox', { name: '标题', exact: true }).fill(name);
    await dialog.getByLabel('负责人').selectOption({ label: '未分配（搁置 — 不会运行）' });
    await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
    const card = main.locator('[data-task-id]').filter({ hasText: name });
    await expect(card).toHaveCount(1);
    id = (await card.getAttribute('data-task-id'))!;
    expect((await read()).task.status).toBe('triage');

    await card.click();
    await expect(drawer).toContainText(name);
    await drawer.getByRole('button', { name: '编辑描述', exact: true }).click();
    await drawer.getByRole('textbox', { name: '描述', exact: true }).fill('Only a local E2E card. No worker or external messages requested.');
    await drawer.getByRole('button', { name: '保存', exact: true }).click();
    await expect.poll(async () => (await read()).task.body).toContain('Only a local E2E card');

    await drawer.getByRole('textbox', { name: '添加评论…', exact: true }).fill('COMMENT-' + name);
    await drawer.getByRole('button', { name: '评论', exact: true }).click();
    await expect(drawer).toContainText('COMMENT-' + name);

    // 附件：经 Rust upload_file 转发到 /api/plugins/kanban/tasks/<id>/attachments。
    await drawer.getByTestId('kanban-attachment-input').setInputFiles({ name: `${name}.txt`, mimeType: 'text/plain', buffer: Buffer.from('kanban attachment e2e') });
    await expect(drawer).toContainText(`${name}.txt`);
    const attachments = await api(app, `/api/plugins/kanban/tasks/${id}/attachments?board=default`);
    expect(JSON.stringify(attachments)).toContain(`${name}.txt`);

    // 分诊 → 就绪 → 受阻 → 完成。受阻、完成两次都要从事件流（Rust 中继）收到提醒。
    for (const [label, status] of [['就绪', 'ready'], ['受阻', 'blocked'], ['完成', 'done']] as const) {
      await drawer.getByRole('button', { name: /^状态：/ }).click();
      await app.getByRole('menuitem', { name: label, exact: true }).click();
      if (status === 'done') {
        // 内核要求手动完成要有结果：完成说明对话框。
        const note = app.getByRole('dialog', { name: '标记完成' });
        await note.getByRole('textbox', { name: '完成说明', exact: true }).fill('E2E card workflow verified; no worker execution requested.');
        await note.getByRole('button', { name: '标记完成', exact: true }).click();
      }
      await expect.poll(async () => (await read()).task.status).toBe(status);
      await expect(drawer.getByRole('button', { name: `状态：${label}` })).toBeVisible();
      if (status === 'blocked') await expect(toast('任务受阻 — 需要你的输入')).toBeVisible();
      if (status === 'done') await expect(toast('任务已完成')).toBeVisible();
    }
    const evidence = await read();
    await testInfo.attach('kanban-persisted-task', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });

    await drawer.getByRole('button', { name: '关闭', exact: true }).click();
    await app.getByRole('textbox', { name: '筛选卡片…', exact: true }).fill(name + '-missing');
    await expect(main.locator(`[data-task-id="${id}"]`)).toHaveCount(0);
    await app.getByRole('button', { name: '清除筛选', exact: true }).click();

    // 右键菜单删除：先取消，再确认。
    const doneCard = main.locator(`[data-task-id="${id}"]`);
    const rail = app.getByRole('button', { name: '展开 完成', exact: true });
    if (await rail.isVisible().catch(() => false)) await rail.click();
    await doneCard.click({ button: 'right' });
    await app.getByRole('menuitem', { name: '删除', exact: true }).click();
    const confirm = app.getByRole('alertdialog');
    if (await confirm.isVisible().catch(() => false)) {
      await confirm.getByRole('button', { name: '取消', exact: true }).click();
      await expect(doneCard).toHaveCount(1);
      await doneCard.click({ button: 'right' });
      await app.getByRole('menuitem', { name: '删除', exact: true }).click();
      await confirm.getByRole('button', { name: '删除', exact: true }).click();
    }
    await expect(doneCard).toHaveCount(0);
    await app.reload();
    await route(app, '/kanban');
    await expect(app.getByRole('button', { name: /^看板：/ })).toBeVisible();
    await expect(main.locator(`[data-task-id="${id}"]`)).toHaveCount(0);
    id = '';
  } finally {
    await testInfo.attach('native-kanban', { body: await app.screenshot(), contentType: 'image/png' });
    await testInfo.attach('native-kanban-accessibility', { body: await main.ariaSnapshot(), contentType: 'text/plain' });
  }
});
