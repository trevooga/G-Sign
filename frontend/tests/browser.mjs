import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { chromium, devices } from 'playwright';
import { expect } from 'playwright/test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const work = resolve(root, '.work');
await mkdir(work, { recursive: true });
const run = await mkdtemp(resolve(work, 'browser-'));
process.env.TMPDIR = run;
const socket = createServer();
await new Promise((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok));
const port = socket.address().port;
await new Promise((ok, fail) => socket.close(error => error ? fail(error) : ok()));
const baseURL = `http://127.0.0.1:${port}`;
const demo = spawn(resolve(root, 'bin/g-sign'), ['--demo'], {
  cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, G_SIGN_ADDR: `127.0.0.1:${port}`, G_SIGN_DATA_DIR: run },
});
const stopped = new Promise(ok => demo.once('close', ok));
demo.on('error', error => console.error(error.message));
const screenshots = process.env.G_SIGN_SCREENSHOTS && resolve(root, process.env.G_SIGN_SCREENSHOTS);
const failures = [];

async function openPage(browser, options, light = false) {
  const context = await browser.newContext({ baseURL, ...options });
  // Keep the demo deterministic and offline, with a Telegram bridge in the mobile run.
  await context.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: light ? `
      window.Telegram = { WebApp: {
        initData: 'browser-test-init-data', colorScheme: 'light',
        safeAreaInset: { top: 12, bottom: 8, left: 0, right: 0 },
        contentSafeAreaInset: { top: 6, bottom: 2, left: 0, right: 0 },
        ready() { document.documentElement.dataset.telegramReady = 'true'; },
        expand() { document.documentElement.dataset.telegramExpanded = 'true'; },
        isVersionAtLeast() { return true; }, disableVerticalSwipes() {},
        onEvent() {}, offEvent() {}, setHeaderColor() {}, setBackgroundColor() {}, setBottomBarColor() {},
      }};
    ` : '',
  }));
  await context.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'),
  }));
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) failures.push(message.text());
  });
  page.on('requestfailed', request => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') failures.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
  });
  const firstDashboard = page.waitForRequest(request => request.url().includes('/api/dashboard?'));
  await page.goto('/');
  assert.equal((await firstDashboard).headers()['x-telegram-init-data'], light ? 'browser-test-init-data' : '');
  await expect(page.getByText('Шаги сегодня')).toBeVisible();
  return page;
}

async function axe(page, screen) {
  await expect(page.locator('.page-content')).toHaveCSS('opacity', '1');
  for (const modal of await page.getByRole('dialog').all()) await expect(modal).toHaveCSS('opacity', '1');
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  assert.deepEqual(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [], screen);
}

