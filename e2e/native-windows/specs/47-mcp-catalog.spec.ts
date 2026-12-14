import { test, expect, route } from '../fixtures';

// The v1.0 kernel ships no official MCP catalog (/api/mcp/catalog returns no
// entries and install answers 410), so Desktop hides the catalog and keeps
// manual add only. The page must not offer catalog installs or request them.
test('MCP-003 官方目录已隐藏，只保留手动添加', async ({ app }) => {
  const catalogRequests: string[] = [];
  app.on('request', (req) => {
    if (req.url().includes('/api/mcp/catalog')) catalogRequests.push(req.url());
  });
  await route(app, '/mcp');
  await expect(app.getByRole('button', { name: '添加服务', exact: true })).toBeVisible();
  await expect(app.getByText('服务目录', { exact: true })).toHaveCount(0);
  await expect(app.getByRole('button', { name: '安装', exact: true })).toHaveCount(0);
  expect(catalogRequests).toEqual([]);
});
