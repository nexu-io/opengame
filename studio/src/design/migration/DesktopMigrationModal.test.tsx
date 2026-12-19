// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopMigrationModal } from './DesktopMigrationModal';
import { createMigrationDemo, type CloudMigrationAdapter, type MigrationBatch } from './migrationAdapter';

describe('desktop import demo', () => {
  let root: Root;
  let host: HTMLDivElement;
  let adapter: CloudMigrationAdapter;
  let history: MigrationBatch[];
  const onClose = vi.fn();
  const onEntryChange = vi.fn();
  const onViewItems = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    history = [];
    adapter = createMigrationDemo(null);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render(open = true) {
    await act(async () => {
      root.render(<DesktopMigrationModal open={open} onClose={onClose} onEntryChange={onEntryChange}
        onViewItems={onViewItems} history={history} adapter={adapter}
        onCompleted={batch => { history = [batch, ...history.filter(b => b.id !== batch.id)]; }} />);
    });
  }

  function button(text: string) {
    const buttons = Array.from(document.querySelectorAll('button'));
    const element = buttons.find(el => el.textContent === text || el.getAttribute('aria-label') === text)
      ?? buttons.find(el => el.textContent?.includes(text));
    expect(element, text).toBeDefined();
    return element!;
  }

  async function click(text: string) {
    await act(async () => button(text).click());
  }

  function radio(text: string) {
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'))
      .find(el => el.textContent?.includes(text));
    expect(option, text).toBeDefined();
    return option!;
  }

  function expectReadOnlyDestination(space: string, account = 'qiqi@company.com') {
    const destination = document.querySelector('.om-mig-destination');
    expect(destination?.textContent).toBe(`导入位置${account}${space}`);
    expect(destination?.querySelector('.om-mig-recipient')?.textContent).toBe(`${account}${space}`);
    expect(destination?.querySelector('button, [role="combobox"]')).toBeNull();
  }

  function mockSuccessfulImport() {
    return vi.spyOn(adapter, 'startMigrationUpload').mockImplementation(async ({ selectedIds }) =>
      ({ ok: true, uploadedIds: selectedIds, failedIds: [] }));
  }

  async function useWebAccount() {
    await act(async () => radio('当前网页账号').click());
    await click('下一步');
  }

  async function startLogin() {
    await act(async () => radio('桌面端账号').click());
    await click('切换账号并继续');
    expect(document.querySelector('h2')?.textContent).toBe('登录网页版');
    expect(document.body.textContent).toContain('将从 qiqi@company.com 切换到此账号');
    vi.useFakeTimers();
    await click('模拟登录');
    expect(document.querySelector('h2')?.textContent).toBe('正在登录网页版');
  }

  async function finishLogin() {
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(document.querySelector('h2')?.textContent).toBe('登录成功');
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    vi.useRealTimers();
    expect(document.querySelector('h2')?.textContent).toBe('选择要导入的项目');
    expect(document.body.textContent).toContain('personal@gmail.com');
    expect(document.body.textContent).not.toContain('qiqi@company.com');
  }

  function row(title: string) {
    const el = Array.from(document.querySelectorAll('label')).find(el => el.textContent?.includes(title));
    expect(el, title).toBeDefined();
    return el!;
  }

  function expectSelection(text: string) {
    expect(document.querySelector('.om-mig-summary [role="status"]')?.textContent).toBe(text);
  }

  function selectAllBox() {
    const label = row('全选本类');
    expect(label.closest('.om-mig-footer')).not.toBeNull();
    return label.querySelector('input')!;
  }

  async function toggleAll() {
    await act(async () => selectAllBox().click());
  }

  it('requires an explicit choice and Next before using a different destination', async () => {
    await render();
    expect(document.querySelector('h2')?.textContent).toBe('从桌面端导入');
    expect(document.body.textContent).not.toContain('暂不导入');
    expect(document.querySelector('.om-mig-footer')?.textContent).toBe('下一步');
    expect(button('下一步').disabled).toBe(true);
    await act(async () => radio('当前网页账号').click());
    expect(radio('当前网页账号').getAttribute('aria-checked')).toBe('true');
    expect(button('下一步').disabled).toBe(false);
    await act(async () => radio('桌面端账号').click());
    expect(radio('当前网页账号').getAttribute('aria-checked')).toBe('false');
    expect(radio('桌面端账号').getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).not.toContain('选择要导入的项目');
    expect(document.body.textContent).toContain('需要在网页端登录 personal@gmail.com');
    await click('切换账号并继续');
    expect(document.querySelector('h2')?.textContent).toBe('登录网页版');
    await click('取消切换');
    expect(radio('桌面端账号').getAttribute('aria-checked')).toBe('true');
    await useWebAccount();
    expect(document.body.textContent).toContain('qiqi@company.com');
    expect(document.body.textContent).not.toContain('personal@gmail.com');
  });

  it('cancels the pending login timer on dismissal without changing the web account', async () => {
    await render();
    await startLogin();
    await click('关闭');
    await render(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    vi.useRealTimers();
    await render();
    await useWebAccount();
    expect(document.querySelector('.om-mig-receiver')?.textContent).toBe('qiqi@company.com');
  });

  it('returns to the account step without losing the current category or selections', async () => {
    await render();
    await useWebAccount();
    await click('设计体系/资产');
    await toggleAll();
    expect(document.querySelector('.om-mig-footer-actions')?.textContent).toBe('上一步开始导入');
    await click('上一步');
    expect(onClose).not.toHaveBeenCalled();
    expect(radio('当前网页账号').getAttribute('aria-checked')).toBe('true');
    await click('下一步');
    expect(button('设计体系/资产').getAttribute('aria-selected')).toBe('true');
    expectSelection('共选 3 个项目');
  });

  it('offers the previous account after a simulated switch and requires login to switch back', async () => {
    await render();
    await startLogin();
    await finishLogin();
    await click('上一步');
    expect(radio('桌面端账号（当前登录）').getAttribute('aria-checked')).toBe('true');
    await act(async () => radio('原网页账号').click());
    await click('切换账号并继续');
    expect(document.body.textContent).toContain('将从 personal@gmail.com 切换到此账号');
    expect(document.body.textContent).toContain('qiqi@company.com');
  });

  it('uses the simulated session when the user starts another import', async () => {
    mockSuccessfulImport();
    await render();
    await startLogin();
    await finishLogin();
    await click('开始导入');
    await click('查看本次导入');
    await render(false);
    await render();
    expect(document.querySelector('.om-mig-receiver')?.textContent).toBe('personal@gmail.com');
    expect(document.querySelector('[role="radio"]')).toBeNull();
    expect(document.querySelector('.om-mig-footer-actions')?.textContent).toBe('开始导入');
  });

  it('sorts projects, disables only those over the limit and excludes them from bulk selection', async () => {
    adapter = createMigrationDemo('same');
    const scan = await adapter.scanLocalProjects();
    const over = scan.items.find(item => item.sizeMb > 200)!;
    over.defaultSelected = true;
    scan.items.push({ ...over, title: 'At the limit', id: 'exact-limit', sizeMb: 200 });
    vi.spyOn(adapter, 'scanLocalProjects').mockResolvedValue(scan);
    await render();
    const sizes = Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) .om-mig-size'), el => el.textContent);
    expect(sizes).toEqual(['258 MB', '200 MB', '18 MB', '12 MB', '9 MB']);
    expect(row(over.title).querySelector('.om-badge')?.textContent).toBe(over.formatLabel);
    expect(row('Q4 产品规划汇报').querySelector('.om-badge + .om-mig-item-copy')?.textContent).toBe('Q4 产品规划汇报');
    expect(row(over.title).textContent).not.toContain('无法导入');
    expect(row(over.title).querySelector('.om-mig-size svg')).not.toBeNull();
    expect(row(over.title).tabIndex).toBe(0);
    expect(row('At the limit').querySelector('.om-mig-size svg')).toBeNull();
    expect(row(over.title).querySelector('input')?.disabled).toBe(true);
    expect(row('At the limit').querySelector('input')?.checked).toBe(true);
    expect(document.body.textContent).not.toContain('将留在本机');
    expect(selectAllBox().checked).toBe(true);
    await toggleAll();
    expect(selectAllBox().checked).toBe(false);
    expectSelection('共选 2 个项目');
    await toggleAll();
    expect(row(over.title).querySelector('input')?.checked).toBe(false);
    expect(button('设计项目').textContent).toContain('已选 4/4');
    expectSelection('共选 6 个项目');
    const start = mockSuccessfulImport();
    await click('开始导入');
    expect(start.mock.calls[0][0].selectedIds).not.toContain(over.id);
    expect(start.mock.calls[0][0].selectedIds).toContain('exact-limit');
    expect(document.body.textContent).not.toContain(over.title);
    expect(document.querySelector('.om-mig-section-title')?.textContent).toBe('已导入 6 个项目 · 279 MB');
    expect(document.querySelector('.om-mig-body p')).toBeNull();
  });

  async function toggleFolderSelection(name: string) {
    const input = button(name).closest('.om-mig-row')!.querySelector('input')!;
    await act(async () => input.click());
  }

  it('keeps folder disclosures independent of individual and bulk selection across tabs', async () => {
    await render();
    await useWebAccount();
    await click('外部文件夹');
    expect(document.body.textContent).not.toContain('默认不导入');
    expect(button('外部文件夹').textContent).toContain('已选 0/6');
    expect(button('client-assets').querySelector('.om-badge')).toBeNull();
    expect(button('client-assets').textContent).toContain('~/Desktop/client-assets');
    expect(selectAllBox().checked).toBe(false);
    expect(selectAllBox().indeterminate).toBe(false);
    expect(document.querySelector('.om-mig-file-list')).toBeNull();
    await click('品牌视觉');
    expect(button('品牌视觉').getAttribute('aria-expanded')).toBe('true');
    expect(button('外部文件夹').textContent).toContain('已选 0/6');
    await toggleFolderSelection('品牌视觉');
    await toggleFolderSelection('client-assets');
    expect(button('client-assets').getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('.om-mig-file-list')).toHaveLength(1);
    await click('client-assets');
    expect(button('品牌视觉').closest('.om-mig-folder')?.textContent).toContain('品牌手册.pdf');
    expect(button('品牌视觉').closest('.om-mig-folder')?.textContent).not.toContain('product-shots.zip');
    expect(button('client-assets').closest('.om-mig-folder')?.textContent).toContain('product-shots.zip');
    await click('品牌视觉');
    await click('设计体系/资产');
    await click('外部文件夹');
    expect(button('外部文件夹').textContent).toContain('已选 2/6');
    expectSelection('共选 5 个项目、2 个文件夹');
    expect(selectAllBox().indeterminate).toBe(true);
    await toggleAll();
    expect(selectAllBox().checked).toBe(true);
    expect(selectAllBox().indeterminate).toBe(false);
    expect(document.querySelectorAll('.om-mig-file-list')).toHaveLength(1);
    await toggleAll();
    expect(button('client-assets').getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('.om-mig-file-list')).toHaveLength(1);
    expectSelection('共选 5 个项目');
  });

  it('skips account choice and separates selected folders from projects', async () => {
    adapter = createMigrationDemo('same');
    await render();
    expect(document.body.textContent).not.toContain('更换账号');
    expect(document.querySelector('.om-mig-footer-actions')?.textContent).toBe('开始导入');
    expect(button('设计项目').textContent).toContain('已选 3/3');
    await click('外部文件夹');
    expectSelection('共选 5 个项目');
    await toggleFolderSelection('client-assets');
    expectSelection('共选 5 个项目、1 个文件夹');
    expect(document.body.textContent).not.toContain('product-shots.zip');
    await click('client-assets');
    expect(document.body.textContent).toContain('product-shots.zip');
    expect(document.body.textContent).toContain('已排除 .env.local');
    await click('client-assets');
    await click('品牌视觉');
    const start = mockSuccessfulImport();
    await click('开始导入');
    expect(start).toHaveBeenCalledOnce();
    expect(start.mock.calls[0][0].selectedIds).toContain('mig-ext-client-assets');
    expect(start.mock.calls[0][0].selectedIds).not.toContain('mig-ext-品牌视觉');
    expect(document.body.textContent).toContain('导入完成');
  });

  it('imports directly into the chosen personal space and shows the destination in the result', async () => {
    await render();
    await useWebAccount();
    expect(button('qiqi@company.com').getAttribute('aria-label')).toContain('更换账号');
    const space = document.querySelector('[role="combobox"][aria-label="导入位置"]');
    expect(space?.textContent).toContain('个人空间');
    expect(space?.closest('.om-mig-destination')?.textContent).toMatch(/导入位置.*qiqi@company\.com.*个人空间/);
    expect(space?.parentElement?.textContent).toBe('qiqi@company.com个人空间');
    expect(document.body.textContent).not.toMatch(/网页版|接收账号|仅你可见|共 2 步|未选中的文件/);
    expect(document.body.textContent).not.toMatch(/哪些内容不会导入|不会上传本机插件/);
    expect(document.body.textContent).not.toContain('超过 200 MB');
    expect(document.body.textContent).not.toContain('核对所选内容');
    const start = mockSuccessfulImport();
    await click('开始导入');
    expect(start).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain('导入完成');
    expectReadOnlyDestination('个人空间');
    expect(document.querySelector('.om-mig-space')?.getAttribute('title')).toBe('仅你可见');
  });

  it('marks previously imported projects and skips them on a second import to the same space', async () => {
    adapter = createMigrationDemo('same');
    const scan = await adapter.scanLocalProjects();
    const projects = Array.from({ length: 11 }, (_, index) => ({
      ...scan.items[0], id: String(index), title: `项目 ${index}`, defaultSelected: index < 10,
    }));
    vi.spyOn(adapter, 'scanLocalProjects').mockResolvedValue({ ...scan, items: projects });
    const start = mockSuccessfulImport();
    await render();
    await click('开始导入');
    expect(start.mock.calls[0][0].selectedIds).toHaveLength(10);
    await click('查看本次导入');
    await render(false);
    await render();
    expect(document.querySelectorAll('.om-mig-row[data-disabled="true"]')).toHaveLength(10);
    expect(row('项目 0').querySelector('.om-mig-item-copy .om-mig-muted')?.textContent).toBe('已导入');
    expect(button('设计项目').textContent).toContain('已选 0/1');
    await toggleAll();
    await click('开始导入');
    expect(start.mock.calls[1][0].selectedIds).toEqual(['10']);
  });

  it('starts a team import with one click and keeps the visibility notice in the result', async () => {
    adapter = createMigrationDemo('same');
    const scan = await adapter.scanLocalProjects();
    vi.spyOn(adapter, 'scanLocalProjects').mockResolvedValue({
      ...scan, workspaces: scan.workspaces.filter(space => space.kind !== 'personal'),
    });
    await render();
    expect(document.body.textContent).toContain('设计团队空间');
    expect(document.body.textContent).not.toContain('团队成员可见');
    expect(document.body.textContent).not.toContain('仅你可见');
    const start = mockSuccessfulImport();
    await click('开始导入');
    expect(start).toHaveBeenCalledOnce();
    expect(start.mock.calls[0][0].workspaceId).toBe('ws-team-design');
    expectReadOnlyDestination('设计团队空间');
    expect(document.querySelector('.om-mig-space')?.getAttribute('title')).toContain('团队成员可查看');
    expect(document.body.textContent).toContain('导入完成');
  });

  it('preserves the draft on dismissal and binds the destination to the chosen email', async () => {
    const start = mockSuccessfulImport();
    await render();
    await startLogin();
    await finishLogin();
    await toggleAll();
    await click('关闭');
    await render(false);
    await render();
    expectSelection('共选 2 个项目');
    expect(start).not.toHaveBeenCalled();
    await click('开始导入');
    expect(start.mock.calls[0][0].targetAccount).toBe('personal@gmail.com');
    expectReadOnlyDestination('个人空间', 'personal@gmail.com');
    expect(history[0].items).toHaveLength(2);
    await click('查看本次导入');
    expect(onViewItems).toHaveBeenCalledOnce();
  });

  it('resumes a running batch, then retries only unconfirmed IDs', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<CloudMigrationAdapter['startMigrationUpload']>>>();
    const start = vi.spyOn(adapter, 'startMigrationUpload')
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(async ({ selectedIds }) => ({ ok: true, uploadedIds: selectedIds, failedIds: [] }));
    await render();
    await useWebAccount();
    await click('开始导入');
    expect(document.querySelector('h2')?.textContent).toBe('正在导入');
    expectReadOnlyDestination('个人空间');
    expect(start).toHaveBeenCalledOnce();
    const ids = start.mock.calls[0][0].selectedIds;
    await act(async () => start.mock.calls[0][0].onProgress?.(40, '正在导入第 3 项，共 5 项'));
    await click('在后台继续');
    await render(false);
    await render();
    const bar = document.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe('40');
    expect(bar?.querySelector<HTMLElement>('.om-mig-progress-fill')?.style.width).toBe('40%');
    await act(async () => pending.resolve({ ok: false, uploadedIds: ids.slice(1), failedIds: ids.slice(0, 1) }));
    expect(history[0].items).toHaveLength(4);
    expectReadOnlyDestination('个人空间');
    expect(document.body.textContent).not.toContain('开始导入');
    expect(document.body.textContent).not.toContain('返回修改');
    await click('重试 1 项');
    expect(start.mock.calls[1][0]).toMatchObject({ targetAccount: 'qiqi@company.com', workspaceId: 'ws-personal', selectedIds: [ids[0]] });
    expect(history).toHaveLength(1);
    expect(history[0].items).toHaveLength(5);
    expect(history[0].partial).toBe(false);
  });

  it('does not start an empty import', async () => {
    const start = mockSuccessfulImport();
    await render();
    await useWebAccount();
    await toggleAll();
    await click('设计体系/资产');
    await toggleAll();
    expect(button('开始导入').disabled).toBe(true);
    await click('开始导入');
    expect(start).not.toHaveBeenCalled();
  });

  it('disables direct import for a locked-only workspace', async () => {
    adapter = createMigrationDemo('locked');
    await render();
    await useWebAccount();
    expect(button('开始导入').disabled).toBe(true);
    expect(document.body.textContent).toContain('请联系管理员');
  });

  it('recovers from a failed local scan without submitting', async () => {
    adapter = createMigrationDemo('error');
    await render();
    expect(document.body.textContent).toContain('无法读取桌面端项目');
    await click('重新扫描');
    expect(document.body.textContent).toContain('当前网页账号');
    expect(history).toHaveLength(0);
  });
});
