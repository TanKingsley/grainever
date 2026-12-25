import { test, expect } from '@playwright/test';

const now = '2026-12-25T08:00:00.000Z';

const sampleFragment = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: '22222222-2222-4222-8222-222222222222',
  device_id: null,
  kind: 'text',
  status: 'done',
  raw_text: 'E2E 测试碎片',
  content: 'E2E 测试碎片',
  summary: '用于验证时间线渲染',
  entities: [],
  cat: 'know',
  topic: '测试',
  tags: ['e2e'],
  project_id: null,
  due_at: null,
  due_label: null,
  done: false,
  source: '桌面',
  meta: {},
  is_private: false,
  client_id: null,
  created_at: now,
  updated_at: now,
  deleted_at: null,
};

const imageFragment = {
  ...sampleFragment,
  id: '33333333-3333-4333-8333-333333333333',
  kind: 'image',
  raw_text: '图片碎片 E2E',
  content: '图片碎片 E2E',
  summary: '图片碎片 E2E 摘要',
  meta: { img: '/api/v1/files/22222222-2222-4222-8222-222222222222/uploads/e2e.png', src: '图片' },
};

const oldFragment = {
  ...sampleFragment,
  id: '44444444-4444-4444-8444-444444444444',
  raw_text: '更早月份碎片',
  content: '更早月份碎片',
  summary: '更早月份碎片',
  created_at: '2026-11-10T08:00:00.000Z',
  updated_at: '2026-11-10T08:00:00.000Z',
};

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
);

const me = {
  user: {
    id: sampleFragment.user_id,
    email: 'tester@example.com',
    phone: null,
    username: 'tester',
    display_name: '测试用户',
    avatar_url: null,
  },
  has_password: true,
  devices: [],
  auth_required: true,
};

const aiSettings = {
  providers: {
    chat: { base: '', api_key_masked: '', api_key_set: false, model: '' },
    embed: { base: '', api_key_masked: '', api_key_set: false, model: '' },
    asr: { base: '', api_key_masked: '', api_key_set: false, model: '' },
    vision: { base: '', api_key_masked: '', api_key_set: false, model: '' },
  },
  active: { llm: false, embedding: false, asr: false, vision: false },
};

async function mockApi(page) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const ok = (data) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/v1/auth/status') {
      return ok({ auth_required: true, email_otp_enabled: true, sms_otp_enabled: false, dev_mode: false });
    }
    if (path === '/api/v1/auth/password' && method === 'POST') {
      return ok({ token: 'e2e-token', user_id: me.user.id, device_id: 'e2e-device' });
    }
    if (path === '/api/v1/me') return ok(me);
    if (path.startsWith('/api/v1/files/')) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
    }
    if (path === '/api/v1/fragments' && method === 'GET') return ok([imageFragment, sampleFragment, oldFragment]);
    if (path === '/api/v1/ai/status') return ok({ llm: false, embedding: false, asr: false, vision: false });
    if (path === '/api/v1/review/daily') {
      return ok({
        day: '2026-12-24',
        period_kind: 'daily',
        items: [
          {
            id: sampleFragment.id,
            cat: 'know',
            topic: '测试',
            summary: '用于验证时间线渲染',
            content: 'E2E 测试碎片',
            entities: [],
            tags: ['e2e'],
            created_at: now,
            position: 0,
            feedback: null,
            carried_over: false,
            review: { title: '重温标题', summary: '重温摘要', source: 'rule' },
          },
        ],
      });
    }
    if (path === '/api/v1/projects') return ok([]);
    if (path === '/api/v1/calendars') return ok([]);
    if (path.startsWith('/api/v1/events')) return ok([]);
    if (path === '/api/v1/diary/settings') return ok({ calendar_entry: true });
    if (path === '/api/v1/privacy/lock') return ok({ configured: false });
    if (path === '/api/v1/settings/ai') return ok(aiSettings);
    if (path === '/api/v1/settings/push') {
      return ok({
        auto: false, daily_time: '08:00', weekly_day: '5', weekly_time: '17:00',
        push_daily_time: '08:30', push_weekly_time: '17:30', review_time: '06:00', briefing_time: '07:00',
        feishu: { webhook: '', enabled: true }, dingtalk: { webhook: '', enabled: true },
        wecom: { webhook: '', enabled: true }, email: { host: '', port: '465', user: '', from: '', to: '', enabled: true },
      });
    }
    if (path === '/api/v1/invites') {
      return ok({
        items: [1, 2, 3, 4, 5].map((i) => ({
          id: `invite-${i}`,
          email: `user${i}@example.com`,
          status: 'pending',
          created_at: now,
          expires_at: '2027-01-01T00:00:00.000Z',
        })),
        pending_count: 5,
        max_pending: 10,
      });
    }
    return ok({});
  });
  await page.addInitScript(() => {
    localStorage.setItem('grainever-api-base', 'http://localhost:1420');
  });
}