async function capture(page, name) {
  if (screenshots) await page.screenshot({ path: resolve(screenshots, `${name}.png`), animations: 'disabled', fullPage: name.includes('profile') });
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name, exact: true });
let browser;
try {
  await expect.poll(async () => fetch(`${baseURL}/health`).then(r => r.ok).catch(() => false)).toBe(true);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.G_SIGN_CHROME });
  const desktop = await openPage(browser, { viewport: { width: 1440, height: 1100 } });
  await axe(desktop, 'desktop overview');
  await desktop.getByRole('button', { name: /Шаги сегодня/ }).click();
  await expect(desktop.getByTestId('timeline').locator('canvas').first()).toBeVisible();
  await desktop.keyboard.press('Escape');
  await expect(desktop.getByRole('button', { name: /Шаги сегодня/ })).toBeFocused();

  await nav(desktop, 'Сон').click();
  await expect(desktop.getByRole('heading', { name: 'Гипнограмма' })).toBeVisible();
  await expect(desktop.getByTestId('timeline').first().locator('canvas').first()).toBeVisible();
  await axe(desktop, 'sleep');
  await button(desktop, 'Неделя').click();
  await expect(desktop.getByRole('group', { name: 'Часы сна по дням' }).locator('canvas').first()).toBeVisible();

  await nav(desktop, 'Профиль').click();
  await expect(desktop.getByRole('group', { name: /Дневные значения шагов/ })).toBeVisible();
  await axe(desktop, 'profile');
  await capture(desktop, 'react-profile-desktop');
  const activeCell = desktop.locator('button.heat-square[tabindex="0"]');
  const activeDate = await activeCell.getAttribute('data-date');
  await activeCell.focus();
  await desktop.keyboard.press('ArrowLeft');
  await expect(activeCell).not.toHaveAttribute('data-date', activeDate);
  await expect(activeCell).toBeFocused();
  await button(desktop, 'Настройки').click();
  await expect(button(desktop, 'Подключить Garmin')).toBeDisabled();
  await axe(desktop, 'settings');
  await desktop.getByLabel('Присылать отчёты в Telegram').uncheck();
  await button(desktop, 'Сохранить настройки').click();
  await expect(desktop.getByText('Настройки сохранены.')).toBeVisible();
  await desktop.getByLabel('Я тренер').check();
  await button(desktop, 'Сохранить режим').click();
  await expect(desktop.getByText('Режим аккаунта сохранён.')).toBeVisible();
  await nav(desktop, 'Тренер').click();
  await expect(desktop.getByRole('heading', { name: 'Мои спортсмены' })).toBeVisible();
  await button(desktop, 'Добавить спортсмена').click();
  await expect(desktop.getByRole('dialog')).toBeVisible();
  await desktop.keyboard.press('Escape');
  await expect(button(desktop, 'Добавить спортсмена')).toBeFocused();
  await axe(desktop, 'coaching');

  await nav(desktop, 'Тренировки').click();
  const history = button(desktop, 'История тренировок');
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await history.click();
  const row = desktop.locator('.activity-row').filter({ hasText: 'Утренний бег' }).first();
  await row.click();
  const workout = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await expect(workout.getByTestId('timeline').locator('canvas').first()).toBeVisible();
  await expect(workout.getByRole('button', { name: 'Графики', exact: true })).toHaveCount(0);
  await axe(desktop, 'activity details');
  await capture(desktop, 'react-workout-desktop');
  const completeRange = await workout.getByTestId('chart-range').textContent();
  await button(workout, 'Приблизить').click();
  await expect(workout.getByTestId('chart-range')).not.toHaveText(completeRange);
  await workout.getByLabel('Начало участка').fill('00:10:00');
  await workout.getByLabel('Конец участка').fill('00:12:00');
  await expect(workout.getByLabel('Начало участка')).toHaveValue('00:10:00');
  await expect(workout.getByLabel('Конец участка')).toHaveValue('00:12:00');
  await button(workout, 'Показать участок').click();
  await expect(workout.getByTestId('chart-range')).toHaveText(/10:00 — 12:00 · участок 00:02:00/);
  await workout.getByRole('button', { name: /Высота/ }).click();
  await expect(workout.getByRole('button', { name: /Высота/ })).toHaveAttribute('aria-pressed', 'true');
  await button(workout, 'Показать маршрут на карте').click();
  await expect(workout.getByRole('img', { name: 'Маршрут тренировки' })).toBeVisible();
  await button(workout, 'Отзыв о тренировке').click();
  await workout.getByLabel('Как прошла тренировка?').fill('Проверочный отзыв');
  await button(workout, 'Нагрузка 7 из 10').click();
  await button(workout, 'Сохранить отзыв').click();
  await expect(workout.getByText('Отзыв сохранён.')).toBeVisible();
  await desktop.keyboard.press('Escape');
  await expect(row).toBeFocused();

  await button(desktop, 'Новый план').click();
  await desktop.getByRole('menuitem', { name: 'Бег', exact: true }).click();
  await desktop.getByLabel('Название').fill('Проверка FIT');
  await button(desktop, '200 м легко / 400 м быстро').click();
  await button(desktop, 'Сохранить тренировку').click();
  const planRow = desktop.locator('.row-button').filter({ hasText: 'Проверка FIT' });
  await planRow.click();
  const plan = desktop.getByRole('dialog', { name: 'Проверка FIT' });
  const file = desktop.waitForEvent('download');
  await button(plan, 'Скачать FIT').click();
  assert.equal((await readFile(await (await file).path())).subarray(8, 12).toString(), '.FIT');
  await button(plan, 'Отметить выполненной').click();
  const completion = desktop.getByRole('dialog', { name: 'План выполнен' });
  await expect(completion).toBeVisible();
  await completion.getByLabel('Запись Garmin').selectOption({ index: 1 });
  await button(completion, 'Сохранить выполнение').click();
  await expect(plan.getByText('✓ Выполнена')).toBeVisible();
  await button(plan, 'Вернуть в планы').click();
  await expect(button(plan, 'Отметить выполненной')).toBeVisible();
  await button(plan, 'Удалить план G-Sign').click();
  await button(desktop.getByRole('dialog', { name: 'Удалить план G-Sign' }), 'Подтвердить').click();
  await expect(planRow).toHaveCount(0);

  const mobile = await openPage(browser, { ...devices['Pixel 7'], reducedMotion: 'reduce' }, true);
  await expect(mobile.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-ready', 'true');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-expanded', 'true');
  assert.equal(await mobile.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--tg-inset-top').trim()), '18px');
  const menu = mobile.locator('#navigation');
  await mobile.evaluate(() => window.scrollTo(0, 320));
  await expect(menu).toHaveClass('nav-hidden');
  await mobile.evaluate(() => window.scrollTo(0, 310));
  await expect(menu).toHaveClass('nav-hidden');
  await mobile.evaluate(() => window.scrollTo(0, 150));
  await expect(menu).not.toHaveClass('nav-hidden');
  await nav(mobile, 'Профиль').click();
  await expect(mobile.getByRole('heading', { name: 'Активность по дням' })).toBeVisible();
  await axe(mobile, 'mobile profile light theme');
  if (screenshots) {
    await mobile.evaluate(() => window.scrollTo(0, 280));
    await expect(menu).toHaveClass('nav-hidden');
    await capture(mobile, 'react-profile-mobile');
    await mobile.evaluate(() => window.scrollTo(0, 0));
  }
  await button(mobile, 'Настройки').click();
  await mobile.getByLabel('Часовой пояс IANA').focus();
  await expect(menu).toHaveAttribute('inert', '');
  await button(mobile, 'Готово').click();
  await expect(menu).not.toHaveAttribute('inert', '');
  await nav(mobile, 'Тренировки').click();
  await expect(button(mobile, 'История тренировок')).toHaveAttribute('aria-expanded', 'false');
  await button(mobile, 'История тренировок').click();
  await mobile.locator('.activity-row').filter({ hasText: 'Утренний бег' }).first().click();
  const mobileChart = mobile.getByTestId('timeline');
  await expect(mobileChart.locator('canvas').first()).toBeVisible();
  await axe(mobile, 'mobile activity details light theme');
  await capture(mobile, 'react-workout-mobile');
  const chartBounds = await mobileChart.boundingBox();
  const gestures = await mobile.context().newCDPSession(mobile);
  const y = Math.round(chartBounds.y + 55), middle = Math.round(chartBounds.x + chartBounds.width / 2);
  const touch = (type, distances) => gestures.send('Input.dispatchTouchEvent', {
    type, touchPoints: distances.map((distance, id) => ({ id, x: middle + distance, y })),
  });
  await touch('touchStart', [-35, 35]);
  await touch('touchMove', [-75, 75]);
  await touch('touchEnd', []);
  await expect(mobile.getByTestId('chart-range')).not.toHaveText(completeRange);
  await expect(mobile.locator('html')).toHaveJSProperty('scrollWidth', await mobile.locator('html').evaluate(node => node.clientWidth));

  // Exercise the non-demo Garmin controls with fixture responses and synthetic form values.
  const account = await browser.newContext({ baseURL });
  await account.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  let connection = { available: true, connected: false, pending: false, reason: '' };
  await account.route('**/api/dashboard?**', async route => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, status: { ...json.status, demo: false }, watch_delivery: connection } });
  });
  await account.route('**/api/connect/status', route => route.fulfill({ json: connection }));
  await account.route('**/api/connect/login', route => {
    const body = route.request().postDataJSON();
    assert.deepEqual(body, connection.pending ? { code: '123456' } : { email: 'fixture@example.invalid', password: 'browser-fixture' });
    connection = { ...connection, connected: connection.pending, pending: !connection.pending };
    return route.fulfill({ json: connection });
  });
  await account.route('**/api/connect/session', route => {
    assert.equal(route.request().method(), 'DELETE');
    connection = { ...connection, connected: false, pending: false };
    return route.fulfill({ json: connection });
  });
  const settings = await account.newPage();
  settings.on('pageerror', error => failures.push(error.message));
  await settings.goto('/#settings');
  await expect(button(settings, 'Подключить Garmin')).toBeEnabled();
  await button(settings, 'Альтернативное подключение Garmin Connect').click();
  await settings.getByLabel('Email Garmin').fill('fixture@example.invalid');
  await settings.getByLabel('Пароль Garmin').fill('browser-fixture');
  await button(settings, 'Войти в Garmin Connect').click();
  await expect(settings.getByLabel('Код Garmin')).toBeFocused();
  await settings.getByLabel('Код Garmin').fill('123456');
  await button(settings, 'Подтвердить код').click();
  await button(settings, 'Отключить отправку тренировок').click();
  await button(settings.getByRole('dialog', { name: 'Отключить отправку тренировок' }), 'Подтвердить').click();
  await expect(button(settings, 'Отключить отправку тренировок')).toHaveCount(0);
  assert.deepEqual(failures, [], 'Browser console and network');
  console.log('Playwright: desktop, mobile, Telegram bridge, Garmin MFA, planner, FIT, feedback, chart pinch and WCAG AA checks passed.');
} finally {
  await browser?.close();
  demo.kill('SIGTERM');
  await stopped;
  await rm(run, { recursive: true, force: true });
}
