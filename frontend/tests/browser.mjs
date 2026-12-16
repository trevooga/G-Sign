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
const stages = [];
let stageName = 'запуск';
const TG_INIT_DATA = 'browser-test-init-data';
const telegramStub = `
  window.Telegram = { WebApp: {
    initData: '${TG_INIT_DATA}', colorScheme: 'light',
    safeAreaInset: { top: 12, bottom: 8, left: 0, right: 0 },
    contentSafeAreaInset: { top: 6, bottom: 2, left: 0, right: 0 },
    ready() { document.documentElement.dataset.telegramReady = 'true'; },
    expand() { document.documentElement.dataset.telegramExpanded = 'true'; },
    isVersionAtLeast() { return true; }, disableVerticalSwipes() {},
    onEvent() {}, offEvent() {}, setHeaderColor() {}, setBackgroundColor() {}, setBottomBarColor() {},
  }};
`;

function stage(name) {
  stageName = name;
  stages.push(name);
  console.log(`\n── ${name}`);
}

function monitor(page) {
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) failures.push(`console ${message.type()}: ${message.text()}`);
  });
  page.on('requestfailed', request => {
    const error = request.failure()?.errorText ?? 'unknown';
    // Only aborted requests and the external Telegram script may fail. Everything else is our app/API.
    if (error === 'net::ERR_ABORTED') return;
    if (error === 'net::ERR_SOCKET_NOT_CONNECTED' && /telegram\.org\/js\/telegram-web-app\.js/.test(request.url())) return;
    failures.push(`${request.method()} ${request.url()}: ${error}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
  });
}

async function openPage(browser, options, { telegram = false } = {}) {
  const context = await browser.newContext({ baseURL, ...options });
  // Keep the demo deterministic and offline. The mobile run receives a synthetic Telegram bridge.
  await context.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({
    contentType: 'application/javascript', body: telegram ? telegramStub : '',
  }));
  await context.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'),
  }));
  const page = await context.newPage();
  monitor(page);
  const firstDashboard = page.waitForRequest(request => request.url().includes('/api/dashboard?'));
  await page.goto('/');
  assert.equal((await firstDashboard).headers()['x-telegram-init-data'], telegram ? TG_INIT_DATA : '');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('[data-widget="steps"]')).toBeVisible();
  return page;
}

async function axe(page, screen) {
  await expect(page.locator('.page-content')).toHaveCSS('opacity', '1');
  for (const modal of await page.getByRole('dialog').all()) await expect(modal).toHaveCSS('opacity', '1');
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  assert.deepEqual(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [], `axe: ${screen}`);
}

async function capture(page, name) {
  if (!screenshots) return;
  await page.screenshot({ path: resolve(screenshots, `${name}.png`), animations: 'disabled', fullPage: name.includes('profile') });
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name, exact: true });

/** The redesigned sheets have no close button: swipe chrome, hint and accessibility all live in the custom Modal. */
async function assertSheetChrome(dialog) {
  await expect(dialog.locator('.sheet-chrome')).toHaveCount(1);
  await expect(dialog.locator('.sheet-dismiss-hint')).toBeVisible();
  await expect(dialog.locator('.sheet-dismiss-hint')).toHaveText('Потяните вверх, чтобы закрыть');
  await expect(dialog.getByRole('button', { name: /^(Закрыть|×|✕|X)$/ })).toHaveCount(0);
  assert.equal(await dialog.locator('.dialog-close, [aria-label="Закрыть"]').count(), 0, 'old close button is still in DOM');
}

async function noHorizontalOverflow(page, label) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(scrollWidth <= clientWidth, `${label}: horizontal document overflow (${scrollWidth} > ${clientWidth})`);
}

async function dialogFits(dialog, label) {
  const sizes = await dialog.evaluate(element => {
    const body = element.querySelector('.dialog-body');
    return { dialog: [element.scrollWidth, element.clientWidth], body: body ? [body.scrollWidth, body.clientWidth] : [0, 0] };
  });
  assert.ok(sizes.dialog[0] <= sizes.dialog[1] + 1, `${label}: dialog overflows horizontally (${sizes.dialog.join(' > ')})`);
  assert.ok(sizes.body[0] <= sizes.body[1] + 1, `${label}: dialog body overflows horizontally (${sizes.body.join(' > ')})`);
}

async function swipeUp(page, handle) {
  const box = await handle.boundingBox();
  assert.ok(box, 'swipe handle (.sheet-chrome) is visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 150, { steps: 16 });
  await page.mouse.up();
}

const touchSessions = new Map();
async function touchTools(page) {
  let client = touchSessions.get(page);
  if (!client) {
    client = await page.context().newCDPSession(page);
    touchSessions.set(page, client);
  }
  const send = (type, point) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: point ? [{ id: 0, x: Math.round(point.x), y: Math.round(point.y) }] : [],
  });
  return {
    start: point => send('touchStart', point),
    move: point => send('touchMove', point),
    end: () => send('touchEnd', null),
    async swipeUp(box) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await send('touchStart', { x, y });
      for (let step = 1; step <= 8; step++) {
        await delay(20);
        await send('touchMove', { x, y: y - 150 * step / 8 });
      }
      await delay(20);
      await send('touchEnd', null);
    },
  };
}

/** Press-and-hold inspection: a plain hover must stay quiet, pointerdown + move shows values, pointerup hides. */
async function assertPressOnlyChart(page, plot, tooltip, { expectText, label }) {
  await expect(plot.locator('canvas').first()).toBeVisible();
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  const box = await plot.boundingBox();
  assert.ok(box, `${label}: chart is visible`);
  const y = box.y + box.height * 0.44;
  // Hover without pressing: no values.
  await page.mouse.move(box.x + box.width * 0.86, y);
  await page.waitForTimeout(350);
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  // Hold and drag: values appear and change with the pointer.
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, y, { steps: 6 });
  await expect(tooltip).not.toHaveAttribute('aria-hidden', 'true');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(expectText);
  const first = await tooltip.innerText();
  assert.match(first, /\d/, `${label}: tooltip must contain numeric values`);
  await page.mouse.move(box.x + box.width * 0.34, y, { steps: 8 });
  await expect.poll(async () => tooltip.innerText()).not.toBe(first);
  await page.mouse.up();
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
}

let browser;
try {
  await expect.poll(async () => fetch(`${baseURL}/health`).then(r => r.ok).catch(() => false)).toBe(true);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.G_SIGN_CHROME });

  // ── Desktop: overview, widgets, tooltip, yearly steps dialog ───────────────
  stage('desktop 1440×1100: обзор, 7 виджетов, Radix tooltip, диалог шагов');
  const desktop = await openPage(browser, { viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  await expect(desktop.locator('html')).toHaveAttribute('data-theme', 'light');
  assert.equal(await desktop.locator('[data-widget]').count(), 7, 'overview has 7 widgets');
  const widgetIds = await desktop.locator('[data-widget]').evaluateAll(nodes => nodes.map(node => node.dataset.widget));
  assert.equal(new Set(widgetIds).size, 7, 'widget ids are unique');
  for (const text of ['Календарь движения', 'Активность за неделю', 'Последняя ночь']) {
    assert.equal(await desktop.getByText(text, { exact: true }).count(), 0, `overview must not contain «${text}»`);
  }
  assert.equal(await desktop.locator('input[type=range]').count(), 0, 'overview has no range inputs');
  await axe(desktop, 'overview');
  await capture(desktop, 'react-overview-desktop');

  const stepsWidget = desktop.locator('[data-widget="steps"]');
  const widgetTooltip = desktop.locator('[role=tooltip].ui-tooltip');
  await stepsWidget.hover();
  await expect(widgetTooltip).toBeVisible();
  await expect(widgetTooltip).toContainText('Шаги сегодня');
  await expect(widgetTooltip).toContainText('Открыть годовой тренд шагов');
  const widgetBox = await stepsWidget.boundingBox();
  await desktop.mouse.move(widgetBox.x + widgetBox.width / 2, widgetBox.y + widgetBox.height + 200, { steps: 15 });
  await expect(widgetTooltip).toHaveCount(0);
  await stepsWidget.focus();
  await expect(widgetTooltip).toBeVisible();
  await expect(widgetTooltip).toContainText('Шаги сегодня');
  await desktop.keyboard.press('Escape');
  await expect(widgetTooltip).toHaveCount(0);
  await expect(stepsWidget).toBeFocused();

  await stepsWidget.click();
  let stepsDialog = desktop.getByRole('dialog', { name: 'Шаги за год' });
  await stepsDialog.waitFor();
  await stepsDialog.locator('[data-testid="timeline"] canvas').first().waitFor();
  await assertSheetChrome(stepsDialog);
  assert.equal(await stepsDialog.locator('input[type=range]').count(), 0, 'steps dialog has no range inputs');
  assert.equal(await stepsDialog.getByTestId('chart-range').count(), 0, 'old chart range control is gone');
  assert.equal(await stepsDialog.getByRole('button', { name: /Приблизить|Отдалить|Сбросить масштаб|Сброс масштаба|Увеличить|Уменьшить/ }).count(), 0, 'steps dialog has no zoom buttons');
  await axe(desktop, 'overview steps dialog');
  await capture(desktop, 'react-steps-dialog');
  await assertPressOnlyChart(desktop, stepsDialog.getByTestId('timeline'), stepsDialog.getByTestId('chart-tooltip'), {
    expectText: 'Шаги за год', label: 'steps yearly trend',
  });

  // Overlay closes and returns focus to the widget.
  await desktop.locator('.overlay').click({ position: { x: 12, y: 12 } });
  await expect(stepsDialog).toHaveCount(0);
  await expect(stepsWidget).toBeFocused();
  // Escape closes and returns focus to the widget.
  await stepsWidget.click();
  stepsDialog = desktop.getByRole('dialog', { name: 'Шаги за год' });
  await stepsDialog.waitFor();
  await desktop.keyboard.press('Escape');
  await expect(stepsDialog).toHaveCount(0);
  await expect(stepsWidget).toBeFocused();

  // ── Desktop: sleep, weekly trend bars ──────────────────────────────────────
  stage('desktop: сон — гипнограмма, press-only trend-bars, без range');
  await nav(desktop, 'Сон').click();
  await expect(desktop.getByRole('heading', { name: 'Гипнограмма' })).toBeVisible();
  await expect(desktop.getByTestId('timeline').first().locator('canvas').first()).toBeVisible();
  assert.equal(await desktop.locator('input[type=range]').count(), 0, 'sleep page has no range inputs');
  await axe(desktop, 'sleep');
  await capture(desktop, 'react-sleep-desktop');
  await button(desktop, 'Неделя').click();
  const trendBars = desktop.getByTestId('trend-bars');
  await trendBars.waitFor();
  await expect(desktop.getByRole('group', { name: 'Часы сна по дням' }).locator('canvas').first()).toBeVisible();
  assert.equal(await desktop.locator('input[type=range]').count(), 0, 'weekly sleep page has no range inputs');
  await assertPressOnlyChart(desktop, trendBars, trendBars.getByTestId('chart-tooltip'), {
    expectText: 'Часы сна по дням', label: 'weekly sleep bars',
  });

  // ── Desktop: profile heatmap ───────────────────────────────────────────────
  stage('desktop: профиль — GitHub-heatmap, tooltip, клавиатура, смена года');
  await nav(desktop, 'Профиль').click();
  const heatGroup = desktop.locator('[role=group][aria-label*="Дневные значения шагов"]');
  await expect(heatGroup).toBeVisible();
  await expect(heatGroup).toHaveAttribute('aria-label', /Дневные значения шагов за \d{4} год/);
  assert.equal(await desktop.locator('.heat-selection').count(), 0, 'old heat selection is gone');
  assert.equal(await desktop.getByText('Выберите день').count(), 0, 'no permanent «Выберите день» prompt');
  assert.equal(await desktop.getByText(/\d{4}-\d{2}-\d{2}/).count(), 0, 'no permanent ISO date on profile');
  assert.equal(await desktop.locator('.heat-card select').count(), 1, 'heatmap has exactly one select (year)');
  await expect(desktop.locator('.heat-card select')).toHaveAttribute('aria-label', 'Год активности');
  assert.equal(await desktop.locator('select[aria-label*="Месяц"], select[aria-label*="месяц"]').count(), 0, 'no month select');
  await noHorizontalOverflow(desktop, 'profile');
  await axe(desktop, 'profile');
  await capture(desktop, 'react-profile-desktop');

  const activeCell = desktop.locator('button.heat-square[tabindex="0"]');
  const activeDate = await activeCell.getAttribute('data-date');
  assert.match(activeDate, /^\d{4}-\d{2}-\d{2}$/);
  const heatTooltip = desktop.locator('#heat-tooltip[role=tooltip]');
  await activeCell.hover();
  await expect(heatTooltip).toBeVisible();
  await expect(heatTooltip).toContainText('шагов');
  await expect(activeCell).toHaveAttribute('aria-describedby', 'heat-tooltip');
  await desktop.keyboard.press('Escape');
  await expect(heatTooltip).toHaveCount(0);

  await activeCell.focus();
  await expect(heatTooltip).toBeVisible();
  const beforeArrow = await activeCell.getAttribute('data-date');
  await desktop.keyboard.press('ArrowLeft');
  const focusedCell = desktop.locator('button.heat-square:focus');
  await expect(focusedCell).toHaveCount(1);
  const afterArrow = await focusedCell.getAttribute('data-date');
  const expectedPrevious = new Date(Date.parse(`${beforeArrow}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  assert.equal(afterArrow, expectedPrevious, 'ArrowLeft moves the active heatmap cell one day back');
  assert.notEqual(afterArrow, beforeArrow);
  assert.equal(await desktop.locator('button.heat-square[tabindex="0"]').getAttribute('data-date'), afterArrow);
  assert.equal(await focusedCell.evaluate(node => document.activeElement === node), true, 'keyboard focus follows the cell');
  await expect(heatTooltip).toBeVisible();
  await expect(heatTooltip).toContainText('шагов');
  await desktop.keyboard.press('Escape');
  await expect(heatTooltip).toHaveCount(0);

  const yearSelect = desktop.locator('.heat-card select');
  const currentYear = await yearSelect.inputValue();
  const previousYear = String(Number(currentYear) - 1);
  await yearSelect.selectOption(previousYear);
  await expect(desktop.getByText('За этот год пока нет данных')).toBeVisible();
  await expect(heatGroup).toHaveCount(0);
  assert.equal(await desktop.locator('#heat-tooltip').count(), 0, 'year change clears the heat tooltip');
  await yearSelect.selectOption(currentYear);
  await expect(heatGroup).toBeVisible();
  await expect(desktop.getByText('За этот год пока нет данных')).toHaveCount(0);

  // ── Desktop: settings + trainer mode + coaching ────────────────────────────
  stage('desktop: настройки, режим тренера, coaching и приглашение');
  await desktop.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(desktop.getByRole('heading', { name: 'Режим аккаунта' })).toBeVisible();
  await expect(button(desktop, 'Подключить Garmin')).toBeDisabled();
  await axe(desktop, 'settings');
  await capture(desktop, 'react-settings-desktop');
  await desktop.getByLabel('Присылать отчёты в Telegram').uncheck();
  await button(desktop, 'Сохранить настройки').click();
  await expect(desktop.getByText('Настройки сохранены.')).toBeVisible();
  await desktop.getByLabel('Я тренер').check();
  await button(desktop, 'Сохранить режим').click();
  await expect(desktop.getByText('Режим аккаунта сохранён.')).toBeVisible();

  await nav(desktop, 'Тренер').click();
  await expect(desktop.getByRole('heading', { name: 'Мои спортсмены' })).toBeVisible();
  await axe(desktop, 'coaching');
  await capture(desktop, 'react-coaching-desktop');
  const addAthlete = button(desktop, 'Добавить спортсмена');
  await addAthlete.click();
  const inviteDialog = desktop.getByRole('dialog', { name: 'Добавить спортсмена' });
  await inviteDialog.waitFor();
  await assertSheetChrome(inviteDialog);
  await axe(desktop, 'coaching invite dialog');
  await desktop.keyboard.press('Escape');
  await expect(inviteDialog).toHaveCount(0);
  await expect(addAthlete).toBeFocused();

  // ── Desktop: workouts, activity dialog ─────────────────────────────────────
  stage('desktop: тренировки — ActivityDialog, карта, отзыв, swipe/Escape');
  await nav(desktop, 'Тренировки').click();
  await expect(desktop.getByRole('heading', { name: 'Движение вперёд.' })).toBeVisible();
  await expect(desktop.getByRole('heading', { name: 'Календарь движения' })).toBeVisible();
  const history = button(desktop, 'История тренировок');
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await history.click();
  await expect(history).toHaveAttribute('aria-expanded', 'true');
  const activityRow = desktop.locator('.activity-row').filter({ hasText: 'Утренний бег' }).first();
  await expect(activityRow).toBeVisible();
  await activityRow.click();
  let activityDialog = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await activityDialog.waitFor();
  await activityDialog.locator('[data-testid="timeline"] canvas').first().waitFor();
  await assertSheetChrome(activityDialog);
  assert.equal(await activityDialog.locator('input[type=range]').count(), 0, 'activity dialog has no range inputs');
  assert.equal(await activityDialog.getByRole('button', { name: /Приблизить|Отдалить|Сбросить масштаб|Сброс масштаба|Увеличить|Уменьшить/ }).count(), 0, 'activity dialog has no zoom buttons');
  const series = activityDialog.getByRole('group', { name: 'Ряды измерений' });
  await expect(series.getByRole('button')).toHaveCount(3);
  await expect(series.getByRole('button', { name: /ЧСС/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(series.getByRole('button', { name: /Скорость/ })).toHaveAttribute('aria-pressed', 'true');
  const altitudeChip = series.getByRole('button', { name: /Высота/ });
  await expect(altitudeChip).toHaveAttribute('aria-pressed', 'false');
  await altitudeChip.click();
  await expect(altitudeChip).toHaveAttribute('aria-pressed', 'true');
  await axe(desktop, 'activity dialog');
  await capture(desktop, 'react-workout-desktop');
  await button(activityDialog, 'Показать маршрут на карте').click();
  await expect(activityDialog.getByRole('img', { name: 'Маршрут тренировки' })).toBeVisible();
  await activityDialog.getByRole('button', { name: 'Отзыв о тренировке' }).click();
  await activityDialog.getByLabel(/Как прошла тренировка/).fill('Проверочный отзыв');
  await activityDialog.getByRole('button', { name: 'Нагрузка 7 из 10' }).click();
  await button(activityDialog, 'Сохранить отзыв').click();
  await expect(activityDialog.getByText('Отзыв сохранён.')).toBeVisible();

  // Swipe up on the sheet chrome closes the dialog and restores focus to the activity row.
  await swipeUp(desktop, activityDialog.locator('.sheet-chrome'));
  await expect(activityDialog).toHaveCount(0);
  await expect(activityRow).toBeFocused();
  // Escape closes too.
  await activityRow.click();
  activityDialog = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await activityDialog.waitFor();
  await desktop.keyboard.press('Escape');
  await expect(activityDialog).toHaveCount(0);
  await expect(activityRow).toBeFocused();

  // ── Desktop: plan editor, map, FIT, completion, deletion ───────────────────
  stage('desktop: новый план, карта этапов, FIT, completion nested, удаление');
  await button(desktop, 'Новый план').click();
  await desktop.getByRole('menuitem', { name: 'Бег', exact: true }).click();
  let editor = desktop.getByRole('dialog', { name: 'Новая тренировка' });
  await editor.waitFor();
  await expect(editor.getByTestId('workout-map')).toBeVisible();
  const mapCards = editor.locator('button.map-card');
  const mapPressed = editor.locator('button.map-card[aria-pressed]');
  await expect(mapCards).toHaveCount(5);
  await expect(mapPressed).toHaveCount(5);
  assert.deepEqual(await editor.locator('button.map-card .map-number').allTextContents(), ['1', '2', '2.1', '2.2', '3']);
  await expect(editor.locator('button.map-card[aria-pressed="true"]')).toHaveCount(1);
  await noHorizontalOverflow(desktop, 'plan editor');
  await dialogFits(editor, 'plan editor');
  await editor.getByLabel('Название').fill('Проверка FIT');
  await button(editor, '200 м легко / 400 м быстро').click();
  await expect(mapCards).toHaveCount(5);
  await expect(mapPressed).toHaveCount(5);
  assert.deepEqual(await editor.locator('button.map-card .map-number').allTextContents(), ['1', '2', '2.1', '2.2', '3']);
  await expect(editor.locator('button.map-card[aria-pressed="true"]')).toHaveCount(1);
  await noHorizontalOverflow(desktop, 'plan editor after template');
  await dialogFits(editor, 'plan editor after template');
  await axe(desktop, 'plan editor');
  await capture(desktop, 'react-plan-editor-desktop');
  await button(editor, 'Сохранить тренировку').click();
  await expect(editor).toHaveCount(0);
  await expect(desktop.getByRole('dialog')).toHaveCount(0);

  const planRow = desktop.locator('.row-button').filter({ hasText: 'Проверка FIT' });
  await expect(planRow).toHaveCount(1);
  await planRow.click();
  const planDialog = desktop.getByRole('dialog', { name: 'Проверка FIT' });
  await planDialog.waitFor();
  await expect(planDialog.getByTestId('workout-map')).toBeVisible();
  await assertSheetChrome(planDialog);
  await noHorizontalOverflow(desktop, 'plan dialog');
  await dialogFits(planDialog, 'plan dialog');
  await axe(desktop, 'plan dialog');
  await capture(desktop, 'react-plan-dialog-desktop');

  const file = desktop.waitForEvent('download');
  await button(planDialog, 'Скачать FIT').click();
  const download = await file;
  assert.match(download.suggestedFilename(), /^g-sign-\d+\.fit$/);
  assert.equal((await readFile(await download.path())).subarray(8, 12).toString(), '.FIT', 'downloaded file is a FIT archive');

  await button(planDialog, 'Отметить выполненной').click();
  const completion = desktop.getByRole('dialog', { name: 'План выполнен' });
  await completion.waitFor();
  await expect(desktop.getByRole('dialog')).toHaveCount(2);
  await assertSheetChrome(completion);
  await completion.getByLabel('Запись Garmin').locator('option').nth(1).waitFor({ state: 'attached' });
  await completion.getByLabel('Запись Garmin').selectOption({ index: 1 });
  await button(completion, 'Сохранить выполнение').click();
  await expect(completion).toHaveCount(0);
  await expect(planDialog.getByText('✓ Выполнена')).toBeVisible();
  await button(planDialog, 'Вернуть в планы').click();
  await expect(button(planDialog, 'Отметить выполненной')).toBeVisible();

  await button(planDialog, 'Удалить план G-Sign').click();
  const removeConfirm = desktop.getByRole('dialog', { name: 'Удалить план G-Sign' });
  await removeConfirm.waitFor();
  await expect(desktop.getByRole('dialog')).toHaveCount(2);
  await assertSheetChrome(removeConfirm);
  await removeConfirm.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(removeConfirm).toHaveCount(0);
  await expect(desktop.getByRole('dialog')).toHaveCount(0);
  await expect(planRow).toHaveCount(0);

  // ── Mobile 390×844: Telegram bridge, nav, heatmap touch, activity touch ────
  stage('mobile 390×844: Telegram bridge, nav-hidden, heatmap tap/scroll, touch-свайпы');
  const mobile = await openPage(browser, { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }, { telegram: true });
  assert.equal(mobile.viewportSize().width, 390);
  assert.equal(mobile.viewportSize().height, 844);
  await expect(mobile.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-ready', 'true');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-expanded', 'true');
  assert.equal(await mobile.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--tg-inset-top').trim()), '18px', 'Telegram safe-area + content insets are applied');
  await noHorizontalOverflow(mobile, 'mobile overview');
  await capture(mobile, 'react-overview-mobile');

  const mobileMenu = mobile.locator('#navigation');
  await mobile.evaluate(() => window.scrollTo(0, 320));
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await expect(mobileMenu).toHaveAttribute('inert', '');
  await mobile.evaluate(() => window.scrollTo(0, 310));
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await mobile.evaluate(() => window.scrollTo(0, 150));
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);
  await expect(mobileMenu).not.toHaveAttribute('inert', '');
  await mobile.evaluate(() => window.scrollTo(0, 0));

  await nav(mobile, 'Профиль').click();
  const mobileHeat = mobile.locator('[role=group][aria-label*="Дневные значения шагов"]');
  await expect(mobileHeat).toBeVisible();
  await noHorizontalOverflow(mobile, 'mobile profile');
  const heatScroll = mobile.locator('.heat-scroll');
  await heatScroll.scrollIntoViewIfNeeded();
  await mobile.waitForTimeout(350);
  const heatScrollStart = await heatScroll.evaluate(node => ({ left: node.scrollLeft, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }));
  assert.ok(heatScrollStart.scrollWidth > heatScrollStart.clientWidth, 'heatmap scrolls horizontally inside its own scroller');
  assert.ok(heatScrollStart.left > 0, 'heatmap opens scrolled towards the current date');
  await axe(mobile, 'mobile profile');
  await capture(mobile, 'react-profile-mobile');

  const touch = await touchTools(mobile);
  const scrollBox = await heatScroll.boundingBox();
  assert.ok(scrollBox, 'heat scroller is visible');
  const swipeY = scrollBox.y + scrollBox.height * 0.42;
  const swipeStartX = scrollBox.x + scrollBox.width * 0.3;
  await touch.start({ x: swipeStartX, y: swipeY });
  for (let step = 1; step <= 10; step++) {
    await delay(16);
    await touch.move({ x: swipeStartX + step * 14, y: swipeY });
  }
  await touch.end();
  await mobile.waitForTimeout(400);
  const heatScrollAfter = await heatScroll.evaluate(node => node.scrollLeft);
  assert.notEqual(heatScrollAfter, heatScrollStart.left, 'horizontal finger swipe scrolls the heatmap');

  // Dismiss a possible drag tooltip, then tap a cell to inspect it.
  await mobile.locator('.page-header h1').click();
  await expect(mobile.locator('#heat-tooltip')).toHaveCount(0);
  const activeHeat = mobile.locator('button.heat-square[tabindex="0"]');
  await activeHeat.scrollIntoViewIfNeeded();
  await mobile.waitForTimeout(350);
  const activeLabel = await activeHeat.getAttribute('aria-label');
  const activeHeatBox = await activeHeat.boundingBox();
  assert.ok(activeHeatBox, 'heat cell is visible after scrolling');
  await touch.start({ x: activeHeatBox.x + activeHeatBox.width / 2, y: activeHeatBox.y + activeHeatBox.height / 2 });
  const mobileHeatTip = mobile.locator('#heat-tooltip[role=tooltip]');
  await expect(mobileHeatTip).toBeVisible();
  await expect(mobileHeatTip).toContainText(activeLabel.split(':')[0]);
  await expect(mobileHeatTip).toContainText('шагов');
  await touch.end();
  await mobile.waitForTimeout(200);
  await mobile.locator('.page-header h1').click();
  await expect(mobileHeatTip).toHaveCount(0);
  await mobile.evaluate(() => window.scrollTo(0, 0));
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);

  // Keyboard tools hide/restore the mobile navigation while typing.
  await mobile.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(mobile.getByRole('heading', { name: 'Режим аккаунта' })).toBeVisible();
  await mobile.getByLabel('Часовой пояс IANA').focus();
  await expect(mobileMenu).toHaveAttribute('inert', '');
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await button(mobile, 'Готово').click();
  await expect(mobileMenu).not.toHaveAttribute('inert', '');
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);

  await nav(mobile, 'Тренировки').click();
  await expect(mobile.getByRole('heading', { name: 'Движение вперёд.' })).toBeVisible();
  await noHorizontalOverflow(mobile, 'mobile workouts');
  await button(mobile, 'История тренировок').click();
  const mobileRow = mobile.locator('.activity-row').filter({ hasText: 'Утренний бег' }).first();
  await mobileRow.waitFor();
  await mobileRow.click();
  const mobileWorkout = mobile.getByRole('dialog', { name: 'Утренний бег' });
  await mobileWorkout.waitFor();
  const mobilePlot = mobileWorkout.getByTestId('timeline').first();
  await mobilePlot.locator('canvas').first().waitFor();
  await assertSheetChrome(mobileWorkout);
  assert.equal(await mobileWorkout.locator('input[type=range]').count(), 0, 'mobile activity dialog has no range inputs');
  await noHorizontalOverflow(mobile, 'mobile activity dialog');
  await axe(mobile, 'mobile activity dialog');
  await capture(mobile, 'react-workout-mobile');

  // Single-finger scrub: hold shows values, drag changes them, release hides them.
  await mobilePlot.scrollIntoViewIfNeeded();
  const mobilePlotBox = await mobilePlot.boundingBox();
  assert.ok(mobilePlotBox, 'mobile chart is visible');
  const mobileTip = mobileWorkout.getByTestId('chart-tooltip');
  await expect(mobileTip).toHaveAttribute('aria-hidden', 'true');
  const chartY = mobilePlotBox.y + Math.min(mobilePlotBox.height * 0.5, 120);
  await touch.start({ x: mobilePlotBox.x + mobilePlotBox.width * 0.42, y: chartY });
  await mobile.waitForTimeout(250);
  await expect(mobileTip).not.toHaveAttribute('aria-hidden', 'true');
  await expect(mobileTip).toContainText('ЧСС');
  const mobileTipBefore = await mobileTip.innerText();
  await touch.move({ x: mobilePlotBox.x + mobilePlotBox.width * 0.6, y: chartY });
  await mobile.waitForTimeout(250);
  await expect.poll(async () => mobileTip.innerText()).not.toBe(mobileTipBefore);
  assert.match(await mobileTip.innerText(), /\d/);
  await touch.end();
  await expect(mobileTip).toHaveAttribute('aria-hidden', 'true');

  // Touch swipe up on the chrome closes the bottom sheet and restores focus.
  const mobileChromeBox = await mobileWorkout.locator('.sheet-chrome').boundingBox();
  assert.ok(mobileChromeBox, 'mobile sheet chrome is visible');
  await touch.swipeUp(mobileChromeBox);
  await expect(mobileWorkout).toHaveCount(0);
  await expect(mobileRow).toBeFocused();

  // ── Garmin MFA fixture in a non-demo account context ──────────────────────
  stage('account context: Garmin MFA fixture, настройки и отключение сессии');
  const account = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  await account.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await account.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'),
  }));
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
  monitor(settings);
  await settings.goto('/#settings');
  await expect(settings.getByRole('heading', { name: 'Всё под вас.' })).toBeVisible();
  await expect(button(settings, 'Подключить Garmin')).toBeEnabled();
  await button(settings, 'Альтернативное подключение Garmin Connect').click();
  await settings.getByLabel('Email Garmin').fill('fixture@example.invalid');
  await settings.getByLabel('Пароль Garmin').fill('browser-fixture');
  await button(settings, 'Войти в Garmin Connect').click();
  await expect(settings.getByLabel('Код Garmin')).toBeFocused();
  await settings.getByLabel('Код Garmin').fill('123456');
  await button(settings, 'Подтвердить код').click();
  const disconnect = button(settings, 'Отключить отправку тренировок');
  await expect(disconnect).toBeVisible();
  await disconnect.click();
  const disconnectConfirm = settings.getByRole('dialog', { name: 'Отключить отправку тренировок' });
  await disconnectConfirm.waitFor();
  await assertSheetChrome(disconnectConfirm);
  await disconnectConfirm.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(disconnect).toHaveCount(0);
  assert.deepEqual(connection, { available: true, connected: false, pending: false, reason: '' }, 'Garmin session was removed via DELETE');

  assert.deepEqual(failures, [], 'Browser console, page and network errors');
  console.log(`\n✓ G-Sign React UI: все браузерные проверки пройдены (${stages.length} сценариев).`);
  console.log('  Покрыто: светлая тема, Telegram bridge, обзор/виджеты/Radix tooltip, press-only графики, модалки (swipe/Escape/overlay/фокус/вложенный Confirm), GitHub-heatmap, ActivityDialog, редактор плана/PlanDialog/FIT/completion, coaching, настройки и Garmin MFA, mobile touch-сценарии.');
  console.log('  axe-core (wcag2a/wcag2aa/wcag21a/wcag21aa): 0 нарушений; ошибок консоли/сети: 0.');
  console.log(`  Скриншоты: ${screenshots ?? 'выключены (G_SIGN_SCREENSHOTS не задан)'}.`);
} catch (error) {
  console.error(`\n✗ Browser test failed at stage: ${stageName}`);
  throw error;
} finally {
  await browser?.close();
  demo.kill('SIGTERM');
  await stopped;
  await rm(run, { recursive: true, force: true });
}