test('登录页注册模式展示邀请码输入', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '登录拾穗' })).toBeVisible();
  await page.getByRole('tab', { name: '注册账号' }).click();
  await expect(page.getByPlaceholder('粘贴邀请邮件中的链接或邀请码')).toBeVisible();
});

test('登录后可打开设置并切换 Tab', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.getByPlaceholder('邮箱 / 手机号 / 用户名').fill('tester@example.com');
  await page.getByPlaceholder('输入密码').fill('secret123');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByText('用于验证时间线渲染').first()).toBeVisible();
  await page.locator('.dk-settings-link').click();
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await expect(page.getByText('AI 模型', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '快捷键' }).click();
  await expect(page.getByText('桌面端常用键盘操作与录入栏行内指令')).toBeVisible();
  await expect(page.locator('.sm-pane:visible')).toHaveCount(1);
  await page.getByRole('button', { name: 'AI 模型' }).click();
  await expect(page.locator('.sm-pane:visible')).toHaveCount(1);
});


async function login(page) {
  await mockApi(page);
  await page.goto('/');
  await page.getByPlaceholder('邮箱 / 手机号 / 用户名').fill('tester@example.com');
  await page.getByPlaceholder('输入密码').fill('secret123');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByText('用于验证时间线渲染').first()).toBeVisible();
}

test('昨日重温只有留着和已掌握两个按钮', async ({ page }) => {
  await login(page);
  await expect(page.locator('.review-card')).toBeVisible();
  await expect(page.getByRole('button', { name: '留着' })).toBeVisible();
  await expect(page.getByRole('button', { name: '已掌握' })).toBeVisible();
  await expect(page.getByRole('button', { name: '值得再想' })).toHaveCount(0);
});

test('点击图片碎片可打开全图查看器', async ({ page }) => {
  await login(page);
  await page.getByText('图片碎片 E2E 摘要').click();
  await expect(page.locator('.drawer-media-open')).toBeVisible();
  await page.locator('.drawer-media-open').click();
  await expect(page.locator('.image-viewer-backdrop')).toBeVisible();
  await expect(page.locator('.image-viewer-panel img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.image-viewer-backdrop')).toHaveCount(0);
  await expect(page.locator('.drawer')).toBeVisible();
});

test('账户邀请列表最多展示三行并支持内部滚动', async ({ page }) => {
  await login(page);
  await page.locator('.dk-avatar').first().click();
  const dialog = page.getByRole('dialog', { name: '账户设置' });
  await expect(dialog).toBeVisible();
  const list = dialog.locator('.auth-invite-list');
  await expect(list).toBeVisible();
  const metrics = await list.evaluate((el) => ({
    rows: el.querySelectorAll('.auth-invite-row').length,
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }));
  expect(metrics.rows).toBe(5);
  expect(metrics.clientHeight).toBeLessThanOrEqual(100);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
});


test('时间线默认只展示本月，可切换到更早月份', async ({ page }) => {
  await login(page);
  await expect(page.getByText('用于验证时间线渲染').first()).toBeVisible();
  await expect(page.getByText('更早月份碎片')).toHaveCount(0);
  await page.getByRole('button', { name: /查看更早月份：2026 年 11 月/ }).click();
  await expect(page.getByText('更早月份碎片').first()).toBeVisible();
});
